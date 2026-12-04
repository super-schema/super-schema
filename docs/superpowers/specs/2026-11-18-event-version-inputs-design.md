# Event version inputs: payload, envelope and examples beside the generated AsyncAPI

> **Amended 2026-11-27** ([repository-layout.md](../../repository-layout.md)): an event version no longer writes
> `.superschema/asyncapi.manifest.json` or `.superschema/<event>.event-source.yaml`. Its logical schema is
> `.superschema/<event>[.<message>].tsp` (the payload entity version's TypeSpec), each message in
> `generated/asyncapi/<event>.event.yaml` carries `x-superschema-key`, and checks read messages from that document. Tenant, domain,
> product and `<schema>.yaml` files are created only when they carry configuration; `asyncapi.source: authored` is not written.

Status: implemented in Super Schema 2026-11-19 (steps 1–7, 10; ESC adapter and ESC toolkit changes pending) · revised after review
Amends: [2026-11-18-repository-layout-alignment-design.md](2026-11-18-repository-layout-alignment-design.md). This
spec replaces that spec's **Events** section, its event rows of *Version directory contents*, its reference rule 2 and
its implementation note "Event PRs do not add the payload entities' contracts".
Companion: `event-schema-central/docs/proposal-superschema-layout-alignment.md` (rewritten in step)
Trigger: event PR acme/event-schema-central#12 carried only `generated/asyncapi/<event>.event.yaml`. Reviewers could not
see the payload or envelope that produced it, and its `x-superschema-payload` pointed at a contract that is in neither
the PR nor the repository.

## Goal

An event's version directory holds the **inputs** a reviewer reads: the payload schema of every message, the CloudEvents
envelope metadata and examples. All of them sit outside `generated/`. `generated/asyncapi/<event>.event.yaml` is the single,
consolidated AsyncAPI document built from the same published event.

- **One event = one topic.** One AsyncAPI event flows on one topic, and the event's directory is that topic's positional
  identity.
- **Several messages are allowed.** One topic may carry several messages (payloads) when the event specification
  declares them. This deliberately relaxes Event Schema Central's (ESC) rule of one payload per topic.
- **ESC acts as a schema registry and catalog.** ESC validates, versions and indexes contracts. Provisioning (topics,
  clusters, schema-registry subjects) comes later from an infrastructure workflow that reads these files. Super Schema
  writes no `infra` or `routing` settings.

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Event version directories contain payload, metadata and example input files. A single-message event uses ESC's file names (`<event>.schema.*`, `<event>.metadata.yaml`, `<event>.example.yaml`). | Reviewers see the contract, not only its rendering. ESC already recognizes the single-message files. ESC still needs proposal changes 1, 2, 4, 5 and 6 before a Super Schema event validates. |
| D2 | One event maps to one topic. An event delivered to Git has **at most one channel**; that channel may list **several protocols** (amended 2026-12-03). Its protocol boxes are published as one AsyncAPI channel each (`kafka`, `pulsar`, `kafka-2`, sharing `ResolvedChannel.group`) and count as one topic. Zero channels is allowed, because the topic is positional. The preview refuses a second channel (a second document channel or an external channel ref). In the repository, every channel of the generated document carries exactly the event's messages. The tenant `eventAuthoring.singleChannel` guard is dead code (its save schema rejects the key) and is removed. | "A single AsyncAPI event flows under a topic." The topic name is positional; authors may state the platforms it flows on as protocol boxes (spec 2026-12-03-channel-protocols-design.md), the same per-platform channel shape ESC renders from `infra.platformNames`. |
| D3 | A topic may carry **N messages**. With N = 1 the files use ESC's names. With N > 1 each message has its own `<event>.<message>.*` files, and `<event>.metadata.yaml` maps each message to its files. Message identity is the message key in every version, never the file name. | This follows the event specification without inventing a container format. A single-message event keeps ESC's names. |
| D4 | All messages of one event share **one payload format**: Avro or JSON Schema 2020-12. Protobuf events and JSON Schema draft-07 are refused for Git delivery. The generated document is pruned to that format's variant. | One topic has one serializer and registry format. ESC accepts only Avro and `application/schema+json;version=2020-12` (`payload_formats.py:21, 472`). Protobuf cannot be inlined, and the event branch keeps no import support files. |
| D5 | **Super Schema renders** `generated/asyncapi/<event>.event.yaml` from the published event. `<event>.yaml` declares `asyncapi.source: authored`, so ESC verifies the document against the inputs instead of re-rendering it. | ESC's template renders one `event` message per topic. It cannot express Super Schema's servers, bindings, traits, keys or N messages. |
| D6 | The generated document **embeds** each payload, so it is self-contained. Each message names its input files with `x-superschema-input` and its source entity with `x-superschema-entity`. | Codegen and consumers need one file. Embedded ≡ input is verifiable. Provenance stays visible to reviewers. |
| D7 | Payload entities are **inlined into the event's input files**. Event PRs do not write the entities' own contracts. `x-superschema-payload` (a repository path) is removed. The inlined root keeps the entity's name, and ESC accepts it in authored mode (proposal change 2). | This removes the dangling path seen in PR #12, and the event directory is complete on its own. Renaming the root would rename generated classes. Entities deployed on their own still go to their own path. |
| D8 | The **repository policy owns** the CloudEvents identity attributes `specversion`, `source`, `type`, `dataschema` and policy-valued extensions. Super Schema writes none of them to metadata. In examples it writes them only when the example's headers carry them. ESC fills omitted values in authored mode (proposal change 4). | ESC derives these from the path (`event-policy.yaml:16-18`) and never reads a metadata `source` (`model.py:146`). Writing them would duplicate ESC's derivation, or silently diverge from it. |

## Repository layout

```text
schemas/                                        # workflow gitRoot = repository catalog root
  <tenant>/
    <tenant>.tenant.yaml                        # tenant settings (Super Schema keys; ESC reads them)
    <domain>/
      <domain>.domain.yaml                      # domain settings: displayName, ownership (+ Super Schema keys)
      <product>/
        <product>.product.yaml                  # product: ownership, criticalityTier, payload format, schemaPolicy
        <event>/                                # = the topic (one event, one topic)
          <event>.yaml                          # kind: Event; asyncapi.source: authored; codegen; ESC infra/routing kept
          <version>[_snapshot]/                 # unified contract version: payloads + envelope evolve together
            # ── inputs: what reviewers read ───────────────────────────────────────
            <event>.schema.avsc|json            # N = 1: the message payload
            <event>.<message>.schema.avsc|json  # N > 1: one payload per message
            <event>[.<message>].headers.schema.json  # application headers, when a message pins them
            <event>[.<message>].key.schema.avsc|json # Kafka message key, when a message pins one
            <event>.metadata.yaml               # envelope: CloudEvents extensions (+ message map when N > 1)
            <event>[.<message>].example.yaml    # one logical CloudEvent per message (attributes + data)
            # ── output: derived, never hand-edited ────────────────────────────────
            generated/
              <event>.event.yaml                # consolidated AsyncAPI, payloads embedded
              <language>/…                      # optional generated code (java, typescript, …)
            # ── Super Schema bookkeeping: never read by runtime, codegen or ESC ───
            .superschema/
              <event>.event-source.yaml         # Super Schema event source document (round-trip)
              asyncapi.manifest.json            # hashes of every file, message → files → entity provenance
              codegen.manifest.json             # generators, versions, options (when codegen is selected)
        <entity>/                               # entities deployed on their own (unchanged)
          <entity>.yaml                         # kind: Entity
          <version>/<entity>.schema.avsc|json|… + .superschema/…
```

`<event>` is the kebab-case event name, as today. `<message>` is the kebab-case message key (`AccountOpened` →
`account-opened`). The preview refuses two messages that produce the same segment.

### What each file is for

| File | Kind | Written from | Purpose and consumer |
|---|---|---|---|
| `<tenant>.tenant.yaml`, `<domain>.domain.yaml`, `<product>.product.yaml` | level config | tenant, domain and product settings | Ownership, tier and inherited policy. Merged: Super Schema replaces only the keys it manages. Super Schema keys are primary; ESC reads them (see *Level files: Super Schema keys are primary*). |
| `<event>/<event>.yaml` | topic config | event | `kind: Event`, `asyncapi.source: authored` and `codegen.packages`. ESC's `infra` and `routing` keys are kept. The future infrastructure workflow writes them. |
| `<event>.schema.<ext>` / `<event>.<message>.schema.<ext>` | **input** | pinned payload entity version, from the published `resolvedSpec`, in the event's format, closure inlined | The data contract of each message. Evolution checks compare it version to version by message key. It is the future registry subject content. |
| `<event>[.<message>].headers.schema.json` | **input**, optional | the message's `headers` entity pin | Application headers that are not CloudEvents attributes. They are a JSON Schema object (AsyncAPI requires it) and must not use the `ce_` prefix. ESC stores them and does not validate them. |
| `<event>[.<message>].key.schema.<ext>` | **input**, optional | the message's `keyPin` (Kafka key) | The key schema. Registering a `-key` subject is left to the infrastructure workflow. |
| `<event>.metadata.yaml` | **input** | non-core header properties of the event's message traits; message map | The envelope: the CloudEvents extensions every message carries. For N > 1 it also records which files belong to which message. |
| `<event>[.<message>].example.yaml` | **input**, when examples exist | first example of each message | A logical CloudEvent: attributes at top level, payload under `data`. It is validated against the payload and the envelope, and drives SDK tests. |
| `generated/asyncapi/<event>.event.yaml` | **output** | published AsyncAPI, pruned to the event's format, annotated | The one document that consumers, codegen and catalogs read. It is self-contained and must agree with the inputs. |
| `generated/<language>/…` | output, optional | code generators | Producer and consumer code. ESC ignores it. |
| `.superschema/<event>.event-source.yaml` | logical | event source document | Lets Super Schema load the contract back. Nothing else reads it. |
| `.superschema/asyncapi.manifest.json` | logical | delivery | Content hashes, artifact version, and for each message its key, segment, files and source entity (`id`, `name`, `version`). |
| `.superschema/codegen.manifest.json` | logical | codegen | Generator ids, versions, options and output directory. |

Not produced for events: `asyncapi.json`, separate contracts for payload entities, `x-superschema-payload`.

### File contents

**`<event>.metadata.yaml`.** ESC's file, with one optional `messages` key added for N > 1:

```yaml
version: 1.0.0
cloudEvents:
  extensions:                              # non-core header properties of the event's message traits
    pyplcasetype:
      description: Case type for routing without decoding the payload.
      type: string
      required: true
      enum: [AML, FRAUD]
messages:                                  # only when N > 1
  account-opened:
    message: AccountOpened                 # components.messages key in generated/asyncapi/<event>.event.yaml
    payload: account-lifecycle.account-opened.schema.avsc
    example: account-lifecycle.account-opened.example.yaml
  account-closed:
    message: AccountClosed
    payload: account-lifecycle.account-closed.schema.avsc
    headers: account-lifecycle.account-closed.headers.schema.json
```

**Trait header mapping.** The source is the published `resolvedSpec`. For each trait the message references, use the
trait's pinned headers artifact (`ResolvedTrait.headers`) when present, otherwise its inline `spec.headers`.

- **Core attributes are skipped**, with or without the `ce_` prefix: `specversion`, `id`, `source`, `type`, `time`,
  `subject`, `dataschema`, `datacontenttype`, `partitionkey`. This list matches ESC's `CORE_ATTRIBUTE_NAMES`
  (`contracts.py:25`).
- **Each remaining property becomes `extensions.<name>`**, without the `ce_` prefix. The mapped keys are
  `description`, `type`, `required`, `enum`, `pattern`, `format`, `minLength`, `maxLength` and `example` (the first of
  `examples`). `type` is `string`, or `binary` for `contentEncoding: base64`.
- **The preview refuses**, naming the trait and property, any property that ESC would reject:
  - a JSON type other than string;
  - a format outside `date-time`, `uri`, `uuid` and `byte`;
  - a name that does not match `[a-z][a-z0-9]+` or is longer than 20 characters;
  - a missing description.
- **The repository decides prefix rules**, such as ESC's `pypl` prefix for undocumented extensions. ESC validation
  reports a violation. Super Schema does not hard-code a vendor prefix.

**`<event>.example.yaml`.** ESC's shape. A Super Schema example `{ headers, payload }` becomes:

```yaml
id: example-1                                # from headers, else <message-segment>-example-1
time: '2026-01-01T00:00:00Z'                 # from headers, else this fixed placeholder
datacontenttype: application/json            # from the payload format
pyplcorrelationid: corr-1                    # extension values from headers, ce_ prefix stripped
data:                                        # the example payload
  accountNumber: '1234567890'
  newDecision: APPROVED
# specversion, source, type, dataschema and policy-valued extensions are written only when the example's
# headers carry them; otherwise ESC fills the policy-derived values in authored mode (D8, proposal change 4).
```

Only the first example of a message is written. All examples stay in `generated/asyncapi/<event>.event.yaml` and in the source
document. When a message has no examples, no file is written and the preview warns.

**`generated/asyncapi/<event>.event.yaml`.** The published AsyncAPI (AsyncAPI 3.0.0, which ESC accepts in authored mode).
Format variants other than the event's format are pruned, and two annotations are added per message:

```yaml
components:
  messages:
    AccountActivationDecisionEvent:
      payload: { schemaFormat: application/schema+json;version=2020-12, schema: { … embedded … } }
      x-superschema-input:                 # relative to the version directory
        payload: account-activation-decision-event.schema.json
        example: account-activation-decision-event.example.yaml
      x-superschema-entity: { name: AccountActivationDecisionData, version: 1.0.0_snapshot }
```

### Consistency rules

These are checked at preview, by the Super Schema validator, and by ESC in authored mode.

1. **Embedded ≡ input.** The input file is the raw artifact from `resolvedSpec`. The embedded copy is the same artifact
   with local `$ref`s rebased to its AsyncAPI pointer (`rebaseLocalRefs`, `message-schemas.ts:47`). Both copies are
   read from the same `resolvedSpec` and stripped of internal keys the same way (`deepStripInternal`). The comparison
   reverses the rebase and compares canonical JSON. Avro has no local `$ref`, so its comparison is direct. The same
   rule applies to headers and key.
2. **One message, one input.** Every message in `components.messages` has exactly one `x-superschema-input.payload`,
   and every input file is named by exactly one message.
3. **Extensions match the traits.** `cloudEvents.extensions` equals the mapped non-core header properties of the
   message traits.
4. **Channel.** There is at most one channel with one protocol. When there is one, its messages are exactly the
   event's messages. When there is none, every event message appears under `components.messages`.
5. **One format.** All payload files share one format, either Avro or JSON Schema 2020-12. When validating with an ESC
   toolkit, it must match the product's `payload.schemaFormat`.
6. **Examples validate.** Each example validates against its payload (`data`) and its envelope (attributes, after ESC
   fills policy values).
7. **Headers.** Application header names do not start with `ce_`.

### Evolution across versions (N changes)

Files are matched by message key, read from the metadata `messages` map. When there is no map, the single message's
key comes from `x-superschema-input` in the generated document. File names are never used to match.

| From → to | Files | Classification |
|---|---|---|
| 1.0.0: `AccountOpened` only → 1.1.0: + `AccountClosed` | `<e>.schema.avsc` → `<e>.account-opened.schema.avsc` + `<e>.account-closed.schema.avsc` + `messages` map | Added message: minor. `AccountOpened` is compared with its 1.0.0 payload despite the rename. |
| 1.1.0: two messages → 2.0.0: `AccountOpened` only | back to `<e>.schema.avsc` | Removed message: major (breaking) |
| Same N, payload change | same names | The payload's own compatibility rule |

## Sample: the reviewed event (single message), corrected

`acme/event-schema-central`, tenant `acme`, `gitRoot: schemas`:

```text
schemas/acme/
  acme.tenant.yaml                                   # name, description (Super Schema keys; ESC reads name as its displayName)
  identity/
    identity.domain.yaml
    accounts/
      accounts.product.yaml                            # name, owners, tier (ESC derives the payload format from the event)
      account-activation-decision-event/
        account-activation-decision-event.yaml         # kind: Event, asyncapi.source: authored
        1.0.0_snapshot/
          account-activation-decision-event.schema.json      # AccountActivationDecisionData 1.0.0_snapshot, inlined
          account-activation-decision-event.metadata.yaml    # cloudEvents: {} (the event has no custom traits)
          account-activation-decision-event.example.yaml     # only once the message has an example
          generated/
            account-activation-decision-event.event.yaml
            java/src/main/java/com/acme/identity/accounts/…/AccountActivationDecisionData.java
          .superschema/
            account-activation-decision-event.event-source.yaml
            asyncapi.manifest.json
            codegen.manifest.json
```

**Differences from PR #12**
- The payload, metadata and example files are new inputs.
- `default/` is gone: the tenant is `acme` with `gitRoot: schemas` (see *Tenant identity*). The Java package becomes
  `com.acme…`.
- `x-superschema-payload` is replaced by `x-superschema-input` and `x-superschema-entity`.

**Problems the preview would flag in PR #12's event**
- The payload is JSON Schema draft-07. ESC needs 2020-12, so the channel/message dialect must be 2020-12 (D4).
- `contentType: application/avro` is set on a JSON Schema payload (warning).
- The event has no example (warning; ESC authored mode accepts that).
- `cloudEventsSource: /AccActivationServ/decision` differs from ESC's derived `urn:acme:accounts` (open question 1).
- Its fields are snake_case (`account_number`, `new_decision`). ESC requires lowerCamelCase (EVT403). This is a schema
  design problem in the entity. The layout cannot fix it.

## Sample: a multi-message event

```text
schemas/acme/identity/accounts/account-lifecycle/
  account-lifecycle.yaml                               # kind: Event, asyncapi.source: authored
  1.1.0/
    account-lifecycle.account-opened.schema.avsc       # AccountOpened payload entity, inlined
    account-lifecycle.account-opened.example.yaml
    account-lifecycle.account-closed.schema.avsc
    account-lifecycle.account-closed.headers.schema.json
    account-lifecycle.account-closed.example.yaml
    account-lifecycle.metadata.yaml                    # extensions + messages map
    generated/
      account-lifecycle.event.yaml
    .superschema/
      account-lifecycle.event-source.yaml
      asyncapi.manifest.json
```

The `generated/asyncapi/account-lifecycle.event.yaml` excerpt:

```yaml
asyncapi: 3.0.0
channels:
  accountLifecycle:                                    # the single channel (optional)
    address: account-lifecycle
    messages:
      AccountOpened: { $ref: '#/components/messages/AccountOpened' }
      AccountClosed: { $ref: '#/components/messages/AccountClosed' }
components:
  messages:
    AccountOpened:
      traits: [{ $ref: '#/components/messageTraits/CloudEvents' }]
      payload: { schemaFormat: application/vnd.apache.avro+json;version=1.9.0, schema: { … } }
      x-superschema-input: { payload: account-lifecycle.account-opened.schema.avsc, example: account-lifecycle.account-opened.example.yaml }
      x-superschema-entity: { name: AccountOpenedData, version: 1.1.0 }
    AccountClosed:
      headers: { type: object, properties: { … } }
      payload: { schemaFormat: application/vnd.apache.avro+json;version=1.9.0, schema: { … } }
      x-superschema-input: { payload: account-lifecycle.account-closed.schema.avsc, headers: account-lifecycle.account-closed.headers.schema.json, example: account-lifecycle.account-closed.example.yaml }
      x-superschema-entity: { name: AccountClosedData, version: 1.0.0 }
```

## Level files: Super Schema keys are primary (revised 2026-11-19)

Super Schema's spec is the source of truth for every key it writes. Super Schema does **not** write ESC's names
next to its own. ESC reads Super Schema's keys and changes its toolkit where it needs to (proposal change 5). When ESC
needs a concept Super Schema does not model, Super Schema adds it as a key of its own and ESC reads that key.

| ESC concept | Super Schema key ESC reads | Status |
|---|---|---|
| `displayName` (all levels) | `name` | ESC maps |
| `ownership.team` (domain, product) | product `owners.team`; a domain has no owner in Super Schema | ESC maps; domain ownership becomes optional in ESC or ESC derives it from its products |
| `criticalityTier` (product, integer 1–4) | product `tier` (`TIER_1` … `TIER_4`) | ESC maps the tier name |
| `payload.schemaFormat` (product) | the payload input files of each event version (D4) | ESC derives it per event, not per product |
| `schemaPolicy` (product) | none yet | New concept: candidate Super Schema key; until then ESC applies its default |

The workflow never refuses a preview over an ESC-only key.

## Tenant identity (prerequisite for ESC repositories)

PR #12 wrote `schemas/acme/default/…` because the workflow `gitRoot` was `schemas/acme` and the tenant is the
built-in default tenant (`id: tenant_default`, `slug: default`, `isSystem: true`, `src/lib/org-defaults.ts:20-41`).
ESC's first segment under `schemas/` is the tenant (`model.py:301-309`). The fix is `gitRoot: schemas` and a tenant slug
of `acme`.

**What exists today**
- No code path changes a tenant's name or slug.
- **Admin › Tenant › Storage & onboarding › New tenant** (platform admins only) creates a tenant through
  `onboardTenant` (`src/services/tenant-storage.service.ts:396`). The slug is derived from the name and cannot be
  changed afterwards.
- A new tenant starts empty: existing domains, entities and events cannot move between tenants.

**Add** (implemented 2026-11-19: `src/services/tenant-details.service.ts`, Admin › Tenant › Details)
- **Tenant details** section under Admin › Tenant (`TenantShell.tsx`): edit the name and description, gated by
  `tenant.admin`. The name stays unique.
- **Saves are guarded.**
  - A save carries the slug the editor loaded (`expectedSlug`). A save from an outdated page is refused, so it
    cannot revert a newer change.
  - The save locks the tenant row (`FOR UPDATE`).
  - Git deployment previews take a `FOR SHARE` lock on the same row and re-check the slug before recording a run. A
    preview therefore either blocks the change or sees the new slug.
- **Reserved slugs.** Windows device names (`con`, `nul`, …) are refused as slugs.
- **Slug change**, gated by `platform.admin`. It is allowed for the system tenant: the default tenant is found by id,
  and `DEFAULT_TENANT_SLUG` is used only at creation (`org-defaults.ts:21, 38`). It is refused while the tenant has
  GitOps bindings or delivered Git content, because paths, GitOps `scope.tenantSlug` (`src/services/gitops/sync.ts:112`),
  codegen packages and event namespaces all embed the slug. Reuse the `MIGRATION_REQUIRED` guard of
  `setTenantContentStorage` (`tenant-storage.service.ts:357-385`).
  - Validated with the layout `segment` rule.
  - The preview warns when a Git delivery's tenant slug is `default`.

## Implementation changes

1. **Layout paths** (`src/lib/repository-layout/paths.ts`). Add `eventPayloadFileName(event, format, message?)`,
   `eventHeadersFileName`, `eventKeyFileName`, `eventMetadataFileName`, `eventExampleFileName(event, message?)` and
   `messageSegment(key)` (`kebabName`, unique per event).
2. **Event inputs** (new `src/lib/repository-layout/event-inputs.ts`). Given the stored AsyncAPI, the source document
   and the `resolvedSpec`, it produces:
   - the payload, headers and key files;
   - `metadata.yaml`;
   - the per-message example files;
   - the pruned and annotated generated document.

   It replaces `annotateEventPayloads` (whose prefix fallback, `event.ts:21`, can attach one message's contract to
   another) and `eventExamplesFile` (one combined file keyed by message).
3. **Inputs come from `resolvedSpec`, built for Git only** (`src/services/events/event-deployment-artifact.ts`).
   - `eventLayoutContext` reads `EventSpecVersion.resolvedSpec`; nothing is re-rendered.
   - For each message it picks the artifact for the event's format with `selectArtifact` (the message profile, else the
     channel profile; JSON Schema must be the 2020-12 dialect).
   - It returns the files in `layout.files`, which are frozen with the plan.
   - `bundle.files`, its content hash and API/registry deliveries are unchanged.
   - A version whose `resolvedSpec` is null (published before document v2) is refused with "Republish this event version
     to deploy it to Git".
   - `eventPins` is removed.
