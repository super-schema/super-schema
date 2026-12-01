import { z } from "zod";
import type { PackageLanguage } from "./packages";

/**
 * Code generators deployers may add to an AsyncAPI Git PR. Code-owned and pinned: the platform settings can only enable or disable
 * entries listed here, never add their own. Versions are pinned in `tools/codegen/package.json` (templates, Modelina) and
 * `scripts/install-codegen-toolkit.sh` (ZenWave); `version` mirrors them for display and the codegen manifest.
 */
export type CodegenEngine = "asyncapi-template" | "zenwave" | "modelina";
/**
 * What a ZenWave step needs from the contract: operations (messaging code), JSON Schema payloads (jsonschema2pojo) or Avro payloads (the
 * Avro compiler). A step whose need the contract does not meet is skipped.
 */
export type CodegenStepRequirement = "operations" | "json-schema" | "avro";
export type CodegenCategory = "code" | "models" | "docs";
export type CodegenOptionField = {
  key: string;
  label: string;
  kind: "text" | "select" | "boolean";
  choices?: string[];
  default: string | boolean;
  help?: string;
  /** Text fields only: `package` restricts to dotted identifiers (Java/Kotlin/C# style). */
  format?: "package";
  /**
   * A package / namespace option. Empty (the default) means derived: the event's package (`source: "event"`) or the package
   * of the message payload's owning schema (`source: "payload"`), from the tenant pattern or the schema's own override.
   */
  package?: { language: PackageLanguage; source: "event" | "payload" };
};
export interface CodegenEntry {
  id: string;
  label: string;
  language: string;
  category: CodegenCategory;
  engine: CodegenEngine;
  /** npm package (template), ZenWave plugin class, or Modelina language. */
  artifact: string;
  /**
   * ZenWave only: plugins run one after another into the same output folder, each given only its listed option keys. The
   * code generator uses this to ship payload models and the messaging code that imports them as one generator.
   */
  steps?: { artifact: string; options: string[]; label: string; requires?: CodegenStepRequirement }[];
  version: string;
  fields: CodegenOptionField[];
  options: z.ZodType<Record<string, string | boolean>>;
  /** Passed tests/integration/codegen/smoke.test.ts against an AsyncAPI 3 contract. Only verified generators are offered. */
  verified: boolean;
}

// Never starts with "-" or whitespace (a value can't become a CLI flag) and never holds control characters. Empty means "not set".
const safeText = z.string().max(250).regex(/^(?:[^-\s\p{Cc}][^\p{Cc}]*)?$/u, "Use plain text that does not start with '-'");
const packageName = z.string().max(250).regex(/^(?:[a-zA-Z_][\w]*(?:\.[a-zA-Z_][\w]*)*)?$/, "Use a dotted package name like com.acme.events");

function optionsSchema(fields: CodegenOptionField[]): z.ZodType<Record<string, string | boolean>> {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const f of fields) {
    shape[f.key] = f.kind === "boolean" ? z.boolean().default(f.default as boolean)
      : f.kind === "select" ? z.enum(f.choices as [string, ...string[]]).default(f.default as string)
      : (f.format === "package" ? packageName : safeText).default(f.default as string);
  }
  return z.object(shape).strict() as unknown as z.ZodType<Record<string, string | boolean>>;
}

const text = (key: string, label: string, value: string, help?: string): CodegenOptionField => ({ key, label, kind: "text", default: value, help });
/** A package option derived from the hierarchy unless set (empty default). */
const pkg = (key: string, label: string, language: PackageLanguage, source: "event" | "payload" = "event"): CodegenOptionField =>
  ({ key, label, kind: "text", default: "", format: "package", package: { language, source }, help: "Leave empty to derive it from the schema's place in the hierarchy." });
