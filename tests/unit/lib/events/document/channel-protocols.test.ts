// A channel's protocol boxes: names, labels, the parser's rules and the resolver's fan-out (spec 2026-12-03-channel-protocols-design).
import { describe, expect, it } from "vitest";
import { boxLabel, boxNames } from "@/lib/events/document/channel-protocols";
import { parseEventDocument } from "@/lib/events/document/parse";
import { resolveDocument, type ResolveDocumentInput } from "@/lib/events/document/resolve";
import { emptyEventDocument, type EventDocument } from "@/lib/events/document/types";

const avro = (name: string) => ({ format: "avro" as const, schema: { type: "record", name, fields: [] } });
const doc = (): EventDocument => ({
  ...emptyEventDocument("cases"),
  channels: [{
    key: "case-resolved", messageKeys: ["CaseResolved"], format: "avro",
    protocols: [
      { protocol: "kafka", address: "jay-test.onescm.scm-case-resolved", serverKeys: [], bindings: { partitions: 6 } },
      { protocol: "pulsar", address: "persistent://jay-test/onescm/scm-case-resolved", serverKeys: [] },
      { protocol: "kafka", address: "mirror.scm-case-resolved", serverKeys: [] },
    ],
  }],
  messages: [{ key: "CaseResolved", payload: { entityId: "e1", entityVersionId: "v1" }, traitKeys: [] }],
  operations: [{
    key: "sendCaseResolved", action: "send", channelKey: "case-resolved", messageKeys: ["CaseResolved"], traitKeys: [],
    bindings: { kafka: { groupId: { type: "string" } }, pulsar: { foo: 1 } },
  }],
});
const input = (d: EventDocument): ResolveDocumentInput => ({
  doc: d, productSlug: "scm", version: "1.0",
  artifacts: new Map([["CaseResolved", { payloads: [avro("Case")], keys: [] }]]),
  localTraitHeaders: new Map(), libraryTraits: new Map(), libraryTraitHeaders: new Map(), external: new Map(),
});
const resolved = (d: EventDocument) => {
  const r = resolveDocument(input(d));
  if (!r.success) throw new Error(JSON.stringify(r.error.details));
  return r.data;
};

describe("box names and labels", () => {
  it("names repeats with a number and lowercases the protocol", () => {
    const boxes = [{ protocol: "kafka" }, { protocol: "Pulsar" }, { protocol: "kafka" }];
    expect(boxNames(boxes)).toEqual(["kafka", "pulsar", "kafka-2"]);
    expect([0, 1, 2].map((i) => boxLabel(boxes, i))).toEqual(["Kafka", "Pulsar", "Kafka 2"]);
  });
});

describe("parser", () => {
  it("needs at least one protocol", () => {
    const d = doc(); d.channels[0].protocols = [];
    const r = parseEventDocument(d);
    expect(r.success).toBe(false);
    if (!r.success) expect((r.error.details as { problems: Array<{ pointer: string }> }).problems.map((p) => p.pointer)).toContain("/channels/0/protocols");
  });
  it("reports a protocol literally named like a repeat (two boxes published as kafka-2)", () => {
    const d = doc(); d.channels[0].protocols.push({ protocol: "kafka-2", address: "x", serverKeys: [] });
    const r = parseEventDocument(d);
    expect(r.success).toBe(false);
    if (!r.success) expect((r.error.details as { problems: Array<{ pointer: string }> }).problems.map((p) => p.pointer)).toContain("/channels/0/protocols/3/protocol");
  });
});

describe("fan-out", () => {
  it("publishes each box of the only channel under its name, with its own address and bindings", () => {
    const spec = resolved(doc());
    expect(spec.channels.map((c) => [c.id, c.address, c.protocol])).toEqual([
      ["kafka", "jay-test.onescm.scm-case-resolved", "kafka"],
      ["pulsar", "persistent://jay-test/onescm/scm-case-resolved", "pulsar"],
      ["kafka-2", "mirror.scm-case-resolved", "kafka"],
    ]);
    expect(spec.channels[0].bindings).toEqual({ kafka: { partitions: 6, bindingVersion: "0.5.0" } });
    // A box without settings still says its protocol, the AsyncAPI way.
    expect(spec.channels[1].bindings).toEqual({ pulsar: { bindingVersion: "0.1.0" } });
  });

  it("publishes an operation once per box, keeping only that box's protocol bindings", () => {
    const ops = resolved(doc()).operations;
    expect(ops.map((o) => [o.key, o.channelRef])).toEqual([
      ["sendCaseResolved-kafka", "kafka"], ["sendCaseResolved-pulsar", "pulsar"], ["sendCaseResolved-kafka-2", "kafka-2"],
    ]);
    expect(ops[0].bindings).toEqual({ kafka: { groupId: { type: "string" } } });
    expect(ops[1].bindings).toEqual({ pulsar: { foo: 1 } });
  });

  it("names the boxes <channel>-<box> in an event that still has several channels", () => {
    const d = doc();
    d.channels.push({ key: "audit", messageKeys: [], protocols: [{ protocol: "kafka", address: "audit", serverKeys: [] }] });
    d.operations.push({ key: "audit", action: "send", channelKey: "audit", messageKeys: [], traitKeys: [] });
    const spec = resolved(d);
    expect(spec.channels.map((c) => c.id)).toEqual(["case-resolved-kafka", "case-resolved-pulsar", "case-resolved-kafka-2", "audit-kafka"]);
    expect(spec.operations.map((o) => o.key)).toContain("audit-kafka");
  });

  it("pairs a reply with the box of the same name, else the reply channel's first box", () => {
    const d = doc();
    d.channels.push({ key: "replies", messageKeys: ["CaseResolved"], protocols: [
      { protocol: "pulsar", address: "persistent://r", serverKeys: [] }, { protocol: "amqp", address: "r", serverKeys: [] },
    ] });
    d.operations[0].reply = { channelKey: "replies" };
    const ops = resolved(d).operations;
    expect(ops.map((o) => o.reply?.channelRef)).toEqual(["replies-pulsar", "replies-pulsar", "replies-pulsar"]);
  });
});
