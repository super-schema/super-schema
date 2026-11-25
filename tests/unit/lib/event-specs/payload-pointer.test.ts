import { describe, expect, it } from "vitest";
import { resolvePayloadPointer } from "@/lib/event-specs/payload-pointer";
import type { JsonObject, SchemaArtifact } from "@/lib/event-specs/types";

const json = (schema: JsonObject): SchemaArtifact => ({ format: "json-schema", dialect: "draft-07", schema });
const avro = (schema: JsonObject): SchemaArtifact => ({ format: "avro", schema });

describe("resolvePayloadPointer: JSON Schema", () => {
  const order = json({
    type: "object",
    properties: {
      customer: { type: "object", properties: { id: { type: "string" }, age: { type: "integer" } }, required: ["id"] },
      items: { type: "array", items: { type: "object", properties: { sku: { type: "string" } } } },
      "a/b": { type: "string" },
      "x~y": { type: "string" },
    },
    required: ["customer", "a/b", "x~y"],
  });

  it("finds a nested required field with its type", () => {
    expect(resolvePayloadPointer(order, "/customer/id")).toEqual({ kind: "found", type: "string", optional: false });
  });
  it("marks a field optional when it is not in `required`", () => {
    expect(resolvePayloadPointer(order, "/customer/age")).toEqual({ kind: "found", type: "integer", optional: true });
  });
  it("reports a missing field", () => {
    expect(resolvePayloadPointer(order, "/missing")).toEqual({ kind: "missing" });
    expect(resolvePayloadPointer(order, "/customer/nope")).toEqual({ kind: "missing" });
    expect(resolvePayloadPointer(order, "customer")).toEqual({ kind: "missing" });
  });
  it("reports a pointer that crosses an array", () => {
    expect(resolvePayloadPointer(order, "/items/0")).toEqual({ kind: "array" });
    expect(resolvePayloadPointer(order, "/items/0/sku")).toEqual({ kind: "array" });
  });
  it("resolves names containing / and ~ through RFC 6901 escapes", () => {
    expect(resolvePayloadPointer(order, "/a~1b")).toMatchObject({ kind: "found", type: "string" });
    expect(resolvePayloadPointer(order, "/x~0y")).toMatchObject({ kind: "found", type: "string" });
    expect(resolvePayloadPointer(order, "/a/b")).toEqual({ kind: "missing" });
  });
  it("resolves through a local $ref", () => {
    const a = json({ properties: { customer: { $ref: "#/definitions/Customer" } }, definitions: { Customer: { properties: { id: { type: "string" } }, required: ["id"] } } });
    expect(resolvePayloadPointer(a, "/customer/id")).toMatchObject({ kind: "found", type: "string" });
  });
  it("does not loop on a cyclic $ref", () => {
    const a = json({ properties: { a: { $ref: "#/properties/a" } } });
    expect(resolvePayloadPointer(a, "/a/b").kind).toBe("found");
  });
  it("finishes quickly on a cyclic multi-branch schema", () => {
    const branches = Array.from({ length: 6 }, () => ({ $ref: "#/definitions/N" }));
    const a = json({ definitions: { N: { allOf: branches, oneOf: branches, anyOf: branches, properties: { x: { type: "string" } } } }, properties: { n: { $ref: "#/definitions/N" } } });
    const t = Date.now();
    expect(resolvePayloadPointer(a, "/n/x")).toMatchObject({ kind: "found", type: "string" });
    expect(resolvePayloadPointer(a, "/n/nope").kind).toBeDefined();
    expect(Date.now() - t).toBeLessThan(500);
  });
  it("walks oneOf and anyOf branches: found if any resolves, optional unless every branch requires it", () => {
    const one = json({ oneOf: [{ properties: { k: { type: "string" } }, required: ["k"] }, { properties: { k: { type: "string" } }, required: ["k"] }] });
    expect(resolvePayloadPointer(one, "/k")).toEqual({ kind: "found", type: "string", optional: false });
    const any = json({ anyOf: [{ properties: { k: { type: "string" } }, required: ["k"] }, { properties: { other: { type: "string" } } }] });
    expect(resolvePayloadPointer(any, "/k")).toEqual({ kind: "found", type: "string", optional: true });
    const disagree = json({ oneOf: [{ properties: { k: { type: "string" } } }, { properties: { k: { type: "integer" } } }] });
    expect(resolvePayloadPointer(disagree, "/k")).toMatchObject({ kind: "found", optional: true });
    expect(resolvePayloadPointer(disagree, "/k")).not.toHaveProperty("type");
  });
  it("treats open objects and unresolvable refs as found, untyped", () => {
    const cases: JsonObject[] = [
      { properties: { a: { type: "string" } }, additionalProperties: true },
      { properties: { a: { type: "string" } }, additionalProperties: { type: "string" } },
      { properties: { a: { type: "string" } }, patternProperties: { "^x-": { type: "string" } } },
      { properties: { a: { type: "string" } }, if: { properties: { a: { const: "1" } } }, then: { properties: { k: { type: "string" } } } },
      { properties: { a: { type: "string" } }, allOf: [{ $ref: "https://example.com/other.json" }] },
      { properties: { a: { type: "string" } }, allOf: [{ $ref: "#/definitions/Gone" }] },
    ];
    for (const c of cases) expect(resolvePayloadPointer(json(c), "/k")).toEqual({ kind: "found", optional: false });
  });
  it("stays closed (missing) with additionalProperties false", () => {
    expect(resolvePayloadPointer(json({ properties: { a: {} }, additionalProperties: false }), "/k")).toEqual({ kind: "missing" });
  });
  it("resolves through $defs", () => {
    const a = json({ properties: { c: { $ref: "#/$defs/C" } }, $defs: { C: { properties: { id: { type: "string" } } } } });
    expect(resolvePayloadPointer(a, "/c/id")).toMatchObject({ kind: "found", type: "string" });
  });
  it("decodes ~01 to a literal ~1", () => {
    const a = json({ properties: { "x~1y": { type: "string" } } });
    expect(resolvePayloadPointer(a, "/x~01y")).toMatchObject({ kind: "found", type: "string" });
  });
});

