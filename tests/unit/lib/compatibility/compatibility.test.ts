import { describe, expect, it } from "vitest";
import { checkCompatibility, compareAvro, compareJsonSchema, compareProtobuf, incompatibilityMessage, type SchemaBundle } from "@/lib/compatibility";

const one = (path: string, content: unknown): SchemaBundle => ({ files: [{ path, content: typeof content === "string" ? content : JSON.stringify(content) }], primaryFile: path });
const avro = (fields: unknown[], extra: Record<string, unknown> = {}) => one("Account.avsc", { type: "record", name: "Account", namespace: "com.acme", fields, ...extra });
const json = (schema: unknown) => one("Account.json", schema);
const proto = (body: string) => one("account.proto", `syntax = "proto3";\npackage acme;\n${body}\n`);
const breaking = <T extends { severity: string }>(findings: T[]) => findings.filter((f) => f.severity === "breaking");

describe("Avro", () => {
  const base = avro([{ name: "id", type: "string" }]);
  it("accepts an added field with a default, both ways", () => {
    const next = avro([{ name: "id", type: "string" }, { name: "age", type: "int", default: 0 }]);
    expect(compareAvro(next, base, "backward")).toEqual([]);
    expect(compareAvro(next, base, "forward")).toEqual([]);
  });
  it("refuses an added field without a default for BACKWARD, but not FORWARD", () => {
    const next = avro([{ name: "id", type: "string" }, { name: "age", type: "int" }]);
    expect(breaking(compareAvro(next, base, "backward"))).toHaveLength(1);
    expect(compareAvro(next, base, "forward")).toEqual([]);
  });
  it("accepts a rename with an alias and int→long promotion", () => {
    const prior = avro([{ name: "count", type: "int" }]);
    expect(compareAvro(avro([{ name: "total", aliases: ["count"], type: "long" }]), prior, "backward")).toEqual([]);
    expect(breaking(compareAvro(avro([{ name: "total", type: "long" }]), prior, "backward"))).toHaveLength(1);
  });
  it("needs an enum default to add a symbol FORWARD", () => {
    const e = (symbols: string[], extra = {}) => avro([{ name: "s", type: { type: "enum", name: "S", symbols, ...extra } }]);
    expect(breaking(compareAvro(e(["A", "B"]), e(["A"]), "forward"))).toHaveLength(1);
    expect(compareAvro(e(["A", "B"], { default: "A" }), e(["A"], { default: "A" }), "forward")).toEqual([]);
  });
  it("resolves named types defined in other bundle files", () => {
    const withRef = (addressFields: unknown[]): SchemaBundle => ({
      primaryFile: "Account.avsc",
      files: [
        { path: "Account.avsc", content: JSON.stringify({ type: "record", name: "Account", namespace: "com.acme", fields: [{ name: "address", type: "com.acme.Address" }] }) },
        { path: "Address.avsc", content: JSON.stringify({ type: "record", name: "Address", namespace: "com.acme", fields: addressFields }) },
      ],
    });
    expect(compareAvro(withRef([{ name: "city", type: "string" }]), withRef([]), "forward")).toEqual([]);
    expect(breaking(compareAvro(withRef([{ name: "city", type: "string" }]), withRef([]), "backward"))).toHaveLength(1);
  });
});

describe("Protobuf", () => {
  it("allows adding fields and wire-compatible type changes", () => {
    expect(breaking(compareProtobuf(proto("message A { int64 n = 1; string s = 2; }"), proto("message A { int32 n = 1; }")))).toEqual([]);
  });
  it("refuses incompatible type changes, label changes and removed messages", () => {
    expect(breaking(compareProtobuf(proto("message A { string n = 1; }"), proto("message A { int32 n = 1; }")))).toHaveLength(1);
    expect(breaking(compareProtobuf(proto("message A { repeated int32 n = 1; }"), proto("message A { int32 n = 1; }")))).toHaveLength(1);
    expect(breaking(compareProtobuf(proto("message B { }"), proto("message A { }")))[0].message).toMatch(/removed or renamed/);
  });
  it("catches a field number change that a logical diff cannot see", () => {
    const found = compareProtobuf(proto("message A { string email = 2; }"), proto("message A { string email = 1; }"));
    expect(found.map((f) => f.severity).sort()).toEqual(["breaking", "warning"]);
    expect(found.find((f) => f.severity === "breaking")?.message).toMatch(/email moved from number 1 to 2/);
    expect(found.find((f) => f.severity === "warning")?.message).toMatch(/without reserving its number/);
    // Reserving the old number keeps old bytes from decoding into a new field, but the value written as 1 is still lost to readers.
    expect(breaking(compareProtobuf(proto("message A { reserved 1; string email = 2; }"), proto("message A { string email = 1; }")))).toHaveLength(1);
  });
  it("treats message type changes as breaking", () => {
    const before = proto("message X {} message Y {} message A { X v = 1; }");
    expect(breaking(compareProtobuf(proto("message X {} message Y {} message A { Y v = 1; }"), before))).toHaveLength(1);
  });
});

