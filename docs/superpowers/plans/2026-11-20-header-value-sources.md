# Header Value Sources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Headers on message traits and messages declare where their value comes from (CloudEvents, payload field, runtime supplier,
fixed value, or the caller), and the generated producer fills every header the caller leaves empty.

**Architecture:** Sources are authored on traits (`spec["x-header-sources"]`) with per-message overrides (`DocMessage.headerSources`),
resolved into `ResolvedTrait`/`ResolvedMessage`, and emitted by the assembler into each message's **effective** headers schema
(traits flattened, `required` unioned) as `x-runtime-expression` / `default` / `const`. ZenWave consumes those; a small Java helper
covers whatever Task 0 shows ZenWave doesn't do.

**Tech Stack:** TypeScript, Next.js, Vitest, Prisma (no migration needed), ZenWave SDK (Spring Cloud Stream) for codegen.

**Spec:** `docs/superpowers/specs/2026-11-20-header-value-sources-design.md`

## Global Constraints

- Beta: no backward-compatibility work. No shims, no migration notices, no preserving old emitted output. Fix forward.
- Source kinds, exactly: `caller` | `cloudevents` | `payload` | `supplier` | `constant`. Every kind except `caller` is a default; a caller-supplied value wins.
- Trait sources live at `spec["x-header-sources"]` and never reach the emitted document as written.
- Effective source precedence: message override › last trait in `traitKeys` order that sets one › `caller`.
- Effective `required` = union over all contributors.
- CloudEvents names are authored unprefixed; emitted prefix by channel protocol: `kafka` → `ce_`, `http`/`https`/`ws`/`wss` → `ce-`, `amqp`/`amqp1` → `cloudEvents_`, `mqtt`/`mqtt5` → no prefix, any other → `ce_`.
- Emitted forms: `$message.payload#<pointer>`, `$<supplierName>`, `$cloudEventsIdSupplier`, `$cloudEventsTimeSupplier`, `$message.key` (key only if Task 0 confirms), `const: "1.0"` for specversion, `default: <value>` for derived CE values and `constant`.
- Payload pointers are RFC 6901, must not cross an array.
- Bump levels: any source change → patch; CloudEvents `type` value change → major. Header schema changes stay with the existing `payload-compatibility.ts` checks (subjects `headers` / `trait-headers`): no new task.
- Built-in traits change in place (same id, same name).
- Run tests with `npx vitest run <path>`; typecheck with `npx tsc --noEmit`.

## Review Focus

1. A payload field whose name contains `/` or `~` (pointer `/a~1b`, `/x~0y`) must resolve, not report missing. → Task 4 test.
2. An Avro payload field typed `["null","string"]` must resolve and warn `HEADER_SOURCE_OPTIONAL_FIELD` when the header is required. → Task 4 test.
3. One message on a Kafka and an HTTP channel must emit two variants, one with `ce_id` and one with `ce-id`. → Task 3 test.
4. The instant (draft) Code panel uses placeholder payload schemas; pointer checks must not report errors there. → Task 4 test.
5. A malformed `x-header-sources` value (array, unknown kind, empty pointer) must surface as a document problem, never throw. → Task 1 test.

---

### Task 0: ZenWave capability spike (throwaway)

**Files:**
- Create: `docs/superpowers/specs/notes/2026-11-20-zenwave-header-spike.md` (findings only; spike code is not committed)

- [ ] **Step 1:** In a scratch dir outside the repo, resolve the ZenWave version from `tools/codegen/zenwave/pom.xml` (needs Maven network access). Hand-write an AsyncAPI 3 doc with one Kafka send operation, a JSON payload and an Avro payload, and headers using: `x-runtime-expression: $message.payload#/tenantId`, `$tracingIdSupplier`, `$cloudEventsIdSupplier`, `$message.key`, a `default:` header, and a required header with no source.
- [ ] **Step 2:** Generate with the Spring Cloud Stream plugin (`role: provider`, `style: imperative`) the way `src/lib/codegen/commands.ts` does, and read the generated producer.
- [ ] **Step 3:** Record, per header form, a yes/no for each question: filled when absent? caller value wins? missing required header fails the send? Also: does a custom supplier name compile and resolve a bean of that name?
- [ ] **Step 4:** Write the findings note with a final line `HELPER_NEEDED: yes|no` and `KEY_EXPRESSION: yes|no`. Commit.