describe("resolvePayloadPointer: Avro", () => {
  const record = avro({
    type: "record", name: "Order", namespace: "acme",
    fields: [
      { name: "tenantId", type: ["null", "string"] },
      { name: "total", type: "long" },
      { name: "customer", type: { type: "record", name: "Customer", fields: [{ name: "id", type: "string" }] } },
      { name: "billing", type: ["null", "acme.Customer"] },
      { name: "shipping", type: "Customer" },
      { name: "lines", type: { type: "array", items: "string" } },
      { name: "either", type: ["string", "int"] },
    ],
  });

  it("unwraps [null, T] as optional", () => {
    expect(resolvePayloadPointer(record, "/tenantId")).toEqual({ kind: "found", type: "string", optional: true });
  });
  it("maps primitive types", () => {
    expect(resolvePayloadPointer(record, "/total")).toEqual({ kind: "found", type: "integer", optional: false });
  });
  it("walks nested records and named types", () => {
    expect(resolvePayloadPointer(record, "/customer/id")).toMatchObject({ kind: "found", type: "string", optional: false });
    expect(resolvePayloadPointer(record, "/billing/id")).toMatchObject({ kind: "found", optional: true });
    expect(resolvePayloadPointer(record, "/shipping/id")).toMatchObject({ kind: "found", type: "string" });
  });
  it("reports missing fields and array crossings", () => {
    expect(resolvePayloadPointer(record, "/nope")).toEqual({ kind: "missing" });
    expect(resolvePayloadPointer(record, "/lines/0")).toEqual({ kind: "array" });
  });
  it("treats a multi-branch union as found without a type", () => {
    expect(resolvePayloadPointer(record, "/either")).toEqual({ kind: "found", optional: false });
  });
});
