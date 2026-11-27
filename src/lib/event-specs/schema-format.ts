import type { FormatProfile, JsonSchemaDialect } from "./types";
import { requireTargetSpec } from "@/lib/schema-targets/spec-versions";

/** Spec §2: draft-07 is the default JSON Schema dialect (AsyncAPI compatibility). */
export const DEFAULT_JSON_SCHEMA_DIALECT: JsonSchemaDialect = "draft-07";

/**
 * Spec §7.2 step 4 — the exact `schemaFormat` strings, from `spec-versions.ts`: the AsyncAPI media type of each format's generated
 * version (Avro 1.12.2 schemas are tagged with AsyncAPI's Avro 1.9.0 media type, the only Avro one AsyncAPI defines).
 */
export const SCHEMA_FORMATS = {
  avro: `application/vnd.apache.avro+json;version=${requireTargetSpec("avro").asyncapiVersion ?? requireTargetSpec("avro").version}`,
  protobuf: `application/vnd.google.protobuf;version=${requireTargetSpec("protobuf").asyncapiVersion ?? requireTargetSpec("protobuf").version}`,
  jsonSchemaDraft07: "application/schema+json;version=draft-07",
  jsonSchema202012: `application/schema+json;version=${requireTargetSpec("json-schema").version}`,
} as const;

/**
 * A published payload's format, from its `schemaFormat`: `json-schema` is the dialect payloads are published in now
 * ({@link SCHEMA_FORMATS.jsonSchema202012}); an absent `schemaFormat` is AsyncAPI's default, JSON Schema draft-07.
 * Decisions read this, never display labels, so a label or registry version change cannot flip them.
 */
export type PayloadKind = "avro" | "json-schema" | "json-schema-draft-07" | "protobuf" | "other";
export function payloadKindOf(schemaFormat: unknown): PayloadKind {
  if (schemaFormat === undefined || schemaFormat === SCHEMA_FORMATS.jsonSchemaDraft07) return "json-schema-draft-07";
  if (typeof schemaFormat !== "string") return "other";
  if (schemaFormat.startsWith("application/vnd.apache.avro")) return "avro";
  if (schemaFormat.startsWith("application/vnd.google.protobuf")) return "protobuf";
  return schemaFormat === SCHEMA_FORMATS.jsonSchema202012 ? "json-schema" : "other";
}
/** Payloads an event delivered to Git may carry (`event-inputs.ts` refuses the others). */
export const GIT_PAYLOAD_KINDS: ReadonlySet<PayloadKind> = new Set(["avro", "json-schema"]);
/** Payloads the Code generator (ZenWave) writes Java from. */
export const JAVA_CODEGEN_PAYLOAD_KINDS: ReadonlySet<PayloadKind> = new Set(["avro", "json-schema", "json-schema-draft-07"]);

/** Fill the JSON Schema dialect default; drop a dialect on non-JSON formats. */
export function normalizeProfile(profile: FormatProfile): FormatProfile {
  return profile.format === "json-schema"
    ? { format: "json-schema", dialect: profile.dialect ?? DEFAULT_JSON_SCHEMA_DIALECT }
    : { format: profile.format };
}

export function sameProfile(a: FormatProfile, b: FormatProfile): boolean {
  const x = normalizeProfile(a);
  const y = normalizeProfile(b);
  return x.format === y.format && x.dialect === y.dialect;
}

export function schemaFormatFor(profile: FormatProfile): string {
  const p = normalizeProfile(profile);
  switch (p.format) {
    case "avro":
      return SCHEMA_FORMATS.avro;
    case "protobuf":
      return SCHEMA_FORMATS.protobuf;
    case "json-schema":
      return p.dialect === "2020-12" ? SCHEMA_FORMATS.jsonSchema202012 : SCHEMA_FORMATS.jsonSchemaDraft07;
  }
}

/** Suffix that qualifies one Message emitted in several formats (`OrderCreated_avro` / `OrderCreated_json`). */
export function formatSuffix(profile: FormatProfile): string {
  const p = normalizeProfile(profile);
  if (p.format === "avro") return "avro";
  if (p.format === "protobuf") return "proto";
  return p.dialect === "2020-12" ? "json2020" : "json";
}

/** Wire content types implied by a format profile (controller ruling R28). */
export const FORMAT_CONTENT_TYPES = {
  avro: "avro/binary",
  jsonSchema: "application/json",
  protobuf: "application/x-protobuf",
} as const;

/** Default message `contentType` for a payload emitted in `profile` (any JSON Schema dialect → `application/json`). */
export function contentTypeFor(profile: FormatProfile): string {
  switch (normalizeProfile(profile).format) {
    case "avro":
      return FORMAT_CONTENT_TYPES.avro;
    case "protobuf":
      return FORMAT_CONTENT_TYPES.protobuf;
    case "json-schema":
      return FORMAT_CONTENT_TYPES.jsonSchema;
  }
}
