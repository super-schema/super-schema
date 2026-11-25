import { describe, expect, it } from "vitest";
import { headerNames, payloadPointers, pruneMessageOverrides, pruneSources, traitsResolve, withHeaders } from "@/features/events/builder/header-source-rows";
import type { JsonObject } from "@/lib/event-specs/types";
import type { EventDocument } from "@/lib/events/document/types";

describe("payloadPointers", () => {
  it("lists top-level and nested object fields, escaping tokens, and does not enter arrays", () => {
    const schema = {
      type: "object",
      properties: {
        orderId: { type: "string" },
        "a/b": { type: "string" },
        "x~y": { type: "string" },
        customer: { type: "object", properties: { id: { type: "string" } } },
        lines: { type: "array", items: { type: "object", properties: { sku: { type: "string" } } } },
        address: { $ref: "#/$defs/Address" },
      },
      $defs: { Address: { type: "object", properties: { zip: { type: "string" } } } },
    };
    expect(payloadPointers(schema)).toEqual([
      "/orderId", "/a~1b", "/x~0y", "/customer", "/customer/id", "/lines", "/address", "/address/zip",
    ]);
  });
  it("is empty without a schema", () => {
    expect(payloadPointers(null)).toEqual([]);
  });
});

describe("pruning orphan sources", () => {
  const sup = { kind: "supplier", name: "s" } as const;
  it("pruneSources keeps only the named headers", () => {
    expect(pruneSources({ a: sup, b: sup }, ["b"])).toEqual({ b: sup });
  });
  it("withHeaders drops the sources of a removed header and the key when none is left", () => {
    const spec = { headers: { type: "object", properties: { a: {}, b: {} } }, "x-header-sources": { a: sup, b: sup } };
    const next = withHeaders(spec, { type: "object", properties: { b: {} } });
    expect(next["x-header-sources"]).toEqual({ b: sup });
    expect(withHeaders(spec, undefined)).toEqual({});
    expect(headerNames(next.headers)).toEqual(["b"]);
  });
  it("keeps every source when the headers also come from a pinned entity", () => {
    const spec = { "x-header-sources": { a: sup } };
    expect(withHeaders(spec, undefined, true)).toEqual(spec);
  });
});

describe("pruneMessageOverrides", () => {
  const sup = { kind: "supplier", name: "s" } as const;
  const doc = (library: boolean) => ({
    documentVersion: 2, info: { title: "t" }, servers: [], channels: [], operations: [], externalRefs: [],
    traits: [library ? { key: "Lib", kind: "MESSAGE", libraryTraitId: "lib-1" } : { key: "Lib", kind: "MESSAGE", spec: { headers: { type: "object", properties: { a: {} } } } }],
    messages: [{ key: "m", payload: { entityId: "e", entityVersionId: null }, traitKeys: ["Lib"], headerSources: { a: sup, gone: sup } }],
  }) as unknown as EventDocument;
  const option = (spec?: JsonObject) => [{ id: "lib-1", name: "Lib", kind: "MESSAGE" as const, spec }];

  it("drops overrides of headers that are not there and keeps the rest", () => {
    const d = doc(false);
    expect(pruneMessageOverrides(d, d.messages[0], []).headerSources).toEqual({ a: sup });
  });
  it("removes the map when nothing is left", () => {
    const d = doc(false);
    const m = { ...d.messages[0], headerSources: { gone: sup } };
    expect(pruneMessageOverrides(d, m, [])).not.toHaveProperty("headerSources");
  });
  it("is the same message when there is nothing to prune", () => {
    const d = doc(false);
    const m = { ...d.messages[0], headerSources: { a: sup } };
    expect(pruneMessageOverrides(d, m, [])).toBe(m);
  });
  it("never prunes while a library trait does not resolve", () => {
    const d = doc(true);
    expect(traitsResolve(d, d.messages[0], [])).toBe(false);
    expect(pruneMessageOverrides(d, d.messages[0], [])).toBe(d.messages[0]);
    expect(pruneMessageOverrides(d, d.messages[0], option())).toBe(d.messages[0]);
    expect(pruneMessageOverrides(d, d.messages[0], option({ headers: { properties: { a: {} } } })).headerSources).toEqual({ a: sup });
  });
  it("never prunes with a pinned headers entity whose schema is unknown, and uses it once known", () => {
    const d = doc(false);
    const m = { ...d.messages[0], headers: { entityId: "h", entityVersionId: null } };
    expect(pruneMessageOverrides(d, m, [])).toBe(m);
    expect(pruneMessageOverrides(d, m, [], { properties: { gone: {} } }).headerSources).toEqual({ a: sup, gone: sup });
  });
  it("never prunes with a trait that pins a headers entity (its schema is not loaded here)", () => {
    const pinned = { ...doc(false), traits: [{ key: "Lib", kind: "MESSAGE", spec: { headers: { type: "object", properties: { a: {} } } }, headers: { entityId: "h", entityVersionId: null } }] } as unknown as EventDocument;
    expect(traitsResolve(pinned, pinned.messages[0], [])).toBe(false);
    expect(pruneMessageOverrides(pinned, pinned.messages[0], [])).toBe(pinned.messages[0]);
  });
  it("never prunes with a library trait that pins a headers entity, even when its spec is loaded", () => {
    const d = doc(true);
    const pinnedOption = [{ id: "lib-1", name: "Lib", kind: "MESSAGE" as const, spec: { headers: { properties: { a: {} } } }, headersPinned: true }];
    expect(traitsResolve(d, d.messages[0], pinnedOption)).toBe(false);
    expect(pruneMessageOverrides(d, d.messages[0], pinnedOption)).toBe(d.messages[0]);
  });
});
