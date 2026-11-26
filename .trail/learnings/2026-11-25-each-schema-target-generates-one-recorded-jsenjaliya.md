---
title: "Each schema target generates one recorded specification version, and every surface reads it from one registry"
author: Jsenjaliya
date: 2026-11-25
branch: main
cost: { minutes: 19, tokens: 95480 }
id: l-667bf901
scope: repo
status: active
src: agent
touches:
  - src/lib/schema-targets/spec-versions.ts
  - src/lib/event-specs/schema-format.ts
---

## Decided
- Each target generates the LATEST released version of its specification (checked 2026-11-25), recorded in one registry: Avro 1.12.2, JSON Schema 2020-12, OpenAPI 3.2.0, AsyncAPI 3.1.0 (also what Event Schema Central requires), PostgreSQL 19, Java 25 LTS, BigQuery and Spanner GoogleSQL (unversioned). The Schemas tab, deployment pickers, event builder labels, deploy panel, Git manifest (`spec`) and AsyncAPI schemaFormat strings all read it.
- The user chose to keep AsyncAPI's Avro media type at version=1.9.0 in event documents while the schemas are Avro 1.12.2. AsyncAPI (3.1.0 included) defines an Avro media type for 1.9.0 only. A document tagged 1.12.2 parses without error, but AsyncAPI tools (Code generator templates, HTML/Markdown docs) then treat the payload as opaque instead of Avro, and the parser's built-in Avro structure check (tied to the 1.9.0 media type) stops running. The registry's `asyncapiVersion` holds the AsyncAPI identifier.
- The user chose to keep Protobuf on proto3 (Edition 2024 is the latest): AsyncAPI defines Protobuf media types for proto2/proto3 only, the official TypeSpec Protobuf emitter writes proto3 only, and editions need protoc 32+ and registry support.
- Java is the latest LTS (25), not the latest short-term release (27).
- Change-log (bump) messages name formats without versions ("Avro → JSON Schema").

## Tried and ruled out
- Registering Avro 1.12.2 media types with our AsyncAPI parser and tagging documents 1.12.2: our validation could be kept, but standard AsyncAPI tooling would no longer read the payloads as Avro (see above).

## Watch out
- Guard tests tie the registry to the tools: the Avro AsyncAPI identifier must be one @asyncapi/avro-schema-parser lists, the AsyncAPI version must be one @asyncapi/specs knows, the JSON Schema version must match the emitter's $schema, and the OpenAPI version must match the emitter options (the real emitter writes openapi: 3.2.0).
- Stored event versions published as AsyncAPI 3.0.0 still validate (the structural validator accepts 3.0.0 and the current version).

In the code: src/lib/schema-targets/spec-versions.ts, src/lib/event-specs/schema-format.ts (SCHEMA_FORMATS), tests/unit/lib/schema-targets/spec-versions.test.ts.