```bash
git add docs/superpowers/specs/notes/2026-11-20-zenwave-header-spike.md
git commit -m "docs: ZenWave header-population spike findings"
```

### Task 1: Header source model and parsing

**Files:**
- Create: `src/lib/events/header-sources.ts`
- Modify: `src/lib/events/document/types.ts` (`DocMessage`), `src/lib/events/document/parse.ts:284-302` (message reader), `src/lib/events/document/parse.ts:326` (trait reader), `src/lib/event-specs/types.ts` (`ResolvedTrait`, `ResolvedMessage`)
- Test: `tests/unit/lib/events/header-sources.test.ts`, `tests/unit/lib/events/document/parse-new-fields.test.ts`

**Interfaces:**
- Produces (from `src/lib/events/header-sources.ts`):
  - `type CloudEventsAttribute = "id" | "source" | "specversion" | "type" | "time" | "datacontenttype" | "dataschema" | "subject" | "partitionkey"`
  - `type HeaderSource = { kind: "caller" } | { kind: "cloudevents"; attribute: CloudEventsAttribute } | { kind: "payload"; pointer: string } | { kind: "supplier"; name: string } | { kind: "constant"; value: string }`
  - `type HeaderSources = Record<string, HeaderSource>`
  - `const HEADER_SOURCES_KEY = "x-header-sources"`
  - `readHeaderSources(value: unknown, pointer: string): { sources: HeaderSources; problems: DocumentProblem[] }`
  - `splitHeaderSources(spec: JsonObject, pointer: string): { spec: JsonObject; sources: HeaderSources; problems: DocumentProblem[] }` (returns `spec` without the key)
  - `describeHeaderSource(source: HeaderSource): string` (stable text for bump reasons and UI, e.g. `payload /tenantId`)
- Produces (types): `DocMessage.headerSources?: HeaderSources`; `ResolvedTrait.headerSources?: HeaderSources`; `ResolvedMessage.headerSources?: HeaderSources` (message overrides only).

- [ ] **Step 1: Write failing tests** in `header-sources.test.ts`:
  - `readHeaderSources({ tenantId: { kind: "payload", pointer: "/tenantId" } }, "/x")` → sources equal input, no problems.
  - `{ caller: { kind: "caller" } }` → `caller` entries are dropped from `sources` (absent = caller).
  - Review Focus 5: `[]`, `{ a: { kind: "nope" } }`, `{ a: { kind: "payload", pointer: "" } }`, `{ a: { kind: "payload", pointer: "tenantId" } }`, `{ a: { kind: "cloudevents", attribute: "bogus" } }`, `{ a: { kind: "supplier", name: "1x" } }` → each yields one problem whose pointer starts with `/x`, never throws.
  - `splitHeaderSources({ summary: "s", "x-header-sources": { id: { kind: "cloudevents", attribute: "id" } } }, "/t")` → `spec` is `{ summary: "s" }`, `sources.id.kind === "cloudevents"`.
  - Supplier names must match `/^[A-Za-z_][A-Za-z0-9_]*$/`.
- [ ] **Step 2:** In `parse-new-fields.test.ts`, add: a message with `headerSources: { tenantId: { kind: "payload", pointer: "/tenantId" } }` parses into `DocMessage.headerSources`; an invalid one yields a problem at `/messages/0/headerSources/...`.
- [ ] **Step 3:** Run `npx vitest run tests/unit/lib/events/header-sources.test.ts tests/unit/lib/events/document/parse-new-fields.test.ts` → FAIL.
- [ ] **Step 4:** Implement `header-sources.ts`; add the `DocMessage` field and parse it in the message reader via `readHeaderSources`; in the inline-trait reader, validate `spec["x-header-sources"]` with `readHeaderSources` (keep it in `spec`). Add the two `Resolved*` fields.
- [ ] **Step 5:** Run the tests → PASS. Run `npx tsc --noEmit` → no errors.
- [ ] **Step 6: Commit** `feat(events): header value source model and parsing`.

