---
title: "Avro event payloads get Java from the Avro compiler, in the Avro namespace, one file per named type"
author: Jsenjaliya
date: 2026-11-27
branch: main
cost: { minutes: 31, tokens: 537537 }
id: l-e72d13c2
scope: repo
status: active
src: agent
touches:
  - src/lib/codegen/avro-files.ts
  - src/lib/codegen/commands.ts
  - src/lib/codegen/local-runner.ts
  - tools/codegen/zenwave/pom.xml
  - tests/integration/codegen/smoke.test.ts
---

## Decided
- The Code generator has an Avro models step: ZenWave's AvroSchemaGeneratorPlugin, which runs the official Avro SpecificCompiler. It runs only when the version has Avro payloads; the jsonschema2pojo step runs only when it has JSON Schema payloads.
- Avro classes keep the Avro namespace as their Java package, never the tenant's derived package. A deserializer maps the writer schema's full name to a class, and the messaging code references payloads by that full name.
- Every named Avro type is written once, as its own .avsc, and nested definitions are replaced by full-name references. The compiler refuses a redefinition, and messages of one event often embed the same record.
- stringType=String and enableDecimalLogicalType=true, so a payload class has String and BigDecimal fields, not CharSequence and ByteBuffer.

## Tried and ruled out
- Compiling each payload file in one run: "Can't redefine" as soon as two messages share a record.
- Rewriting Avro namespaces to the derived Java packages: the classes would no longer match the registered schema's full name.

## Watch out
- An embedded record carries no `doc`, but its standalone payload does. Copies that differ only in `doc` count as one type, and the documented copy is kept. A real difference is refused, naming both messages.
- A namespace containing a Java keyword (tenant slug "default") is mangled by the Avro compiler to `default$`. This is valid Java, and SpecificData mangles the same way.

In the code: src/lib/codegen/avro-files.ts, src/lib/codegen/commands.ts (commandsFor, requires json-schema|avro|operations), src/lib/codegen/local-runner.ts, tools/codegen/zenwave/pom.xml (avro-schema-compiler 2.8.1, Avro 1.12.0), tests/integration/codegen/smoke.test.ts (needs CODEGEN_TOOLKIT).