const select = (key: string, label: string, choices: string[], help?: string): CodegenOptionField => ({ key, label, kind: "select", choices, default: choices[0], help });
const pojo = (key: string, label: string, value: boolean): CodegenOptionField => flag(`jsonschema2pojo.${key}`, label, value);
const flag = (key: string, label: string, value: boolean): CodegenOptionField => ({ key, label, kind: "boolean", default: value });
const server = text("server", "Server", "", "Server name from the contract's servers; leave empty when it has none.");

type Def = Omit<CodegenEntry, "options" | "verified">;
const template = (id: string, label: string, language: string, artifact: string, version: string, fields: CodegenOptionField[], category: CodegenCategory = "code"): Def =>
  ({ id: `asyncapi-${id}`, label, language, category, engine: "asyncapi-template", artifact, version, fields });
const modelina = (language: string, label: string, fields: CodegenOptionField[] = []): Def =>
  ({ id: `modelina-${language}`, label: `${label} models · Modelina`, language: label, category: "models", engine: "modelina", artifact: language, version: MODELINA_VERSION, fields });

const MODELINA_VERSION = "5.10.1";
const ZENWAVE_VERSION = "2.8.1";
const SCS_PLUGIN = "io.zenwave360.sdk.plugins.SpringCloudStreams3Plugin";
const POJO_PLUGIN = "io.zenwave360.sdk.plugins.AsyncApiJsonSchema2PojoPlugin";
/** The official Avro SpecificCompiler, fed one `.avsc` per named type (`avro-files.ts`). */
export const AVRO_PLUGIN = "io.zenwave360.sdk.plugins.AvroSchemaGeneratorPlugin";
const POJO_OPTIONS = ["includeToString", "includeHashcodeAndEquals", "useJakartaValidation", "useLongIntegers", "dateTimeType"].map((k) => `jsonschema2pojo.${k}`);
export const CODE_GENERATOR_ID = "code";
/** Ids of generators merged into the code generator; stored settings, workflows and plans that name them read as it. */
const LEGACY_IDS: Record<string, string> = { "zenwave-spring-cloud-streams": CODE_GENERATOR_ID, "zenwave-jsonschema-pojo": CODE_GENERATOR_ID };