### Task 2: Resolve sources and CloudEvents defaults

**Files:**
- Create: `src/lib/event-specs/cloudevents.ts`
- Modify: `src/lib/events/catalog-mapping.ts:43` (`toResolvedTrait`), `src/lib/events/document/resolve.ts:21-50,195-210` (input + local traits + messages), `src/features/events/builder/cloudevents-values.ts` (use the lib function for values), `src/services/events/event-snapshot.ts:34,167,396` (pass context), `src/lib/events/document/instant-asyncapi.ts:215` (pass context)
- Test: `tests/unit/lib/event-specs/cloudevents.test.ts`, `tests/unit/lib/events/document/resolve-new-fields.test.ts`

**Interfaces:**
- Consumes: Task 1 `splitHeaderSources`, `HeaderSources`, `CloudEventsAttribute`.
- Produces:
  - `interface CloudEventsContext { tenantSlug: string; domainSlug: string; productSlug: string; schemaBasePath?: string; payloadLinks: ReadonlyMap<string, { href: string; versionLabel: string | null }> }` (payloadLinks by message key)
  - `cloudEventsDefaults(doc: EventDocument, message: DocMessage, ctx: CloudEventsContext, entityFormats?: EntityFormats): Partial<Record<CloudEventsAttribute, string>>` → keys `type`, `source`, `datacontenttype`, `dataschema` (when derivable). Values identical to today's builder rules in `cloudevents-values.ts` (type = `tenant.domain.product.message` segments; source = `doc.cloudEventsSource` or `/tenant/domain/product`; dataschema = base path + href with `/schemas/` → `/schema/` + `?version=`).
  - `ResolveDocumentInput.cloudEvents?: CloudEventsContext`
  - `ResolvedMessage.cloudEventsDefaults?: Partial<Record<CloudEventsAttribute, string>>`
  - `ResolvedTrait.headerSources` filled from `spec["x-header-sources"]`; the key is removed from `ResolvedTrait.spec`.

- [ ] **Step 1: Write failing tests:**
  - `cloudevents.test.ts`: for tenant `acme`, domain `payments`, product `checkout`, message name `Order Created` → `type === "acme.payments.checkout.order-created"`, `source === "/acme/payments/checkout"`; with `doc.cloudEventsSource = "/apps/x"` → `source === "/apps/x"`; with payload link `{ href: "/schemas/payments/checkout/e1", versionLabel: "2.1" }` and base `https://s.example.com` → `dataschema === "https://s.example.com/schema/payments/checkout/e1?version=2.1"`.
  - `resolve-new-fields.test.ts`: a library trait whose spec has `x-header-sources` resolves with `headerSources` set and no `x-header-sources` key in `spec`; same for an inline trait; a message's `headerSources` lands on `ResolvedMessage.headerSources`; with `cloudEvents` context, `ResolvedMessage.cloudEventsDefaults.type` is set.
- [ ] **Step 2:** Run both → FAIL.
- [ ] **Step 3:** Implement. Move the value rules out of `cloudevents-values.ts` into `cloudEventsDefaults`; `cloudEventsValues` keeps its notes/kinds and reads values from it. In `event-snapshot.ts`, extend the event select with `tenant.slug` and `domain.slug`, read `schemaBasePath` from tenant event authoring settings (`src/lib/events/authoring.ts`), and build `payloadLinks` from the pinned payload entities' hrefs and labels already loaded for rendering. `instant-asyncapi.ts` passes the context when its options carry a scope (add optional `cloudEvents?: CloudEventsContext` to its options).
- [ ] **Step 4:** Run the tests plus `tests/unit/lib/events/document/resolve.test.ts` and `tests/unit/lib/events/document/cloudevents-source.test.ts` → PASS. `npx tsc --noEmit` → clean.
- [ ] **Step 5: Commit** `feat(events): resolve header sources and CloudEvents defaults`.