describe("JSON Schema", () => {
  const closed = (props: Record<string, unknown>, required: string[] = []) => json({ type: "object", properties: props, required, additionalProperties: false });
  const open = (props: Record<string, unknown>, required: string[] = []) => json({ type: "object", properties: props, required });
  it("follows the content-model rules", () => {
    // Adding to a closed model: compatible backward, incompatible forward (the old closed schema rejects the new property).
    const prior = closed({ id: { type: "string" } });
    const next = closed({ id: { type: "string" }, age: { type: "integer" } });
    expect(breaking(compareJsonSchema(next, prior, "backward"))).toEqual([]);
    expect(breaking(compareJsonSchema(next, prior, "forward"))).toHaveLength(1);
    // Adding to an open model: incompatible backward (earlier data may carry `age` with any value).
    const found = breaking(compareJsonSchema(open({ id: { type: "string" }, age: { type: "integer" } }), open({ id: { type: "string" } }), "backward"));
    expect(found).toHaveLength(1);
    expect(found[0].message).toMatch(/content model is open/);
  });
  it("refuses newly required properties, narrowed types and enums, tightened bounds", () => {
    expect(breaking(compareJsonSchema(open({ id: { type: "string" } }, ["id"]), open({ id: { type: "string" } }), "backward"))).toHaveLength(1);
    expect(breaking(compareJsonSchema(open({ n: { type: "integer" } }), open({ n: { type: "number" } }), "backward"))).toHaveLength(1);
    expect(breaking(compareJsonSchema(open({ n: { type: "number" } }), open({ n: { type: "integer" } }), "backward"))).toEqual([]);
    expect(breaking(compareJsonSchema(open({ s: { enum: ["a"] } }), open({ s: { enum: ["a", "b"] } }), "backward"))).toHaveLength(1);
    expect(breaking(compareJsonSchema(open({ s: { type: "string", maxLength: 5 } }), open({ s: { type: "string", maxLength: 10 } }), "backward"))).toHaveLength(1);
  });
  it("follows $ref within a document and across bundle files", () => {
    const bundle = (city: unknown): SchemaBundle => ({
      primaryFile: "Account.json",
      files: [
        { path: "Account.json", content: JSON.stringify({ type: "object", properties: { address: { $ref: "Address.json" } } }) },
        { path: "Address.json", content: JSON.stringify({ type: "object", properties: { city } }) },
      ],
    });
    expect(breaking(compareJsonSchema(bundle({ type: "integer" }), bundle({ type: "string" }), "backward"))[0].path).toBe("$.address.city");
    const local = (t: string) => json({ type: "object", properties: { a: { $ref: "#/$defs/A" } }, $defs: { A: { type: t } } });
    expect(breaking(compareJsonSchema(local("integer"), local("string"), "backward"))).toHaveLength(1);
  });
  it("matches union branches", () => {
    const u = (...types: string[]) => open({ v: { anyOf: types.map((type) => ({ type })) } });
    expect(breaking(compareJsonSchema(u("string", "integer"), u("string"), "backward"))).toEqual([]);
    expect(breaking(compareJsonSchema(u("string"), u("string", "integer"), "backward"))).toHaveLength(1);
  });
});

describe("checkCompatibility", () => {
  const v1 = avro([{ name: "id", type: "string" }]);
  const v2 = avro([{ name: "id", type: "string" }, { name: "x", type: ["null", "string"], default: null }]);
  const v3 = avro([{ name: "id", type: "string" }, { name: "x", type: ["null", "string"], default: null }, { name: "y", type: "int" }]);
  it("checks only the latest version unless transitive", () => {
    const previous = [{ version: 2, bundle: v2 }, { version: 1, bundle: v1 }];
    expect(checkCompatibility({ format: "avro", mode: "BACKWARD", enforced: true, candidate: v3, previous }).checkedAgainst).toEqual([2]);
    const transitive = checkCompatibility({ format: "avro", mode: "BACKWARD_TRANSITIVE", enforced: true, candidate: v3, previous });
    expect(transitive.checkedAgainst).toEqual([2, 1]);
    expect(transitive.compatible).toBe(false);
    expect(new Set(transitive.findings.map((f) => f.against))).toEqual(new Set([2, 1]));
    expect(incompatibilityMessage(transitive)).toMatch(/BACKWARD_TRANSITIVE compatibility policy/);
  });
  it("runs both directions for FULL and none for NONE", () => {
    const full = checkCompatibility({ format: "avro", mode: "FULL", enforced: false, candidate: v3, previous: [{ version: 2, bundle: v2 }] });
    expect(full.findings.map((f) => f.direction)).toEqual(["backward"]);
    expect(checkCompatibility({ format: "avro", mode: "NONE", enforced: true, candidate: v3, previous: [{ version: 2, bundle: v2 }] })).toMatchObject({ compatible: true, checkedAgainst: [] });
  });
  it("reports an unparseable version as unverifiable, never breaking", () => {
    const report = checkCompatibility({ format: "avro", mode: "BACKWARD", enforced: true, candidate: v2, previous: [{ version: 1, bundle: one("Account.avsc", "not json") }] });
    expect(report.compatible).toBe(true);
    expect(report.findings[0]).toMatchObject({ severity: "warning" });
  });
});
