# Header value sources: CloudEvents auto-population and payload-mapped headers

Status: implemented · merged to `main` 2026-11-25 (designed 2026-11-20). Decisions taken while building are in "As built" below; plan: `docs/superpowers/plans/2026-11-20-header-value-sources.md`

**Beta:** Super Schema is in beta (decided by the user). No backward-compatibility work anywhere in this design: no shims, no
migration notices, no preserving old output. Existing data, documents and Git output are fixed forward to the new rules.

## Intent

Developers who use Super Schema's generated code should not fill envelope headers by hand. A header declared on a message trait
(or on a message) says **where its value comes from**: set by the caller, copied from a payload field, a CloudEvents attribute the
generated producer fills, or a named runtime supplier (tracing). Super Schema emits that declaration into the AsyncAPI document in
the form the code generator acts on, so the generated producer populates the header at send time.

Why: hand-filled envelope headers are the most common source of contract drift (missing `ce_id`, wrong `ce_type`, a `tenantId`
header that disagrees with the payload). Declaring the source once, next to the contract, makes the generated code correct by
construction and makes the contract self-describing for consumers.

A second, related defect is fixed on the way: stacked message traits lose `required` headers, because AsyncAPI applies traits with
JSON Merge Patch (RFC 7386) and arrays are replaced, not unioned.

## Goals

1. Every header property of a message trait or message can carry a **value source**: `caller` (default), `cloudevents`,
   `payload`, `supplier`, or `constant`.
2. **A source is a default, never a lock** (decided by the user). The generated producer uses a value the caller supplies; only when
   the caller supplies none does it fill the header from the source. A required header with no automatic source (`caller`) must be
   supplied, and the generated code says so (compile-time where the generator allows it, otherwise a send-time error).
   Most CloudEvents attributes fill themselves: `id`, `time`, `specversion`, `type`, `source`, `datacontenttype`, `dataschema`. Ones
   only the producer knows (`subject`, extensions without a source) are `caller`.
3. **Trait default, message override** (decided): a trait sets the default source for each of its headers; a message that uses the
   trait may override the source of any header, keyed by header name.
