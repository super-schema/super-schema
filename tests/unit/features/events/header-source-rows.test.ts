import { describe, expect, it } from "vitest";
import { headerNames, payloadPointers, pruneSources, withHeaders } from "@/features/events/builder/header-source-rows";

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
