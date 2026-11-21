import { describe, expect, it } from "vitest";
import {
  advisoryPayloadEntries, blockingPayloadEntries, payloadAdvisoryMessage, payloadCompatibility, payloadRefusalMessage, type PayloadCompatibilityEntry,
} from "@/lib/events/payload-compatibility";

// A resolved spec carrying one message with an Avro payload (and, optionally, a JSON Schema key and a trait with headers).
const record = (fields: Array<Record<string, unknown>>) => ({ type: "record", name: "OrderCreated", namespace: "shop", fields });
const ID = { name: "id", type: "string" };
const TOTAL = { name: "total", type: "long" };
const TOTAL_DEFAULT = { name: "total", type: "long", default: 0 };

function spec(opts: { payload: unknown; messageId?: string; key?: unknown; traits?: Array<{ id: string; headers?: unknown }>; traitRefs?: string[] }) {
  const id = opts.messageId ?? "OrderCreated";
  return {
    productSlug: "shop",
    messages: [{
      id, name: id, productSlug: "shop", traitRefs: opts.traitRefs ?? [],
      payloads: [{ format: "avro", schema: opts.payload }],
      ...(opts.key ? { keys: [{ format: "json-schema", schema: opts.key }] } : {}),
    }],
    traits: (opts.traits ?? []).map((t) => ({ id: t.id, name: t.id, kind: "MESSAGE", ownerSlug: "shop", spec: {}, ...(t.headers ? { headers: t.headers } : {}) })),
  };
}

const previous = (resolvedSpec: unknown) => ({ sequence: 3, label: "1.0.0", resolvedSpec });
const find = (entries: PayloadCompatibilityEntry[], subject: string) => entries.find((e) => e.subject === subject);

describe("payloadCompatibility (gap G4)", () => {
  it("reports a compatible Avro payload when a field with a default is added", () => {
    const entries = payloadCompatibility({
      current: spec({ payload: record([ID, TOTAL_DEFAULT]) }),
      previous: previous(spec({ payload: record([ID]) })),
      mode: "BACKWARD",
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ message: "OrderCreated", subject: "payload", format: "avro", previousLabel: "1.0.0" });
    // A mode is set (BACKWARD here), so the check is enforced; this change is compatible, so nothing is refused.
    expect(entries[0]!.report).toMatchObject({ mode: "BACKWARD", enforced: true, compatible: true, checkedAgainst: [3] });
  });

  it("reports a breaking Avro payload when a field without a default is added, enforced under the event's mode", () => {
    const entries = payloadCompatibility({
      current: spec({ payload: record([ID, TOTAL]) }),
      previous: previous(spec({ payload: record([ID]) })),
      mode: "FULL",
    });
    const [entry] = entries;
    expect(entry!.report).toMatchObject({ mode: "FULL", enforced: true, compatible: false });
    expect(blockingPayloadEntries(entries)).toEqual([entry]);
    expect(advisoryPayloadEntries(entries)).toEqual([]);
    expect(payloadRefusalMessage(entry!)).toMatch(/^Message "OrderCreated" payload \(avro\) breaks the FULL compatibility policy against v1\.0\.0: .+\. Publish as a MAJOR version/);
  });

  it("treats an advisory (no mode) incompatibility as a warning only", () => {
    const entries = payloadCompatibility({
      current: spec({ payload: record([ID, TOTAL]) }),
      previous: previous(spec({ payload: record([ID]) })),
      mode: null,
    });
    expect(blockingPayloadEntries(entries)).toEqual([]);
    expect(advisoryPayloadEntries(entries)).toHaveLength(1);
    expect(payloadAdvisoryMessage(entries[0]!)).toMatch(/is not backward compatible with v1\.0\.0: .+ Advisory only: publishing is not blocked\./);
  });

  it("compares a message only when both versions carry it: a removed message is the bump classifier's concern", () => {
    const entries = payloadCompatibility({
      current: spec({ payload: record([ID, TOTAL]), messageId: "OrderPaid" }),
      previous: previous(spec({ payload: record([ID]), messageId: "OrderCreated" })),
      mode: "BACKWARD",
    });
    expect(entries).toEqual([]);
  });

  it("checks a key and the headers of a message trait when both versions have them", () => {
    const headers = (fields: unknown[]) => ({ format: "json-schema", schema: { type: "object", properties: { trace: { type: "string" } }, required: fields } });
    const current = spec({ payload: record([ID]), key: { type: "string" }, traitRefs: ["cloud"], traits: [{ id: "cloud", headers: headers(["trace"]) }] });
    const prior = spec({ payload: record([ID]), key: { type: "string" }, traitRefs: ["cloud"], traits: [{ id: "cloud", headers: headers([]) }] });
    const entries = payloadCompatibility({ current, previous: previous(prior), mode: "BACKWARD" });
    expect(find(entries, "payload")).toBeDefined();
    expect(find(entries, "key")).toMatchObject({ format: "json-schema" });
    expect(find(entries, "trait-headers")).toMatchObject({ trait: "cloud", format: "json-schema" });
  });

  it("is empty before a first release, and for a previous version without a stored resolved spec", () => {
    expect(payloadCompatibility({ current: spec({ payload: record([ID]) }), previous: null, mode: "FULL" })).toEqual([]);
    expect(payloadCompatibility({ current: spec({ payload: record([ID]) }), previous: previous(null), mode: "FULL" })).toEqual([]);
  });
});
