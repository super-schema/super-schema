import { describe, expect, it } from "vitest";
import { defaultCodegenSelection } from "@/lib/codegen/defaults";
import { payloadKindOf, SCHEMA_FORMATS } from "@/lib/event-specs/schema-format";

const generators = [
  { id: "code", enabled: true, available: true, engine: "zenwave", language: "Java" },
  { id: "modelina-java", enabled: true, available: true, engine: "modelina", language: "Java" },
  { id: "modelina-typescript", enabled: true, available: true, engine: "modelina", language: "TypeScript" },
  { id: "asyncapi-html", enabled: true, available: false, engine: "asyncapi-template", language: "HTML" },
  { id: "asyncapi-java-spring", enabled: false, available: true, engine: "asyncapi-template", language: "Java" },
];
const ids = (kinds?: Parameters<typeof defaultCodegenSelection>[1]) => defaultCodegenSelection(generators, kinds).map((s) => s.generatorId);

describe("defaultCodegenSelection", () => {
  it("selects the enabled, installed Java generators with default options; other languages are opt-in", () => {
    expect(defaultCodegenSelection(generators)).toEqual([{ generatorId: "code", options: {} }, { generatorId: "modelina-java", options: {} }]);
  });
  it("leaves the Code generator out for Protobuf-only versions, and keeps it when any payload is JSON Schema or Avro", () => {
    expect(ids(["protobuf"])).toEqual(["modelina-java"]);
    expect(ids(["protobuf", "avro"])).toEqual(["code", "modelina-java"]);
    expect(ids(["json-schema-draft-07"])).toEqual(["code", "modelina-java"]);
    expect(ids([])).toEqual(["code", "modelina-java"]); // unknown means any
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
