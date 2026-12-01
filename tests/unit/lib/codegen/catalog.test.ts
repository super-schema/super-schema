import { afterEach, describe, expect, it, vi } from "vitest";
import { codegenEntry, getCodegenCatalog, isCodegenOffered, canonicalCodegenId } from "@/lib/codegen/catalog";

const defaultsOf = (id: string) => Object.fromEntries(codegenEntry(id)!.fields.map((f) => [f.key, f.default]));

describe("code generator catalog", () => {
  it("ids are unique and match /^[a-z0-9-]+$/", () => {
    const ids = getCodegenCatalog().map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9-]+$/);
  });

  it("every entry's defaults parse with its own options schema", () => {
    for (const entry of getCodegenCatalog()) expect(entry.options.safeParse(defaultsOf(entry.id)).success, entry.id).toBe(true);
  });

  it("text option schemas refuse values starting with '-' or containing control characters", () => {
    for (const entry of getCodegenCatalog()) {
      for (const field of entry.fields.filter((f) => f.kind === "text")) {
        const base = defaultsOf(entry.id);
        expect(entry.options.safeParse({ ...base, [field.key]: "--exec" }).success, `${entry.id}.${field.key}`).toBe(false);
        expect(entry.options.safeParse({ ...base, [field.key]: "a\nb" }).success, `${entry.id}.${field.key}`).toBe(false);
      }
    }
  });

  it("select option schemas refuse values outside their choices", () => {
    const entry = codegenEntry("code")!;
    expect(entry.options.safeParse({ ...defaultsOf(entry.id), role: "admin" }).success).toBe(false);
  });

  it("offers one code generator (JSON Schema or Avro models, then messaging code) and reads the merged ids as it", () => {
    const entry = codegenEntry("code");
    expect(entry).toMatchObject({ label: "Java code generation", engine: "zenwave", language: "Java", category: "code" });
    expect(entry!.steps!.map((s) => [s.artifact.split(".").pop(), s.requires])).toEqual([["AsyncApiJsonSchema2PojoPlugin", "json-schema"], ["AvroSchemaGeneratorPlugin", "avro"], ["SpringCloudStreams3Plugin", "operations"]]);
    expect(codegenEntry("zenwave-spring-cloud-streams")).toBeUndefined();
    expect(canonicalCodegenId("zenwave-spring-cloud-streams")).toBe("code");
    expect(canonicalCodegenId("zenwave-jsonschema-pojo")).toBe("code");
    expect(canonicalCodegenId("asyncapi-html")).toBe("asyncapi-html");
    expect(entry!.fields.find((f) => f.key === "role")).toMatchObject({ kind: "select", choices: ["provider", "client"] });
  });

  it("covers official templates, ZenWave and Modelina", () => {
    const engines = new Set(getCodegenCatalog().map((e) => e.engine));
    expect(engines).toEqual(new Set(["asyncapi-template", "zenwave", "modelina"]));
    expect(codegenEntry("asyncapi-markdown")?.artifact).toBe("@asyncapi/markdown-template");
    expect(codegenEntry("modelina-typescript")).toMatchObject({ engine: "modelina", artifact: "typescript", category: "models" });
  });
});

describe("verification gate", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  it("offers only generators that passed the AsyncAPI 3 smoke test", () => {
    expect(getCodegenCatalog().filter((e) => e.verified).map((e) => e.id).sort()).toEqual([
      "asyncapi-markdown", "code", "modelina-go", "modelina-java", "modelina-kotlin", "modelina-python", "modelina-rust", "modelina-typescript",
    ]);
    expect(isCodegenOffered(codegenEntry("code")!)).toBe(true);
    // Every catalogued generator is verified: the AsyncAPI 2.x-only templates were removed, not kept hidden.
    expect(getCodegenCatalog().every((e) => e.verified)).toBe(true);
    expect(isCodegenOffered({ ...codegenEntry("asyncapi-markdown")!, verified: false })).toBe(false);
  });
  it("lets an operator opt in to unverified generators after testing them", () => {
    vi.stubEnv("CODEGEN_ALLOW_UNVERIFIED", "true");
    expect(isCodegenOffered({ ...codegenEntry("asyncapi-markdown")!, verified: false })).toBe(true);
  });
});

describe("generator options", () => {
  it("marks package fields with their language and source, defaulting to derived (empty)", () => {
    const zen = codegenEntry("code")!;
    expect(zen.fields.find((f) => f.key === "apiPackage")).toMatchObject({ default: "", package: { language: "java", source: "event" } });
    expect(zen.fields.find((f) => f.key === "modelPackage")).toMatchObject({ default: "", package: { language: "java", source: "payload" } });
    expect(codegenEntry("modelina-kotlin")!.fields.find((f) => f.key === "packageName")).toMatchObject({ package: { language: "kotlin", source: "event" } });
    expect(zen.options.parse({}).apiPackage).toBe("");
  });

  it("offers Java style options for the code generator and Modelina", () => {
    const pojo = codegenEntry("code")!;
    expect(pojo.fields.map((f) => f.key)).toEqual(["role", "style", "apiPackage", "modelPackage", "jsonschema2pojo.includeToString", "jsonschema2pojo.includeHashcodeAndEquals", "jsonschema2pojo.useJakartaValidation", "jsonschema2pojo.useLongIntegers", "jsonschema2pojo.dateTimeType"]);
    expect(pojo.fields.find((f) => f.key === "jsonschema2pojo.dateTimeType")).toMatchObject({ kind: "select", choices: ["java.time.OffsetDateTime", "java.time.Instant", "java.time.LocalDateTime"] });
    expect(codegenEntry("modelina-java")!.fields.find((f) => f.key === "collectionType")).toMatchObject({ kind: "select", choices: ["List", "Array"] });
    expect(codegenEntry("modelina-typescript")!.fields.find((f) => f.key === "modelType")).toMatchObject({ choices: ["class", "interface"] });
  });
});