### Task 3: Effective headers emission

**Files:**
- Create: `src/lib/event-specs/effective-headers.ts`
- Modify: `src/lib/event-specs/assemble.ts:335-336` (variant key), `:362-367` (message headers), `:450-475` (trait components)
- Test: `tests/unit/lib/event-specs/effective-headers.test.ts`, `tests/unit/lib/event-specs/assemble.test.ts`; refresh goldens under `tests/unit/lib/event-specs/__golden__/` and `tests/unit/lib/events/document/__golden__/`

**Interfaces:**
- Consumes: Task 1 types; Task 2 `ResolvedMessage.cloudEventsDefaults`, `ResolvedTrait.headerSources`.
- Produces:
  - `cloudEventsPrefix(protocol: string): string` (table in Global Constraints)
  - `interface HeaderContributor { name: string; schema: JsonObject; sources?: HeaderSources }` (trait name or `"message"`)
  - `effectiveHeaders(input: { contributors: HeaderContributor[]; overrides?: HeaderSources; protocol: string; cloudEventsDefaults?: Partial<Record<CloudEventsAttribute, string>>; pointer: string }): { schema?: JsonObject; sources: HeaderSources; diagnostics: Diagnostic[] }`
  - `applySourceToProperty(property: JsonObject, source: HeaderSource, ceDefaults?: Partial<Record<CloudEventsAttribute, string>>): JsonObject` (the emission table in the spec §3)

- [ ] **Step 1: Write failing tests** in `effective-headers.test.ts`:
  - Two contributors `A {required:[traceparent], properties:{traceparent}}`, `B {required:[tenantId], properties:{tenantId}}` → `required` is `["traceparent","tenantId"]` (contributor order, no duplicates), both properties present.
  - Override wins: trait source `payload /tenantId`, override `payload /account/tenantId` → property has `x-runtime-expression: "$message.payload#/account/tenantId"`.
  - CloudEvents on `kafka`: header `id` with `cloudevents:id` → emitted name `ce_id`, `x-runtime-expression: "$cloudEventsIdSupplier"`; `specversion` → `const: "1.0"`; `type` with defaults `{type:"acme.p.c.order-created"}` → `default: "acme.p.c.order-created"` and **no** `const` (Review Focus: caller override stays valid).
  - Same on `http` → `ce-id`; on `mqtt` → `id`.
  - Header authored as `ce_id` with a cloudevents source → diagnostic `CLOUDEVENTS_PREFIXED_NAME` (error).
  - Two contributors define `tenantId` differently → `HEADER_REDEFINED` (warning), later definition kept.
  - Override names a header no contributor has → `HEADER_SOURCE_UNKNOWN_HEADER` (error).
  - `constant` `"x"` → `default: "x"`; `supplier tracingIdSupplier` → `x-runtime-expression: "$tracingIdSupplier"`; `caller` → property unchanged.
  - `cloudevents:subject` → property unchanged (caller). `cloudevents:partitionkey` on a message that pins a key → `x-runtime-expression: "$message.key"` if Task 0 recorded `KEY_EXPRESSION: yes`, else unchanged.
