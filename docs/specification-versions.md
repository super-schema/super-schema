# Specification versions

Each schema target generates exactly one version of its specification. The version is recorded once, in
`src/lib/schema-targets/spec-versions.ts`, and every surface reads it from there:

- **Schemas tab:** each target in the list, with "Generated as …" in the target's panel (linked to that specification, with the reason under it).
- **Deployments:** target pickers ("Avro Schema · Avro 1.12.2") and the event deploy panel's payload format.
- **Event builder:** the Payload representation select and its note ("Auto → Avro 1.12.2 — …").
- **Git manifests:** each `.superschema/<format>.manifest.json` has `spec: { name, version }` (AsyncAPI for events).
- **AsyncAPI documents:** the `asyncapi` version and each payload's `schemaFormat` media type (`src/lib/event-specs/schema-format.ts`).

## Versions (checked 2026-11-25)

| Target | Version | Why this version |
| --- | --- | --- |
| Avro | 1.12.2 | Latest Avro release (2026-08-23). In AsyncAPI documents the payload's media type says `version=1.9.0`; see below. |
| JSON Schema | 2020-12 | Latest release. The emitter writes `$schema: https://json-schema.org/draft/2020-12/schema`. |
| Protobuf | proto3 | Kept on purpose (Edition 2024 is newer); see below. |
| OpenAPI | 3.2.0 | Latest line. The emitter is configured with `openapi-versions: ["3.2.0"]`. |
| AsyncAPI (events) | 3.1.0 | Latest release, and the version Event Schema Central requires. Stored versions published as 3.0.0 still validate. |
| PostgreSQL | 19 | Latest release (2026-11-19). The DDL uses nothing newer than JSONB (9.4), so it runs on older releases too. |
| Java POJO | 25 LTS | Latest long-term-support release (27 is a short-term release). The classes also compile on Java 8+. |
| BigQuery DDL | GoogleSQL | BigQuery publishes no version number; DDL follows the GoogleSQL dialect. |
| Spanner DDL | GoogleSQL | No version number; the DDL uses Spanner's GoogleSQL dialect, not its PostgreSQL dialect. |

Generating another version on request (Avro 1.11, OpenAPI 3.1, …) is a later feature.

## Two deliberate exceptions

**Avro in AsyncAPI documents.** AsyncAPI (3.1.0 included) defines an Avro media type for Avro 1.9.0 only. So event documents
keep `schemaFormat: application/vnd.apache.avro+json;version=1.9.0` for Avro payloads, and the UI shows "Avro 1.12.2". A
document tagged `version=1.12.2` parses without error, but AsyncAPI tools (the Code generator templates, HTML and Markdown
docs) then treat the payload as opaque instead of reading it as Avro, and the parser's built-in Avro structure check, which
is tied to the 1.9.0 media type, stops running. The generated schemas use only types and logical types that both versions
define. The registry holds the AsyncAPI identifier as `asyncapiVersion`.

**Protobuf stays on proto3.** Edition 2024 (`edition = "2024"`) is the latest Protobuf edition. But AsyncAPI defines
Protobuf media types for proto2 and proto3 only, the official TypeSpec Protobuf emitter writes proto3 only, consumers need
protoc 32+ for editions, and schema registry support is unverified. Revisit when those support editions.

## JSON Schema dialect in events

A message's JSON Schema payload follows the entity's dialect (2020-12, which every entity renders) unless its channel names
one. A channel set to JSON Schema in the builder starts on 2020-12. Kafka keys stay draft-07. Git delivery refuses draft-07
payloads, so a draft-07 error on deployment means the version was published before this rule, or its channel names draft-07.

## Changing a version

Change the entry in `spec-versions.ts` and make the generator follow. Guard tests (`tests/unit/lib/schema-targets/spec-versions.test.ts`) fail when they disagree:

- the Avro AsyncAPI identifier must be one `@asyncapi/avro-schema-parser` lists;
- the AsyncAPI version must be one `@asyncapi/specs` knows;
- the JSON Schema version must match the emitter's `$schema`;
- the OpenAPI version must match the emitter options. A real-emitter test also asserts the output says `openapi: 3.2.0`.

Change-log (bump) messages name formats without versions ("Avro → JSON Schema"): a representation change is about the format.
