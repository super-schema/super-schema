// src/lib/schema-targets/spec-versions.ts
// The ONE place that says which version of each target's specification Super Schema generates. Every surface that names a format
// reads it from here: the Schemas tab, the deployment pickers, the event builder's representation labels, the Git manifest, and the
// AsyncAPI `schemaFormat` strings (`schema-format.ts`). Each is the latest released version of its specification (checked 2026-11-25),
// except Protobuf (proto3, see its basis); AsyncAPI media types use `asyncapiVersion` where AsyncAPI defines fewer versions. Generating
// another version on request is a later feature. Pure data, client-safe. Reference: docs/specification-versions.md.

/** The specification a target's output follows, and the version of it Super Schema generates. */
export interface TargetSpec {
  /** The specification or language: "Apache Avro", "JSON Schema", "GoogleSQL (BigQuery)". */
  name: string;
  /** The version as the specification names it: "1.12.2", "2020-12", "proto3", "GoogleSQL", "25 LTS". */
  version: string;
  /** Short label for badges and pickers: "Avro 1.12.2", "JSON Schema 2020-12", "Protobuf proto3". */
  label: string;
  /** The specification itself, for that version. */
  docsUrl: string;
  /** Why this is the version: what the generator writes, or what pins it. Shown as a tooltip. */
  basis: string;
  /**
   * The version an AsyncAPI `schemaFormat` media type names for this format, when AsyncAPI defines fewer versions than the format has:
   * AsyncAPI (3.1.0 included) defines an Avro media type for 1.9.0 only, so event documents tag Avro payloads `version=1.9.0` and
   * AsyncAPI tools (code generators, documentation) read them as Avro. Absent: the media type names `version`.
   */
  asyncapiVersion?: string;
}

const SPECS: Readonly<Record<string, TargetSpec>> = {
  avro: {
    name: "Apache Avro", version: "1.12.2", label: "Avro 1.12.2", docsUrl: "https://avro.apache.org/docs/1.12.0/specification/",
    basis: "Avro 1.12.2 is the latest Avro release (2026-08-23); the generated schemas use types and logical types (date, time, timestamp, decimal, duration, uuid) the 1.12 specification defines. In AsyncAPI event documents they are tagged with AsyncAPI's Avro media type, version=1.9.0, the only Avro version AsyncAPI defines, so AsyncAPI code generators and documentation read them as Avro; the schemas are valid under both.",
    asyncapiVersion: "1.9.0",
  },
  "json-schema": {
    name: "JSON Schema", version: "2020-12", label: "JSON Schema 2020-12", docsUrl: "https://json-schema.org/draft/2020-12",
    basis: "2020-12 is the latest JSON Schema release. The JSON Schema generator writes $schema: https://json-schema.org/draft/2020-12/schema.",
  },
  protobuf: {
    name: "Protocol Buffers", version: "proto3", label: "Protobuf proto3", docsUrl: "https://protobuf.dev/programming-guides/proto3/",
    basis: "The Protobuf generator writes syntax = \"proto3\". Protobuf Edition 2024 is newer, but AsyncAPI defines Protobuf media types for proto2 and proto3 only and the TypeSpec Protobuf emitter writes proto3, so proto3 stays until both support editions.",
    asyncapiVersion: "3",
  },
  openapi3: {
    name: "OpenAPI", version: "3.2.0", label: "OpenAPI 3.2.0", docsUrl: "https://spec.openapis.org/oas/v3.2.0",
    basis: "OpenAPI 3.2 is the latest specification line. The OpenAPI generator is configured with openapi-versions: 3.2.0.",
  },
  bigquery: {
    name: "GoogleSQL (BigQuery)", version: "GoogleSQL", label: "BigQuery GoogleSQL", docsUrl: "https://cloud.google.com/bigquery/docs/reference/standard-sql/data-definition-language",
    basis: "BigQuery DDL has no version number: it follows the GoogleSQL dialect (formerly Standard SQL), which BigQuery updates in place.",
  },
  spanner: {
    name: "GoogleSQL (Spanner)", version: "GoogleSQL", label: "Spanner GoogleSQL", docsUrl: "https://cloud.google.com/spanner/docs/reference/standard-sql/data-definition-language",
    basis: "Spanner DDL has no version number: it is written in the GoogleSQL dialect, not Spanner's PostgreSQL dialect.",
  },
  postgresql: {
    name: "PostgreSQL", version: "19", label: "PostgreSQL 19", docsUrl: "https://www.postgresql.org/docs/19/sql-createtable.html",
    basis: "PostgreSQL 19 is the latest release (2026-11-19). The DDL uses nothing newer than JSONB (9.4), so it also runs on every older supported release.",
  },
  "java-pojo": {
    name: "Java", version: "25 LTS", label: "Java 25 LTS", docsUrl: "https://docs.oracle.com/en/java/javase/25/",
    basis: "Java 25 is the latest long-term-support release (Java 27, 2026-09, is a short-term release). The classes use java.time and Jackson 2 annotations and no records or sealed types, so they also compile on Java 8 and later.",
  },
  asyncapi: {
    name: "AsyncAPI", version: "3.1.0", label: "AsyncAPI 3.1.0", docsUrl: "https://www.asyncapi.com/docs/reference/specification/v3.1.0",
    basis: "AsyncAPI 3.1.0 is the latest AsyncAPI release, and the version Event Schema Central requires. Event documents are assembled as AsyncAPI 3.1.0.",
  },
};

/** The specification version a target generates, or undefined for a target without one (code generators). */
export function targetSpec(key: string): TargetSpec | undefined {
  return Object.hasOwn(SPECS, key) ? SPECS[key] : undefined;
}

/** `targetSpec` for a target that must have one (the payload formats and AsyncAPI): throws on a key without it. */
export function requireTargetSpec(key: string): TargetSpec {
  const spec = targetSpec(key);
  if (!spec) throw new Error(`No specification version is recorded for target "${key}"`);
  return spec;
}