- [ ] **Step 2:** In `assemble.test.ts`, Review Focus 3: one message used by a Kafka channel and an HTTP channel with the CloudEvents trait → two `components.messages` entries, one with `ce_id`, one with `ce-id`. Also: message `traits` still lists the `$ref`s, and `components.messageTraits.<t>.headers` carries trait-default `payload`/`supplier` expressions but no `default` from CE values.
- [ ] **Step 3:** Run → FAIL.
- [ ] **Step 4:** Implement `effective-headers.ts`. In `assemble.ts`, build contributors from each referenced MESSAGE trait (`trait.headers` artifact via `headersSchema`, else `trait.spec.headers`) then `msg.headers`; replace the message `headers` block with `effectiveHeaders(...)`; append the CloudEvents prefix to `variantOn`'s key when any effective source is `cloudevents`.
- [ ] **Step 5:** Run the new tests → PASS. Run `npx vitest run tests/unit/lib/event-specs tests/unit/lib/events/document`; update goldens with `npx vitest run -u` only for diffs caused by effective headers/prefixes, and read each golden diff before accepting.
- [ ] **Step 6: Commit** `feat(event-specs): emit effective headers with value sources`.

### Task 4: Payload pointer validation

**Files:**
- Create: `src/lib/event-specs/payload-pointer.ts`
- Modify: `src/lib/event-specs/assemble.ts` (call per message variant after payload selection), `src/lib/event-specs/types.ts` (`ResolvedEventSpec.skipHeaderSourceChecks?: boolean`), `src/lib/events/document/instant-asyncapi.ts` (set it)
- Test: `tests/unit/lib/event-specs/payload-pointer.test.ts`, `tests/unit/lib/events/document/instant-asyncapi.test.ts`

**Interfaces:**
- Consumes: Task 3 effective `sources` per message.
- Produces: `resolvePayloadPointer(artifact: SchemaArtifact, pointer: string): { kind: "found"; type?: string; optional: boolean } | { kind: "missing" } | { kind: "array" }` — walks JSON Schema `properties` (through local `$ref`) and Avro record `fields` (through named types and `["null", T]` unions).

- [ ] **Step 1: Write failing tests** in `payload-pointer.test.ts`:
  - JSON Schema `{properties:{customer:{properties:{id:{type:"string"}}, required:["id"]}}, required:["customer"]}` + `/customer/id` → found, `type:"string"`, `optional:false`.
  - `/missing` → missing; `/items/0` over an array property → array.
  - Review Focus 1: property `"a/b"` with pointer `/a~1b` → found; property `"x~y"` with `/x~0y` → found.
  - Review Focus 2: Avro field `{name:"tenantId", type:["null","string"]}` + `/tenantId` → found, `optional:true`.
  - Through `$ref: "#/definitions/Customer"` → found.
- [ ] **Step 2:** Assembler-level tests in `assemble.test.ts`: missing pointer → `HEADER_SOURCE_POINTER_MISSING` (error) with a pointer naming the message; array → `HEADER_SOURCE_POINTER_ARRAY` (error); required header on optional field → `HEADER_SOURCE_OPTIONAL_FIELD` (warning); header `type: integer` from a string field → `HEADER_SOURCE_TYPE_MISMATCH` (warning); a trait-default pointer missing in only the second of two messages → exactly one error, on the second message.
- [ ] **Step 3:** Review Focus 4: in `instant-asyncapi.test.ts`, a draft with a payload source over placeholder schemas produces no `HEADER_SOURCE_POINTER_*` diagnostics.
- [ ] **Step 4:** Run → FAIL. Implement. Run → PASS.
- [ ] **Step 5: Commit** `feat(event-specs): validate payload header sources`.

### Task 5: Version bump rules for sources

**Files:**
- Modify: `src/lib/events/document/bump.ts:13-27` (`EventBumpSide`), `:169-200` (`compareMessages`), `:217-232` (traits), `src/services/events/event-publish-facts.ts:240-260` (`sideOf`)
- Test: `tests/unit/lib/events/document/bump.test.ts`

**Interfaces:**
- Consumes: Task 1 `splitHeaderSources`, `describeHeaderSource`.
- Produces: `EventBumpSide.librarySources?: Readonly<Record<string, HeaderSources>>` (by library trait id; `sideOf` fills it from each `FrozenTrait.spec`).

