# Format-native compatibility at publish, and registry subjects derived from AsyncAPI channels

Date: 2026-11-18 · Status: approved (approach B) · Branch: `feat/event-version-inputs`

## Intent

Super Schema is not a schema registry, and this design doesn't make it one. Two registry features are worth adopting because they
move failures earlier and remove hand-typed configuration:

1. **Format-native compatibility at publish.** Today a breaking change shows up at deploy time, when the registry's own
   compatibility check rejects a schema version that is already published (and immutable). The bump suggestion compares logical
   fields only (`suggestBump`), so it can't see format-level breaks: a renamed Avro field without an alias, a Protobuf field
   number change, or a JSON Schema property added to an open content model. Check the **generated** Avro, Protobuf and JSON
   Schema with each format's own rules when a schema version is published, under a compatibility mode the domain owns.
2. **Registry subjects derived from AsyncAPI channels.** Kafka serializers compute the subject from the topic and the record
   (`SubjectNameStrategy`). Super Schema has a hand-typed subject per workflow and a hand-written map of dependency subjects. A
   typo surfaces as `Subject not found` (40401) in a producer. An event already knows its topic (the channel address), its
   messages, and each message's payload and key. So one deployment of an event can register every message's schemas under
   subjects the clients will compute.

## Goals

- Compatibility modes `NONE`, `BACKWARD`, `BACKWARD_TRANSITIVE`, `FORWARD`, `FORWARD_TRANSITIVE`, `FULL`, `FULL_TRANSITIVE`,
  with Confluent semantics.
- Avro, Protobuf and JSON Schema checkers that run on the generated artifacts, with the file references of multi-file bundles
  resolved.
- Breaking changes stay possible: compatibility is checked only within the same **entity MAJOR version** (the
  `compatibilityGroup = major_version` idea). A MAJOR entity version starts a new group.
- Without a configured mode the check is **advisory**: BACKWARD against the latest version, reported and stored, never blocking.
  Existing tenants see no new refusals until a domain opts in.
- Event deployments can use a schema registry: one run registers the value schema of every message, and the key schema where
  there is one, under the subjects the strategy derives.
- Subject naming strategies `topic` (`<topic>-value`, `<topic>-key`), `record` (`<fully.qualified.Name>`) and `topic-record`
  (`<topic>-<fully.qualified.Name>`), set per workflow.
- Dependency subjects default to the reference name (Confluent's `DefaultReferenceSubjectNameStrategy`), so the dependency map
  becomes optional.

## Non-goals

- A runtime data plane: no schema-by-ID API, wire format, or serializers.
- Entity-level or product-level overrides of the compatibility mode (the domain policy only, for now).
- Checking compatibility against the registry's contents (the registry still runs its own check at registration; this one runs
  against Super Schema's own published history).
- Apicurio-native APIs (artifact groups, artifact state). Delivery stays on the Confluent-compatible protocol, which Apicurio also
  serves at `/apis/ccompat/v7`.
- Registering whole AsyncAPI documents.

## Anti-goals

- New refusals for anyone who did not opt in.
- Being stricter or looser than the registry in ways that surprise people. Where Confluent's rules are surprising (a property
  added to an open JSON Schema content model breaks BACKWARD), follow them and explain the finding, because the registry would
  reject the same change at deploy.

## Approaches considered

**Where the compatibility gate runs**

| Option | Trade-off |
| --- | --- |
| Entity promote (logical) | Has no generated artifacts, so it can't see format-level breaks. Rejected. |
| **Schema-version publish (per target)** | Has the exact Avro/Proto/JSON that will be deployed. Chosen. |
| Deploy preview | Already done by the registry; too late (the version is immutable by then). |

**Subject naming scope** (the user picked B)

| Option | Trade-off |
| --- | --- |
| A. Suggest subjects for entity registry workflows | Small, but each entity is still deployed separately, without its topic. |
| **B. Event registry delivery with derived subjects** | One run registers a whole topic. A new delivery path for events. Chosen. |

## Design

### 1. Compatibility

**Policy.** `Domain.policyTemplate.compatibility` holds one mode (`PolicyTemplateSchema`). The domain policy already travels to
the Git domain level file (`MANAGED_KEYS.Domain` includes `policyTemplate`), so Event Schema Central can read the same Super
Schema key (see the "Super Schema keys are primary" learning). The policy template editor gains a "Compatibility mode" select.
Absent means advisory.

**Checkers** (`src/lib/compatibility/`), pure, with no I/O:

- `avro.ts`: parses both bundles with `avsc` (named types from other bundle files go into a shared registry) and uses Avro
  schema resolution: `reader.createResolver(writer)` throws exactly when the reader can't read the writer's data. BACKWARD means
  reader = candidate, writer = previous; FORWARD swaps them.
- `protobuf.ts`: parses every bundle file with `protobufjs` and compares messages by full name and fields by number (wire
  rules, the same in both directions):
  - message removed
  - field type changed outside a wire-compatible group (`int32/uint32/int64/uint64/bool`, `sint32/sint64`,
    `fixed32/sfixed32`, `fixed64/sfixed64`, `string/bytes`, enum with the int32 group)
  - scalar changed to or from a message
  - singular changed to or from repeated
  - proto2 `required` added or removed
  - a field moved into or out of a `oneof`
  - enum value number removed (a warning)
  - a removed field number that isn't reserved (a warning)