const DEFINITIONS: Def[] = [
  template("nodejs", "Node.js", "Node.js", "@asyncapi/nodejs-template", "3.0.4", [server]),
  template("nodejs-ws", "Node.js WebSockets", "Node.js", "@asyncapi/nodejs-ws-template", "0.10.0", [server]),
  template("java-spring", "Java Spring Boot", "Java", "@asyncapi/java-spring-template", "1.6.0", [pkg("javaPackage", "Java package", "java")]),
  template("java-spring-cloud-stream", "Java Spring Cloud Stream", "Java", "@asyncapi/java-spring-cloud-stream-template", "0.13.0", [pkg("javaPackage", "Java package", "java")]),
  template("python-paho", "Python Paho MQTT", "Python", "@asyncapi/python-paho-template", "0.2.13", []),
  template("go-watermill", "Go Watermill", "Go", "@asyncapi/go-watermill-template", "0.2.75", [text("moduleName", "Go module", "example.com/events")]),
  template("dotnet-rabbitmq", ".NET RabbitMQ", "C#", "@asyncapi/dotnet-rabbitmq-template", "1.0.0", [server]),
  template("ts-nats", "TypeScript NATS", "TypeScript", "@asyncapi/ts-nats-template", "0.10.3", []),
  template("html", "HTML documentation", "HTML", "@asyncapi/html-template", "3.0.0", [flag("singleFile", "Single file", true)], "docs"),
  template("markdown", "Markdown documentation", "Markdown", "@asyncapi/markdown-template", "1.6.6", [], "docs"),
  // The code generator: payload model classes (JSON Schema: each shared entity in its owner's package; Avro: in its Avro namespace) plus the Spring Cloud Stream
  // producers and consumers that import them, from one selection. Built on the ZenWave SDK, which stays an implementation detail.
  {
    id: CODE_GENERATOR_ID, label: "Code generator", language: "Java", category: "code", engine: "zenwave",
    artifact: SCS_PLUGIN, version: ZENWAVE_VERSION,
    steps: [
      { artifact: POJO_PLUGIN, label: "payload models", options: ["modelPackage", ...POJO_OPTIONS], requires: "json-schema" },
      // Avro payloads: classes in each record's Avro namespace (a SpecificRecord keeps its schema's full name).
      { artifact: AVRO_PLUGIN, label: "Avro payload models", options: [], requires: "avro" },
      // Producers and consumers come from the contract's operations; a contract without any gets the models only.
      { artifact: SCS_PLUGIN, label: "messaging code", options: ["role", "style", "apiPackage", "modelPackage"], requires: "operations" },
    ],
    fields: [
      select("role", "Role", ["provider", "client"], "Provider publishes the contract's send operations; client consumes them."),
      select("style", "Style", ["imperative", "reactive"]),
      pkg("apiPackage", "API package", "java"),
      pkg("modelPackage", "Model package", "java", "payload"),
      pojo("includeToString", "Generate toString()", true),
      pojo("includeHashcodeAndEquals", "Generate equals() and hashCode()", true),
      pojo("useJakartaValidation", "Jakarta Bean Validation annotations", true),
      pojo("useLongIntegers", "Use long for integers", false),
      select("jsonschema2pojo.dateTimeType", "Date-time type", ["java.time.OffsetDateTime", "java.time.Instant", "java.time.LocalDateTime"]),
    ],
  },
  modelina("typescript", "TypeScript", [select("modelType", "Model type", ["class", "interface"]), select("enumType", "Enum type", ["enum", "union"]), select("exportType", "Export", ["named", "default"]), flag("marshalling", "Marshalling helpers", false)]),
  modelina("java", "Java", [pkg("packageName", "Package", "java"), select("collectionType", "Collection type", ["List", "Array"]), flag("jackson", "Jackson annotations", true), flag("constraints", "Bean Validation constraints", true), flag("commonMethods", "equals(), hashCode() and toString()", true)]),
  modelina("python", "Python"),
  modelina("go", "Go", [pkg("packageName", "Package", "go")]),
  modelina("csharp", "C#", [pkg("packageName", "Namespace", "csharp"), select("collectionType", "Collection type", ["Array", "List"]), flag("autoImplementedProperties", "Auto-implemented properties", true)]),
  modelina("kotlin", "Kotlin", [pkg("packageName", "Package", "kotlin"), select("collectionType", "Collection type", ["List", "Array"])]),
  modelina("rust", "Rust"),
  modelina("php", "PHP", [pkg("packageName", "Namespace", "php")]),
];

// Generators that passed the smoke test on an installed toolkit. Add an id only after `CODEGEN_TOOLKIT=… npx vitest run
// tests/integration/codegen` passes for it (docs/code-generation.md).
const VERIFIED = new Set([CODE_GENERATOR_ID]);

const CATALOG: readonly CodegenEntry[] = DEFINITIONS.map((d) => ({ ...d, options: optionsSchema(d.fields), verified: VERIFIED.has(d.id) }));
const BY_ID = new Map(CATALOG.map((e) => [e.id, e]));

export function getCodegenCatalog(): readonly CodegenEntry[] { return CATALOG; }
export function codegenEntry(id: string): CodegenEntry | undefined { return BY_ID.get(id); }
/** The current id for a stored generator id (merged generators map to the code generator). */
export function canonicalCodegenId(id: string): string { return LEGACY_IDS[id] ?? id; }

/**
 * Offered to tenants: verified generators, plus every catalog entry when the operator sets CODEGEN_ALLOW_UNVERIFIED=true
 * after smoke-testing their toolkit. An unverified generator is never shown as broken; it is simply not offered.
 */
export function isCodegenOffered(entry: CodegenEntry): boolean {
  return entry.verified || (typeof process !== "undefined" && process.env?.CODEGEN_ALLOW_UNVERIFIED === "true");
}