- [ ] **Step 1: Write failing tests:**
  - Inline trait source `payload /tenantId` → `payload /account/tenantId` → decision `patch`, reason `Trait "T": header "tenantId" source payload /tenantId → payload /account/tenantId`.
  - Library trait source change (via `librarySources`) → `patch`.
  - Message override added → `patch`; `caller` → `cloudevents:id` → `patch`.
  - A change in a library trait's `x-header-sources` alone must not produce the inline `Trait "…" changed` minor.
  - CloudEvents `type`: message with an effective `cloudevents:type` source whose `name` changes → `major` with reason `Message "M": CloudEvents type changes`; a `constant` source on a header named `type` whose value changes → `major`.
- [ ] **Step 2:** Run → FAIL. Implement: exclude `x-header-sources` from `traitContent` and compare sources separately (patch per changed header). Run → PASS.
- [ ] **Step 3: Commit** `feat(events): bump rules for header value sources`.

### Task 6: Built-in traits in place

**Files:**
- Modify: `src/lib/events/bundled-traits.ts` (header comment, `cloudEvents`, `traceContext`), `src/services/events/bundled-traits.service.ts:38-75` (`ensureBundledTraits`)
- Test: `tests/unit/lib/events/bundled-traits.test.ts`, `tests/unit/lib/events/document/bundled-trait-emission.test.ts`

**Interfaces:**
- Consumes: Task 1 `HEADER_SOURCES_KEY`.
- Produces: `ensureBundledTraits` result gains `updated: string[]` (names of rows rewritten).

- [ ] **Step 1: Write failing tests:**
  - `cloudEvents.spec["x-header-sources"]` maps each of `specversion,id,source,type,time,datacontenttype,dataschema` to `{kind:"cloudevents", attribute:<same>}` and has no entry for `subject`.
  - `traceContext.spec["x-header-sources"].traceparent` is `{kind:"supplier", name:"tracingIdSupplier"}`.
  - `bundled-trait-emission.test.ts`: an event using `CloudEvents` on Kafka emits `ce_id` with `$cloudEventsIdSupplier` and no `x-header-sources` key anywhere in the document.
  - Service: a tenant row whose spec differs from the definition is rewritten (spec deep-equals the definition, same id and name) and listed in `updated`; an identical row is untouched.
- [ ] **Step 2:** Run → FAIL. Implement; replace the "never edited, new id instead" comment with the in-place rule. Run → PASS.
- [ ] **Step 3: Commit** `feat(events): built-in traits carry header sources, updated in place`.

### Task 7: Git inputs skip transport headers

**Files:**
- Modify: `src/lib/repository-layout/event-inputs.ts:85-112` (`traitExtensions`, `headerExtensions`)
- Test: `tests/unit/lib/repository-layout/event-inputs.test.ts`

**Interfaces:**
- Consumes: `ResolvedTrait.headerSources` (Task 2).
- Produces: `headerExtensions(traitName: string, headers: JsonObject | undefined, sources?: HeaderSources)`.

- [ ] **Step 1: Write failing tests:** a trait header `tenantId` with source `payload /tenantId` → not in the extensions map and no throw; the same header with no source still throws the existing name-rule error; a `supplier` header is skipped too.
- [ ] **Step 2:** Run → FAIL. Implement (skip names whose source kind is `payload` or `supplier`). Run → PASS.
- [ ] **Step 3: Commit** `feat(layout): payload and supplier headers are not CloudEvents extensions`.

### Task 8: Import sources from AsyncAPI

**Files:**
- Modify: `src/lib/events/import/map-document.ts` (message and message-trait header mapping)
- Test: `tests/unit/lib/events/import/` (add `header-sources-import.test.ts`)

**Interfaces:**
- Consumes: Task 1 types; Task 3 `cloudEventsPrefix`.

- [ ] **Step 1: Write failing tests:** importing a trait header with `x-runtime-expression: $message.payload#/tenantId` → trait `spec["x-header-sources"].tenantId = {kind:"payload", pointer:"/tenantId"}`; `$cloudEventsIdSupplier` on `ce_id` → `{kind:"cloudevents", attribute:"id"}` under the unprefixed name `id`; `$tracingIdSupplier` → supplier; a `default` on a non-CE header → `constant`. The `x-runtime-expression` key does not remain in the imported headers schema.
- [ ] **Step 2:** Run → FAIL. Implement. Run → PASS.
- [ ] **Step 3: Commit** `feat(import): read header value sources from AsyncAPI`.

