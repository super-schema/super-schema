import { describe, expect, it } from "vitest";
import { defaultCodegenSelection } from "@/lib/codegen/defaults";
import { payloadKindOf, SCHEMA_FORMATS } from "@/lib/event-specs/schema-format";

const generators = [
  { id: "code", enabled: true, available: true, engine: "zenwave" },
  { id: "modelina-typescript", enabled: true, available: true, engine: "modelina" },
  { id: "asyncapi-html", enabled: true, available: false, engine: "asyncapi-template" },
  { id: "asyncapi-nodejs", enabled: false, available: true, engine: "asyncapi-template" },
];
const ids = (kinds?: Parameters<typeof defaultCodegenSelection>[1]) => defaultCodegenSelection(generators, kinds).map((s) => s.generatorId);

describe("defaultCodegenSelection", () => {
  it("selects every enabled, installed generator with default options", () => {
    expect(defaultCodegenSelection(generators)).toEqual([{ generatorId: "code", options: {} }, { generatorId: "modelina-typescript", options: {} }]);
  });
  it("leaves the Code generator out for Protobuf-only versions, and keeps it when any payload is JSON Schema or Avro", () => {
    expect(ids(["protobuf"])).toEqual(["modelina-typescript"]);
    expect(ids(["protobuf", "avro"])).toEqual(["code", "modelina-typescript"]);
    expect(ids(["json-schema-draft-07"])).toEqual(["code", "modelina-typescript"]);
    expect(ids([])).toEqual(["code", "modelina-typescript"]); // unknown means any
  });
});

describe("payloadKindOf", () => {
  it("classifies published schemaFormat strings, never labels", () => {
    expect(payloadKindOf(SCHEMA_FORMATS.avro)).toBe("avro");
    expect(payloadKindOf(SCHEMA_FORMATS.jsonSchema202012)).toBe("json-schema");
    expect(payloadKindOf(SCHEMA_FORMATS.jsonSchemaDraft07)).toBe("json-schema-draft-07");
    expect(payloadKindOf(undefined)).toBe("json-schema-draft-07");
    expect(payloadKindOf(SCHEMA_FORMATS.protobuf)).toBe("protobuf");
    expect(payloadKindOf("application/raml+yaml;version=1.0")).toBe("other");
  });
});