- `json-schema.ts`: `check(reader, writer)` reports where data valid under the writer can be rejected by the reader. It covers:
  - type narrowed (`integer` ⊂ `number`)
  - property newly required
  - property added to an open writer, or removed from a closed reader (the content-model rules)
  - `additionalProperties` closed
  - enum and const narrowed
  - string, number and array bounds tightened
  - pattern or format added or changed
  - items and properties recursively
  - `$ref` (local and cross-file through the bundle)
  - `oneOf`/`anyOf` checked branch by branch
  - an `allOf` it can't prove compatible reported as unverifiable

  Cycles are guarded by a visited set.
- `check.ts`: `checkCompatibility({ format, mode, candidate, previous })` runs the directions the mode requires, against the
  latest previous version (non-transitive) or all of them (transitive), and returns
  `{ mode, compatible, checkedAgainst, findings[] }`. A finding is
  `{ against, direction, path, message, severity: "breaking" | "warning" }`. Only `breaking` findings make it incompatible.

**Gate.** `publishSchemaAction` (schema-version publish), for the `avro`, `protobuf` and `json-schema` targets, calls
`evaluateSchemaVersionCompatibility` (`src/services/schema-compatibility.service.ts`), which:
- loads the domain mode
- maps each schema version's `entityVersion` (sequence) to its entity MAJOR through `EntityVersion`
- picks the previous `published`/`deployed` versions of the same target in the candidate's MAJOR group, newest first (a version
  whose MAJOR is unknown is in every group)
- runs the check

On `compatible: false` under a configured mode, the publish is refused with code `INCOMPATIBLE_SCHEMA`. The message names the
mode, up to five findings, and the fix: make the change compatible, or publish the entity as a new MAJOR version. The full report
travels with the refusal. Otherwise the report is stored on the published version as `SchemaVersion.compatibility`. A checker
crash (malformed legacy artifact) is recorded as an unverifiable advisory note and never blocks.

### 2. Subjects

**Strategy.** `WorkflowSettings.subjectStrategy: "topic" | "record" | "topic-record"`, default `topic`, edited with the
workflow (not a per-deployment variable: it has to match the client configuration).

**Pure naming** (`src/lib/deployments/subject-naming.ts`):
- `recordName(schemaType, schema)`: the Avro full name (`namespace.name`), the first Protobuf message's full name
  (`package.Message`), or the JSON Schema `title`, which is required for record strategies.
- `strategySubject(strategy, { topic, recordName, role })`.

**Entities** (`registryNodes`):
- The root subject is the explicit `subject`. When it's blank and the strategy is `record`, it's derived from the root schema;
  otherwise the existing "subject is required" refusal stays.
- A dependency file without a configured subject uses the name it's referenced by (an Avro full name, a Protobuf import path,
  a JSON `$ref`). The Protobuf metadata-options default (`<subject>-metadata-options`) is unchanged.

**Events** (`src/lib/deployments/event-registry.ts`, `eventRegistryNodes`), built from the published
`EventSpecVersion.resolvedSpec`, with internal keys stripped like the Git inputs:

1. For each channel, its messages are the operations' `messageRefs` on it plus `channel.messageRefs`.
2. Each message's profile is `channel.messageProfiles[id] ?? message.profile ?? channel.profile`. The payload artifact in that
   profile becomes the value node; the key artifact in the same format becomes the key node.
3. Topic strategies need a fixed channel address (not null, no `{param}`). Several messages with different value schemas on one
   channel under `topic` are refused, with the hint to use `record` or `topic-record`.
4. Identical subject and schema pairs dedupe; one subject with two different schemas is refused.
5. Protobuf payloads must be self-contained (no imports besides `google/protobuf/*`).
6. Nodes have no dependencies (event payload artifacts are self-contained).

The nodes are frozen into the plan as `ArtifactBundle.registryNodes` at preview. `RegistryClient.preview/deliver` use them when
present, so the existing idempotent register, lookup and receipt path is reused unchanged. The preview lists every subject.

**Methods.** `registryCapable(target)` is true for `avro`, `json-schema`, `protobuf` and `asyncapi`. It replaces
`registryTarget` in method validation, the tenant "Target deployment methods" checkboxes, and the workflow target picker.
Defaults are unchanged: AsyncAPI keeps Git and API until an administrator ticks "Schema registry".

**UI.**
- The product workflow editor shows a "Subject naming" select for registry workflows.
- The event deploy form hides the subject inputs and says the subjects are derived. The preview lists them.
- The entity form's subject placeholder says it can be left blank under the record strategy.

## Verification

- Unit tests for each checker: the classic cases (Avro default/alias/promotion/enum default; Protobuf number and type and
  label; JSON open/closed content model, required, enum, bounds, `$ref`), for mode and direction selection, and for transitive
  versus latest-only.
- Unit tests for naming and for event node derivation (topic, record and topic-record; key schemas; topic conflicts;
  parameterised addresses; dedupe), and for dependency-subject defaults.
- A service test for MAJOR grouping and enforced versus advisory behavior.
- `npx tsc --noEmit`, `npx vitest run` on the touched areas, and lint.

## Left to the builder

- Wording of the messages and UI labels.
- Whether advisory reports appear in the version list. Stored now; showing them is a follow-up.