4. **Render** (`src/lib/repository-layout/render.ts`, `isEvent` branch). It writes the inputs plus
   `generated/asyncapi/<event>.event.yaml`. The manifest adds `messages: [{ key, segment, files, entity: { id, name, version } }]`.
5. **Preview policy** (`deployment-workflow.service.ts`, before `freezeEventArtifact`).
   - **Refuse:**
     - more than one channel or protocol (D2; delete the `singleChannel` branch at `event-deployment-artifact.ts:42-47`
       and its docs);
     - mixed formats, Protobuf, or JSON Schema draft-07 (D4);
     - a duplicate message segment;
     - an unresolved payload pin;
     - a trait header that ESC would reject;
     - application headers with the `ce_` prefix;
     - a null `resolvedSpec`.
   - **Warn:**
     - missing examples;
     - a `contentType` that contradicts the payload format;
     - the tenant slug `default`;
     - a `cloudEventsSource` set while ESC validation is on (open question 1).
6. **Level files** (`src/lib/repository-layout/level-files.ts`). Write `asyncapi.source: authored` into `<event>.yaml`.
   No ESC key mapping: ESC reads Super Schema's keys (see *Level files: Super Schema keys are primary*).
7. **Validator** (`scripts/gitops-validate.ts`, `scripts/verify-gitops-validator.mjs`). Add the consistency rules and
   Event fixtures with one and with two messages, plus the 1 → 2 → 1 transitions. Implemented in
   `src/lib/repository-layout/event-validate.ts`. Rule 6 checks the example envelope (id, data, required extensions and
   their enums). Payload data validation stays with ESC, because the project declares no JSON Schema 2020-12 validator.
   Headers and key files are not compared with the generated document, which may down-convert them.
