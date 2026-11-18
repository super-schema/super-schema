import { describe, it, expect } from "vitest";
import { bundleJsonSchema, rewriteProtoImports } from "@/lib/repository-layout";

const D = "https://json-schema.org/draft/2020-12/schema";
const doc = (id: string, body: Record<string, unknown>) => JSON.stringify({ $schema: D, $id: id, type: "object", ...body }, null, 2);

describe("bundleJsonSchema", () => {
  it("embeds sibling files under $defs with their $id so sibling $refs still resolve", () => {
    const out = JSON.parse(bundleJsonSchema([
      { path: "Account.json", content: doc("Account.json", { properties: { home: { $ref: "Address.json" } } }) },
      { path: "Address.json", content: doc("Address.json", { properties: { city: { type: "string" } } }) },
    ], "Account.json"));
    expect(out.$id).toBe("Account.json");
    expect(out.properties.home.$ref).toBe("Address.json");
    expect(out.$defs.Address).toEqual({ $id: "Address.json", type: "object", properties: { city: { type: "string" } } });
  });
  it("never overwrites an existing $defs entry", () => {
    const out = JSON.parse(bundleJsonSchema([
      { path: "Account.json", content: doc("Account.json", { $defs: { Address: { type: "string" }, Address_2: { type: "number" } } }) },
      { path: "Address.json", content: doc("Address.json", {}) },
    ], "Account.json"));
    expect(out.$defs.Address).toEqual({ type: "string" });
    expect(out.$defs.Address_2).toEqual({ type: "number" });
    expect(out.$defs.Address_3.$id).toBe("Address.json");
  });
  it("returns a single file unchanged and rejects a missing root", () => {
    const only = doc("Account.json", {});
    expect(bundleJsonSchema([{ path: "Account.json", content: only }], "Account.json")).toBe(only);
    expect(() => bundleJsonSchema([{ path: "A.json", content: "{}" }], "B.json")).toThrow(/root/);
  });
  it("keeps a nested $schema that differs from the root's", () => {
    const out = JSON.parse(bundleJsonSchema([
      { path: "A.json", content: doc("A.json", {}) },
      { path: "B.json", content: JSON.stringify({ $schema: "http://json-schema.org/draft-07/schema#", $id: "B.json" }) },
    ], "A.json"));
    expect(out.$defs.B.$schema).toBe("http://json-schema.org/draft-07/schema#");
  });
});

describe("rewriteProtoImports", () => {
  it("rewrites known imports, including public ones, and keeps the rest", () => {
    const src = 'syntax = "proto3";\nimport "Sales/Customer.proto";\nimport public "Sales/Address.proto";\nimport "google/protobuf/timestamp.proto";\n';
    const out = rewriteProtoImports(src, { "Sales/Customer.proto": "schemas/acme/sales/crm/customer/1.0.0/customer.proto", "Sales/Address.proto": "schemas/acme/sales/crm/address/1.0.0/address.proto" });
    expect(out).toContain('import "schemas/acme/sales/crm/customer/1.0.0/customer.proto";');
    expect(out).toContain('import public "schemas/acme/sales/crm/address/1.0.0/address.proto";');
    expect(out).toContain('import "google/protobuf/timestamp.proto";');
  });
});