4. The assembler emits sources as `x-runtime-expression` (what the ZenWave code generator reads) and, for CloudEvents attributes
   whose value is known per message, as `default` (not `const`, so a caller's value stays valid).
5. The existing built-in **CloudEvents** trait gets CloudEvents sources preset, so a team gets auto-populated envelope headers by
   adding one trait.
6. The validator checks every payload source against the message's pinned payload entity version.
7. The emitted message `headers` is the **effective** schema (all traits plus the message's own headers), with `required` unioned,
   so every tool sees the right mandatory headers whether or not it applies traits.

## Non-goals

- CloudEvents **structured** mode (envelope in the payload). v1 is binary mode (attributes as headers). Structured mode follows
  the `x-cloudevents: {mode}` decision in the standards spec (row 15) separately.
- Teaching the AsyncAPI templates (`@asyncapi/*-template`) or Modelina to populate headers. They ignore the extension; the UI says
  so.
- Computed sources (concatenation, functions, defaults chains). One source per header.
- Payload sources that reach into arrays (`/items/0/id`, wildcards).

## Anti-goals (a failure even if it technically works)

- A payload mapping that silently resolves to nothing at runtime because the field was renamed in a newer payload version. Every
  pointer is validated against the pinned version on save and on publish.
- The value source leaking into the shared headers **entity** (`CloudEventsHeaders@1.0`). Entities stay format-neutral and reusable;
  sources live where the headers are used.
- Super Schema's own authoring model depending on ZenWave's extension name. The document model stores a typed source; the
  emitted key is an output mapping that can change.

## Constraints

- Headers come from a pinned headers entity (JSON Schema, `type: object`): `Trait.headersEntityVersionId` / `DocTrait.headers` /
  `DocMessage.headers`. A trait's pinned headers win over `spec.headers` (`ResolvedTrait.headers`).
- AsyncAPI 3 trait semantics: traits apply in listed order, the message's own fields win over all traits.
- CloudEvents header names are protocol-bound: Kafka `ce_<attr>`, HTTP and WebSockets `ce-<attr>`, AMQP `cloudEvents_<attr>`,
  MQTT 5 `<attr>`. The Git layout already assumes Kafka (`unprefixed` strips `ce_` in `event-inputs.ts`).
- `cloudevents-values.ts` already classifies each CloudEvents attribute for one message: `fixed` (specversion), `derived`
  (type, source, datacontenttype, dataschema), `example` (id, time, producer-supplied).
- Library traits are tenant/domain/product rows (`model Trait`); inline traits live in the event document (`DocTrait`).
- Built-in traits (`src/lib/events/bundled-traits.ts`) are edited in place when they change (decided by the user, replacing the
  file's "new id, never an edit" rule).
- Migrations are authored against PostgreSQL only (`npm run db:migrate`); PGlite applies them in-process.
- The ZenWave jar is not installed locally, so its exact `x-runtime-expression` support (payload pointers into Avro objects, named
  suppliers beyond `$tracingIdSupplier`, `const` handling) is **unverified**. Phase 0 settles it.

## Approaches

### Where a mapping is authored (decided by the user: C)

| | Approach | Trade-off |
|---|---|---|
| A | On the trait only | Set once; every message using the trait must have the field |
| B | On each message only | Precise; repetitive for the common case |
| **C** | **Trait default, message override** | Covers "tenantId is the same field everywhere" and the odd payload |

### How sources reach the generated code (my call: 2)

| | Approach | Trade-off |
|---|---|---|
| 1 | Keep emitting each trait's headers as authored; put per-message values in a partial message `headers` | Smallest output, but depends on every tool merging traits correctly, and keeps the `required` bug |
| **2** | **Emit the effective headers on each message (traits flattened, `required` unioned, sources applied); keep the `traits` `$ref`s** | Correct in every tool, including ones that ignore traits; fixes `required`. Output repeats trait headers per message |
| 3 | Drop `traits` from the output entirely, flatten only | Same correctness as 2, but the document loses the reuse information readers and Git annotations use |

Approach 2 works because AsyncAPI 3 says the message's own fields win: a full `headers` on the message (with the unioned `required`)
survives the trait merge unchanged.

## Design

### 1. Value source model

```ts
// src/lib/events/document/types.ts (shared with event-specs)
// Every kind except `caller` is a DEFAULT: a value the caller passes always wins.
export type HeaderSource =
  | { kind: "caller" }                                   // the caller must supply it when required (default; stored only on a MESSAGE override, to clear a trait's source; never on a trait)
  | { kind: "cloudevents"; attribute: CloudEventsAttribute } // generated or derived (table in §3)
  | { kind: "payload"; pointer: string }                 // RFC 6901 pointer into the payload, e.g. "/tenantId", "/customer/id"
  | { kind: "supplier"; name: string }                   // runtime bean, e.g. "tracingIdSupplier"
  | { kind: "constant"; value: string };                 // author-set value, e.g. a CloudEvents `type` other than the derived one

export type CloudEventsAttribute =
  | "id" | "source" | "specversion" | "type" | "time" | "datacontenttype" | "dataschema" | "subject" | "partitionkey";

/**
 * Header name (as it appears in the headers schema) → source. Absent = caller.
 * A `cloudevents` source's attribute MUST equal the header's (unprefixed) name: `id` takes `attribute: "id"`, never another attribute.
 * The value and the name cannot disagree; the parser reports a mismatch and the assembler's `HEADER_SOURCE_ATTRIBUTE_MISMATCH` refuses it.
 */
export type HeaderSources = Record<string, HeaderSource>;
```

Storage:

| Where | Field | Notes |
|---|---|---|
| Library trait (`model Trait`) and inline trait (`DocTrait`) | `spec["x-header-sources"]` | Reserved key inside the trait spec, like the `x-bundled` marker: stripped when the trait resolves (never emitted as written), so Git storage, frozen traits and the trait API carry it with no migration *(plan-time call, replaces a new column)* |
| Message (`DocMessage`) | `headerSources?: HeaderSources` | Overrides, keyed by header name, regardless of which trait contributed the header |
| Resolved (`ResolvedTrait`, `ResolvedMessage`) | `headerSources?: HeaderSources` | Set by `resolve.ts` / `toResolvedTrait` from the above |

Because sources live in `spec`, every place that already serializes a trait's spec carries them unchanged.

`caller` is stored only on a message override: there it clears a source a trait sets (the header is left to the caller). A trait never
stores `caller` (absent already means it). A `cloudevents` source's attribute must equal the header's unprefixed name (§2).

### 2. Resolution (per message)

1. Effective headers schema = merge, in order: each MESSAGE trait's headers (trait order), then the message's own headers.
   - `properties`: merged by name; a later definition replaces an earlier one. Two different definitions of one property →
     warning `HEADER_REDEFINED` (trait names in the message).
   - `required`: **union** of all contributors.
   - other keywords (`additionalProperties`, `description`): last contributor wins.
2. Effective source per header = message override › the last trait (in order) that sets one › `caller`. A `cloudevents` source whose
   attribute differs from the header's unprefixed name is an error `HEADER_SOURCE_ATTRIBUTE_MISMATCH` and is not applied (the
   attribute must equal the header name).
3. CloudEvents header names are rewritten to the protocol's binary-mode names (Kafka and Pulsar `ce_`, HTTP/WS `ce-`, AMQP
   `cloudEvents_`, MQTT none; `datacontenttype` goes in `content-type` on Kafka and Pulsar and `Content-Type` on HTTP/WS, per the
   bindings) for every CloudEvents header: one with a `cloudevents` source, one a trait gives a `cloudevents` source (a message's
   `caller` override keeps the name), and every attribute-named header of a contributor that has any `cloudevents` source (the
   built-in's `subject`). Pulsar has no CloudEvents binding and follows Kafka's. Traits author CloudEvents names unprefixed (`id`, `type`). A trait
   header written with a protocol prefix (`ce_id`) is an error `CLOUDEVENTS_PREFIXED_NAME`; the built-in is fixed to match and
   custom traits are corrected by hand (beta: no automatic rewrite).

### 3. Emission (assembler)

For each message variant, `headers` is the effective schema; each property with a non-caller source gets:

| Source | Value at send time, when the caller passes none | Emitted on the header property |
|---|---|---|
| `cloudevents` id | new UUID | `x-runtime-expression: $cloudEventsIdSupplier` |
| `cloudevents` time | now, RFC 3339 UTC | `x-runtime-expression: $cloudEventsTimeSupplier` |
| `cloudevents` specversion | `1.0` | `const: "1.0"` (the only valid value; a caller's other value is rejected) |
| `cloudevents` type / source / datacontenttype / dataschema | derived per message by `cloudEventsValues` (what the builder already shows) | `default: <value>` |
| `cloudevents` partitionkey | the message key, when the message pins one (standards spec row 14) | `x-runtime-expression: $message.key` *(Phase 0: ZenWave does not support it, so this is never emitted and the header stays `caller`; see As built, decision 5)* |
| `cloudevents` subject | none: only the producer knows it | treated as `caller` |
| `payload` `/a/b` | the payload field | `x-runtime-expression: $message.payload#/a/b` |
| `supplier` `foo` | the bean's value | `x-runtime-expression: $foo` |
| `constant` `v` | `v` | `default: v` |
| `caller` | none: required → the producer must pass it | nothing; stays in `required` |

Caller wins: `default` and `x-runtime-expression` only fill an absent header. The generated code must therefore (a) accept every header
as an optional argument, (b) fill absent ones from the source, and (c) fail a send that is missing a required `caller` header. Phase 0
records which of these ZenWave does natively.

Where the `default` values come from *(my call)*: move the pure part of `cloudevents-values.ts` to `src/lib/event-specs/cloudevents.ts`
and give `ResolvedEventSpec` what it needs (tenant and domain slugs next to `productSlug`, the schema base path, and each payload pin's
href and version label). The builder keeps calling the same function, so the UI and the published document show the same values. A
slug change is not a version-bump trigger: a published version freezes its document.

`components.messageTraits.*.headers` are as authored, with their CloudEvents headers under the same protocol names as the messages,
plus the values every message shares: `payload` and `supplier` expressions and the CloudEvents `id` and `time` suppliers (no
per-message `default`). Messages keep `traits: [$ref…]`. Because trait and message use the same names, applying the trait (JSON Merge
Patch) adds no header to the message.

One naming per document (revised 2026-12-04, replacing per-prefix message variants): CloudEvents names follow the protocol of the
channels that carry a message with a `cloudevents` source. Channels whose protocols name them differently (Kafka `ce_id` and HTTP
`ce-id`) are an error `CLOUDEVENTS_PROTOCOL_CONFLICT` that blocks publishing; Kafka and Pulsar share one naming. The importer and Git
validation read the names back with `liftHeaderSources`: in a CloudEvents envelope (a `specversion`, or a header whose expression is a
CloudEvents supplier) every attribute-named header with the envelope's prefix, and `content-type` / `Content-Type`, is the attribute.

Importer (`map-document.ts`, new-format only): read `x-runtime-expression` back into `HeaderSources` (`$message.payload#/…` → payload,
`$cloudEvents{Id,Time}Supplier` → cloudevents, other `$name` → supplier); read a `default` on a CloudEvents header as derived when it equals the derived value, else as `constant`.

### 4. Validation

| Code | Level | When |
|---|---|---|
| `HEADER_SOURCE_UNKNOWN_HEADER` | error | A source names a header the effective schema doesn't have |
| `HEADER_SOURCE_POINTER_MISSING` | error | A payload pointer doesn't resolve in the pinned payload version (JSON Schema properties / Avro record fields; through `$ref` and nested records) |
| `HEADER_SOURCE_POINTER_ARRAY` | error | The pointer crosses an array |
| `HEADER_SOURCE_TYPE_MISMATCH` | warning | Payload field type isn't assignable to the header's type (e.g. integer → string is fine to stringify: warning only when the header is non-string and differs) |
| `HEADER_SOURCE_OPTIONAL_FIELD` | warning | A required header maps to an optional payload field |
| `HEADER_REDEFINED` | warning | Two contributors define one header differently |
| `CLOUDEVENTS_PREFIXED_NAME` | error | See resolution step 3 |
| `CLOUDEVENTS_PROTOCOL_CONFLICT` | error | A message with CloudEvents headers goes out on protocols that name them differently (§3) |
| `HEADER_SOURCE_UNSUPPORTED_GENERATOR` | info | Shown in the codegen picker for non-ZenWave generators when the event has any source |

A trait-default pointer is validated against **every** message that uses the trait without overriding it; the message pointer path
in the diagnostic says which message.

### 4a. Version bumps

A published version is never edited, so any change publishes a new version; the question is which level. The rule follows what a
consumer sees on the wire, the way payload changes already do. Today `bump.ts` compares header **pins** only (and calls any inline
trait edit minor), never header contents.

| Change | Wire changes? | Level |
|---|---|---|
| A value source added, changed or removed (incl. caller ↔ automatic) | No: same header names, types, required set | **Patch** |
| A `constant` or derived value changes for `datacontenttype`, `dataschema`, `source` | Value only | as today (follows the payload pin / representation / `cloudEventsSource` rule: minor) |
| The value of CloudEvents `type` changes | Yes: consumers route and filter on it | **Major** *(my proposal)* |
| Header schema change (header added/removed, type, format, enum, required) | Yes | Effective headers diffed with the event's **compatibility mode** (`src/lib/compatibility`, JSON Schema checker): compatible → **minor**, incompatible → **major** |

Why patch for sources, not "no version": the generated code is built from a version. If sources lived outside it, regenerating from
v1.2 would change producer behavior with no version change, so builds wouldn't be reproducible. A patch keeps consumers untouched and
regeneration exact. A caller ↔ automatic switch is listed in the change summary because it changes what producers must pass.

These rules govern publishing new versions going forward. Rolling out this feature itself needs no special handling (beta).

### 5. Built-in traits

Built-ins already exist (`src/lib/events/bundled-traits.ts`): `CloudEvents` (`cloudevents@1.0`) and W3C Trace Context
(`w3c-trace-context@1`), with inline `spec.headers` and unprefixed attribute names. **They change in place; no new definitions**
(decided by the user):

- `CloudEvents` gains `headerSources`: every attribute → `{ kind: "cloudevents", attribute: <same> }` (so `subject` is `caller`).
- W3C Trace Context gains `traceparent` → `{ kind: "supplier", name: "tracingIdSupplier" }`.
- The definitions carry sources in `spec["x-header-sources"]`. `ensureBundledTraits` rewrites a tenant's bundled row's `spec`
  whenever it differs from the definition. Ids and names stay. The file's "never edit, new id instead" comment and the matching
  service behavior are removed.
- Events using the built-in emit prefixed CloudEvents names (`ce_id` on Kafka) from their next publish. No call-out or special bump.
- Teams copy a built-in to customize; a copy is an ordinary library trait.

### 5a. Git inputs

Git inputs (`2026-11-18-event-version-inputs-design.md`) change where needed:

- `<event>.metadata.yaml` lists CloudEvents **extensions** only. A trait header with a `payload` or `supplier` source is a plain
  transport header, not an extension: `headerExtensions` (`event-inputs.ts`) skips it, so the extension name rule (2–20 lowercase
  letters and digits) no longer applies to it. `tenantId` publishes as is.
- Plain transport headers stay visible to Event Schema Central through the generated AsyncAPI (message `headers`). If ESC needs them
  listed in an input file, change ESC to read them from there (we own ESC; Super Schema keys are primary).
- The generated `<event>.event.yaml` carries the effective headers and `x-runtime-expression`s like any published document.

### 6. UI

- **Trait editor** (`TraitEditor.tsx`, `PropertiesCard.tsx`): each header row gets a "Value" select — *Set by caller* · *From
  payload* (field picker over a chosen sample entity, stores the pointer) · *CloudEvents* (attribute select) · *Runtime supplier*
  (bean name) · *Fixed value*. Every option but *Set by caller* is labelled "default; the caller can override".
- **Message** (`MessagesSection.tsx`): a "Headers" card lists the effective headers with their source and origin trait; each row can
  override. The payload field picker uses the message's pinned payload, so pointers are valid by construction.
- **Event page** (`AsyncApiVisual.tsx`): show the source next to each header.
- **Codegen picker** (`CodegenPicker.tsx`): note that only the Code generator (ZenWave) fills headers from sources.

Sketch, message Headers card:

```
Headers                                            from traits: CloudEvents, Tenancy
 ce_id          string  required  CloudEvents · id           (CloudEvents)
 ce_type        string  required  CloudEvents · type = acme.payments.checkout.order-created
 tenantId       string  required  Payload /tenantId          (Tenancy)       [override ▾]
 traceparent    string            Supplier tracingIdSupplier (Tenancy)
```

### 7. Phases

0. **Spike (throwaway):** against the ZenWave version pinned in `tools/codegen/zenwave/pom.xml`, generate from a hand-written
   AsyncAPI using `$message.payload#/…` (JSON and Avro payloads), `$tracingIdSupplier`, a custom `$cloudEventsIdSupplier`,
   `$message.key`, a `default` header and a required header with no source. Record, for each: does the generated producer fill it,
   does a caller value win, does a missing required header fail? Whatever ZenWave doesn't do natively, a small producer helper
   shipped in the codegen package does (a Spring `MessageChannel` interceptor: fill absent headers from the sources, reject a send
   missing a required caller header). **In scope**: the behavior in Goal 2 must work end to end in generated code.
1. Model, migration, resolve, effective-headers emission with unioned `required` (fixes the trait bug on its own), protocol prefixes.
2. Validation and version bump rules.
3. Built-in traits updated in place, `ensureBundledTraits` rewrite, Git inputs (§5a).
4. UI.
5. Integration test in `tests/integration/codegen`: generated producer sends a message with every source populated.

## Left to the builder

- Exact Avro/JSON Schema walking for pointer validation (reuse existing schema walkers where they exist).
- Supplier bean names beyond `cloudEventsIdSupplier` / `cloudEventsTimeSupplier`, subject to Phase 0.
- Whether the effective-headers merge lives in `message-schemas.ts` (next to `headersSchema`) or a new module.
- Diagnostic wording.

## As built: decisions taken during implementation

Each entry gives the ruling and what it costs if it turns out wrong. Where this contradicts a section above, this section wins.

1. **Source types live in `src/lib/events/header-sources.ts`**, not `document/types.ts` as sketched. Cost: none beyond import paths.
2. **Import of a `default` on a CloudEvents header** (type, source, datacontenttype, dataschema): becomes a `cloudevents` source when it equals the derivable value or none is derivable, otherwise a `constant`. Cost: a hand-written default that happens to equal the derived one is read back as automatic.
3. **The UI is gated by unit tests and `tsc`, not by a browser run** (Playwright was unavailable). Cost: a layout or interaction defect can have gone unseen.
4. **No database migration**: sources live in the spec JSON (`x-header-sources`) and in `DocMessage.headerSources`. Cost: none now; querying by source later needs a scan.
5. **`partitionkey` is never auto-filled and `$message.key` is never emitted**: the Phase 0 spike showed ZenWave does not support it (`KEY_EXPRESSION: no`). Cost: callers set the partition key themselves.
6. **A producer helper is required**: ZenWave's supplier expressions overwrite a caller's value, and `default`, `const` and `required` are not enforced. Cost: a generated interceptor per message to maintain (see `docs/code-generation.md`).
7. **The importer de-flattens effective headers** (drops a trait-contributed property only when its definition equals the trait's; drops a `required` entry only when the trait requires it too), and the temporary round-trip test skip is removed. Cost: see Follow-ups for what is still lost.
8. **The pointer walk guards `$ref` cycles** with a visited set, so a crafted schema cannot hang a save. Cost: a cyclic reference stops being followed and is treated as found.
9. **Open schemas are found, untyped.** `oneOf`/`anyOf`/`additionalProperties`/`patternProperties`/`if`-`then`, a non-local or unresolvable `$ref`, or no declared properties: the pointer is accepted. `missing` is reported only for closed objects. Cost: a rename inside an open schema passes silently.
10. **caller to CloudEvents `type` default is a patch**; only a change of the `type` value is major. Cost: a producer that relied on passing `type` itself is not warned by the version number.
11. **`$cloudEventsIdSupplier` and `$cloudEventsTimeSupplier` are reserved supplier names** (always CloudEvents id and time). Cost: an application cannot use these names for its own suppliers.
12. **Message overrides keep `caller`.** The plan dropped it everywhere; Goal 3 ("override the source of any header") needs `{kind:"caller"}` on a message to clear a trait's source. Traits still drop it.
13. **The importer infers a message `caller` override only where the emitter always writes something** (payload, supplier, constant, CloudEvents id, time, specversion). Cost: a deliberate `caller` override on CloudEvents type, source, datacontenttype or dataschema is lost on import.
14. **Orphan overrides** (a header no longer on the message's traits or headers) are pruned only when the user changes the message's traits or headers pin; never on load, and never while a trait or pinned headers entity is unresolved. Otherwise they show as a warning row with Remove. Cost: stale overrides can linger until the user touches the message.
15. **Codegen resolves headers one way**: the rules and the expression stripper both follow `$ref` and traits identically, so what is validated is what is stripped.
16. **Unknown payload class on a binding shared by several messages: no interceptor and a generation note.** Cost: those messages get no auto-fill and no required-header check.
17. **A CloudEvents source's attribute must equal the header's unprefixed name** (parse problem, `HEADER_SOURCE_ATTRIBUTE_MISMATCH`, and the UI offers CloudEvents only for such a name). Cost: a differently named header cannot be mapped to an attribute.
19. **One CloudEvents naming per document** (2026-12-04, user decision). Per-prefix message variants (`OrderCreated_json_ce`) and unprefixed trait components were dropped: the trait components' `id`, `type`, … survived the AsyncAPI trait merge next to the message's `ce_id`, `ce_type`, …, so every tool that applies traits saw both. Cost: an event with CloudEvents headers cannot go out on Kafka and HTTP at once; publish it as two events.
18. **Pinned-headers traits count as unresolved** for pruning and orphan detection until loaded. Cost: no source rows in the message card for headers that come from a pinned headers entity.

Also as built: CloudEvents derived values (`type`, `source`, `datacontenttype`, `dataschema`) come from one function, `cloudEventsDefaults` in `src/lib/event-specs/cloudevents.ts`, used by the builder and the published document alike; `dataschema` uses the label of the pinned payload version in both. The instant (draft) Code panel skips pointer checks. Verified: the generated interceptor sources compile (Spring Cloud Stream 4.1.3, Java 17). Not verified: a real `StreamBridge` send or test binder, reactive style, nested Avro pointers.

## Follow-ups

- §4a row 4 is only partly built: header-schema changes (header added or removed, type, required) on inline traits and messages are not diffed against the event's compatibility mode. They bump minor ("Trait changed") instead of minor or major by compatibility. Pinned headers entities are still checked by `payload-compatibility.ts`.
- After export then import, trait-level CloudEvents and constant sources come back as per-message overrides (same behaviour, different structure). Fix: the importer lifts an identical override back to the trait when every message using it carries it.
- On de-flatten, an unlifted string default (header with an expression, specversion const, prefix collision) can be lost when only the default differs.
- Protobuf payload pointers are not validated.
- The draft Code panel passes no CloudEvents context, so it lacks the derived `default` values the published document has.
- The generated interceptor has never run against a real `StreamBridge` or binder; reactive style and nested Avro pointers are unverified.
- The same payload class twice on one binding: the interceptors cannot be told apart (a generation note says so).
- `scripts/install-codegen-toolkit.sh`: the Node part (`npm ci`) failed with an out-of-sync lockfile during this work; `--skip-node` worked. `tools/codegen/zenwave/pom.xml` lacked runtime dependencies for a Maven-only classpath in the spike (`kotlinx-coroutines-core-jvm`, `snakeyaml-engine-kmp-jvm`, `urlencoder-lib-jvm`, `okio-jvm`, `json-smart`).