8. **ESC adapter** (`scripts/prepare-event-contract.py`). Unchanged entry points; it now sees the metadata and
   examples. It depends on proposal changes 1, 2, 4, 5 and 6 (single message) and 3 (multi-message).
9. **Tenant identity**: the section above (service, actions, UI, tests).
10. **Docs**: update the following.
    - `docs/repository-layout.md`: the Events section and layout tree; drop the `singleChannel` claim at line 85.
    - `docs/event-deployments.md`: step 4.
    - The parent spec: mark its event rows as superseded.

Codegen is unchanged: it reads the embedded generated document (`src/lib/codegen/plan.ts:33-36`).

## Out of scope / later

- **Infrastructure workflow.** It covers topic creation, partitions, retention, schema-registry registration (value
  and key subjects, subject strategy for N > 1) and cluster mapping. It reads `<event>.yaml`, `<event>.metadata.yaml`
  and the payload files.
- **Protobuf events in Git.** This needs ESC format support plus import handling in the event branch.
- **Migrating PR #12** and other repositories delivered with the earlier event layout: close and re-deliver instead.
- **Entity directory names.** Entities keep their stored slug (`accountactivationdecisiondata`). Aligning them to
  `kebabName(entity.name)` is a separate change.

## Open questions

1. **CloudEvents source.** Should an event's `cloudEventsSource` override ESC's derived `source`
   (`urn:{tenant}:{product}`)? This needs an ESC policy decision. Until then, ESC validation fails when they differ.
2. **Per-message type for N > 1.** ESC owns this through a new `messageEventTypeTemplate` (proposed
   `com.{tenant}.{product}.{event_dotted}.{message_dotted}.v{major}`). Confirm with ESC's policy owners.
