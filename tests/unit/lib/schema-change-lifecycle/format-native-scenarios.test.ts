/**
 * Schema change lifecycle: what the format-native compatibility check says about each change (characterization suite).
 *
 * Fixtures are shaped like the emitters' output (a nullable Avro field is `["null", T]` with `default: null`; Protobuf fields carry their
 * stored numbers). `compatible` is the verdict under the mode named on the row.
 */
import { describe, expect, it } from "vitest";
import { checkCompatibility, type CompatibilityFormat, type CompatibilityMode, type SchemaBundle } from "@/lib/compatibility";

const bundle = (path: string, content: unknown): SchemaBundle => ({
  files: [{ path, content: typeof content === "string" ? content : JSON.stringify(content) }],
  primaryFile: path,
});
const avro = (fields: unknown[]) => bundle("Account.avsc", { type: "record", name: "Account", namespace: "acme", fields });
const json = (properties: Record<string, unknown>, required: string[] = []) =>
  bundle("Account.json", { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties, required });
const proto = (body: string) => bundle("account.proto", `syntax = "proto3";\npackage acme;\nmessage Account {\n${body}\n}\n`);
const optional = (name: string, type: unknown) => ({ name, type: ["null", type], default: null });

type Row = { scenario: string; format: CompatibilityFormat; mode: CompatibilityMode; before: SchemaBundle; after: SchemaBundle; compatible: boolean; finding?: RegExp };

const rows: Row[] = [
  // Avro
  { scenario: "add an optional field", format: "avro", mode: "FULL", before: avro([{ name: "id", type: "string" }]), after: avro([{ name: "id", type: "string" }, optional("phone", "string")]), compatible: true },
  { scenario: "add a required field", format: "avro", mode: "BACKWARD", before: avro([{ name: "id", type: "string" }]), after: avro([{ name: "id", type: "string" }, { name: "phone", type: "string" }]), compatible: false },
  { scenario: "remove an optional field", format: "avro", mode: "FULL", before: avro([{ name: "id", type: "string" }, optional("phone", "string")]), after: avro([{ name: "id", type: "string" }]), compatible: true },
  { scenario: "rename without alias", format: "avro", mode: "BACKWARD", before: avro([{ name: "email", type: "string" }]), after: avro([{ name: "mail", type: "string" }]), compatible: false },
  { scenario: "rename with alias", format: "avro", mode: "BACKWARD", before: avro([{ name: "email", type: "string" }]), after: avro([{ name: "mail", aliases: ["email"], type: "string" }]), compatible: true },
  { scenario: "promote int to long", format: "avro", mode: "BACKWARD", before: avro([{ name: "n", type: "int" }]), after: avro([{ name: "n", type: "long" }]), compatible: true },
  { scenario: "remove an enum symbol", format: "avro", mode: "BACKWARD", before: avro([{ name: "s", type: { type: "enum", name: "S", symbols: ["A", "B"] } }]), after: avro([{ name: "s", type: { type: "enum", name: "S", symbols: ["A"] } }]), compatible: false },
  // JSON Schema (Confluent content-model rules: an open model makes an added property incompatible BACKWARD — decided)
  { scenario: "make a property required", format: "json-schema", mode: "BACKWARD", before: json({ p: { type: "string" } }), after: json({ p: { type: "string" } }, ["p"]), compatible: false },
  { scenario: "tighten maxLength", format: "json-schema", mode: "BACKWARD", before: json({ p: { type: "string" } }), after: json({ p: { type: "string", maxLength: 5 } }), compatible: false },
  { scenario: "remove an enum value", format: "json-schema", mode: "BACKWARD", before: json({ s: { enum: ["A", "B"] } }), after: json({ s: { enum: ["A"] } }), compatible: false },
  { scenario: "relax maxLength", format: "json-schema", mode: "BACKWARD", before: json({ p: { type: "string", maxLength: 5 } }), after: json({ p: { type: "string", maxLength: 9 } }), compatible: true },
  // Protobuf
  { scenario: "add a field", format: "protobuf", mode: "FULL", before: proto("string id = 1;"), after: proto("string id = 1;\nstring phone = 2;"), compatible: true },
  { scenario: "widen int32 to int64", format: "protobuf", mode: "FULL", before: proto("int32 n = 1;"), after: proto("int64 n = 1;"), compatible: true },
  { scenario: "string to int32", format: "protobuf", mode: "FULL", before: proto("string n = 1;"), after: proto("int32 n = 1;"), compatible: false, finding: /not wire compatible/ },
  { scenario: "remove a field and reserve its number", format: "protobuf", mode: "FULL", before: proto("string id = 1;\nstring phone = 2;"), after: proto("reserved 2;\nreserved \"phone\";\nstring id = 1;"), compatible: true },
  {
    scenario: "reorder two same-type fields whose numbers follow position",
    format: "protobuf", mode: "FULL", before: proto("string first = 1;\nstring last = 2;"), after: proto("string last = 1;\nstring first = 2;"),
    compatible: false, finding: /moved from number 1 to 2/,
  },
  {
    scenario: "delete a middle field and shift the next one down",
    format: "protobuf", mode: "FULL", before: proto("string a = 1;\nstring b = 2;\nstring c = 3;"), after: proto("string a = 1;\nstring c = 2;"),
    compatible: false, finding: /c moved from number 3 to 2/,
  },
  {
    scenario: "renumber a field",
    format: "protobuf", mode: "FULL", before: proto("string email = 1;"), after: proto("string email = 2;"),
    compatible: false, finding: /moved from number 1 to 2/,
  },
  {
    scenario: "reuse a number the previous version reserved",
    format: "protobuf", mode: "FULL", before: proto("reserved 2;\nstring id = 1;"), after: proto("string id = 1;\nint64 total = 2;"),
    compatible: false, finding: /number 2, which the previous version reserved/,
  },
  { scenario: "rename a field and keep its number", format: "protobuf", mode: "FULL", before: proto("string email = 1;"), after: proto("string mail = 1;"), compatible: true, finding: /renamed/ },
];

describe("format-native compatibility of each change", () => {
  it.each(rows)("$format: $scenario ($mode) → compatible=$compatible", ({ format, mode, before, after, compatible, finding }) => {
    const report = checkCompatibility({ format, mode, enforced: true, candidate: after, previous: [{ version: 1, bundle: before }] });
    expect(report.compatible, JSON.stringify(report.findings)).toBe(compatible);
    if (finding) expect(report.findings.map((f) => f.message).join("\n")).toMatch(finding);
  });
});