### Task 9: Authoring UI

**Files:**
- Create: `src/features/events/shared/HeaderSourceSelect.tsx`
- Modify: `src/features/events/traits/TraitEditor.tsx`, `src/features/events/builder/sections/PropertiesCard.tsx`, `src/features/events/builder/sections/MessagesSection.tsx`, `src/features/events/event-page/AsyncApiVisual.tsx`, `src/components/custom/deployments/CodegenPicker.tsx`
- Test: `tests/unit/features/events/header-source-select.test.tsx` (React Testing Library, following the nearest existing component test's setup)

**Interfaces:**
- Consumes: Task 1 types and `describeHeaderSource`; Task 3 `effectiveHeaders` (for the message card's computed view).
- Produces: `HeaderSourceSelect(props: { header: string; value: HeaderSource | undefined; payloadFields: string[]; onChange: (next: HeaderSource | undefined) => void; disabled?: boolean })`.

- [ ] **Step 1: Write failing tests:** options read *Set by caller* · *CloudEvents* · *From payload* · *Runtime supplier* · *Fixed value*; every option except *Set by caller* shows the hint "default; the caller can override"; choosing *From payload* then field `customer/id` calls `onChange({kind:"payload", pointer:"/customer/id"})`; choosing *Set by caller* calls `onChange(undefined)`; `disabled` renders read-only (built-in traits).
- [ ] **Step 2:** Run → FAIL. Implement the component.
- [ ] **Step 3:** Wire it: trait editors write `spec["x-header-sources"]`; the message "Headers" card lists effective headers (name, type, required, source, origin trait) with an override control writing `DocMessage.headerSources`, payload fields from the message's pinned payload; `AsyncApiVisual` shows the source next to each header (read `x-runtime-expression` / `default` / `const`); `CodegenPicker` shows "Only the Code generator fills headers from their value sources" when the event has any source.
- [ ] **Step 4:** Run the test → PASS. `npx tsc --noEmit` → clean. Start the app (`npm run dev`), add the CloudEvents trait and a payload-sourced header to a Kafka event, and confirm the Code panel shows `ce_id` with `$cloudEventsIdSupplier` and the payload expression.
- [ ] **Step 5: Commit** `feat(ui): header value source authoring`.

### Task 10: Producer helper and codegen smoke test

Skip Step 2–3 if Task 0 recorded `HELPER_NEEDED: no`.

**Files:**
- Create: `tools/codegen/zenwave/templates/CloudEventsHeadersInterceptor.java.hbs` (or the location Task 0 shows the plugin reads custom templates from)
- Modify: `src/lib/codegen/plan.ts` / `src/lib/codegen/commands.ts` (add the helper to the Code generator output when the event has any source), `tests/integration/codegen/smoke.test.ts`
- Test: `tests/integration/codegen/smoke.test.ts`

- [ ] **Step 1: Write the failing smoke test:** generate the Code generator output for a fixture event with every source kind; assert the generated producer (and helper, if any) contains the payload expression for `tenantId`, a UUID supplier for `ce_id`, a time supplier for `ce_time`, and a required-header check for a `caller` header.
- [ ] **Step 2:** Implement the helper: a Spring `ChannelInterceptor` that, on `preSend`, fills each absent header from its source (UUID, `OffsetDateTime.now(ZoneOffset.UTC)`, constants, payload field) and throws `IllegalStateException("Missing required header <name>")` for an absent required `caller` header. Generate it per message from the effective headers.
- [ ] **Step 3:** Run `CODEGEN_TOOLKIT=<toolkit> npx vitest run tests/integration/codegen` → PASS.
- [ ] **Step 4: Commit** `feat(codegen): fill header value sources in generated producers`.
