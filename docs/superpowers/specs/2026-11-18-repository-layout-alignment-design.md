# Repository layout alignment (Git PR delivery + GitOps storage)

> **Amended 2026-11-27** ([repository-layout.md](../../repository-layout.md)): an event version no longer writes
> `.superschema/asyncapi.manifest.json` or `.superschema/<event>.event-source.yaml`. Its logical schema is
> `.superschema/<event>[.<message>].tsp` (the payload entity version's TypeSpec), each message in
> `generated/asyncapi/<event>.event.yaml` carries `x-superschema-key`, and checks read messages from that document. Tenant, domain,
> product and `<schema>.yaml` files are created only when they carry configuration; `asyncapi.source: authored` is not written.

Status: proposed · 2026-11-18
Companion: `event-schema-central/docs/proposal-superschema-layout-alignment.md`

> **Events amended** by [2026-11-18-event-version-inputs-design.md](2026-11-18-event-version-inputs-design.md):
> event version directories now hold input files (payload per message, `<event>.metadata.yaml`, examples) beside
> `generated/asyncapi/<event>.event.yaml`; one event = one topic (≤ 1 channel) with N messages; `x-superschema-payload`,
> event-side entity reference contracts and the tenant `eventAuthoring.singleChannel` setting are dropped. The event
> rows below are superseded.

## Goal

Every file Super Schema writes to Git — deployment PRs (entity and event) and GitOps
content storage — follows one positional layout modelled on Event Schema Central's
(ESC) `docs/repository-layout.md`. We follow ESC's principles and organisation, not its
exact file set. Backward compatibility with previously delivered or stored paths is
**not** a goal: old layouts are replaced, not migrated.

## Principles

1. **Positional, no collection directories.** Path position gives meaning:
   `<root>/<tenant>/<domain>/<product>/<schema>/<version>/`. No `domains/`,
   `products/`, `entities/`, `events/`. Every directory directly below a product is a
   schema; every directory directly below a schema is a version. Dot-directories are
   never schemas or versions.
2. **Owner-prefixed file names.** Every file carries its owner's name
   (`<tenant>.tenant.yaml`, `<schema>.schema.avsc`). No generic `entity.yaml`,
   `asyncapi.yaml`, `schema.avsc`, `bundle.json`.
3. **Schema directory = schema name** (entity `schema` slug / event slug, lower kebab case).
4. **Version directory** is `X.Y.Z` or `X.Y.Z_snapshot` (`formatVersionLabel`, unchanged).
5. **Physical artefacts are self-contained.** The payload (`<schema>.schema.*`) and
   everything under `generated/` must parse, run and regenerate code with nothing else
   in the repository. Shared types (enums, scalars, unions, aliases, interfaces) and
   referenced entities are inlined.
6. **`.superschema/` is for loading into Super Schema only.** It holds logical
   artefacts — TypeSpec, canonical documents, shared types, manifests — and is never
   needed at runtime, by codegen or by a consumer. Implementation artefacts (Avro,
   JSON Schema, Protobuf, SQL, AsyncAPI, code) never go there.
7. **References: inlined for use, owned at their own path.** A referenced entity is
   inlined in the payload and the AsyncAPI, and its own contract lives at
   `<root>/<tenant>/<domain>/<product>/<ref>/<ver>/`. The inlined copy is verified
   against that file at the pinned version. Copies are never placed as separate files in
   the referencing schema's directory.
8. **Configuration overrides by level.** Each level file holds the settings a user sets in
   Super Schema at that level; lower levels override higher ones, except keys locked at
   the tenant.

## Layout

```text
<root>/                                     # binding basePath / workflow gitRoot, e.g. "schemas"
  <tenant>/
    <tenant>.tenant.yaml
    .superschema/<kinds>/<slug>/<ver>/<slug>.<kind>.yaml      # tenant-scoped shared types
    <domain>/
      <domain>.domain.yaml
      .superschema/<kinds>/…                                  # domain-scoped shared types
      <product>/
        <product>.product.yaml
        .superschema/<kinds>/…                                # product-scoped shared types
        <schema>/
          <schema>.yaml                     # kind + schema-level, non-versioned overrides
          <version>[_snapshot]/
            <schema>.schema.avsc            # entity: self-contained physical payload
            <schema>.example.yaml           # example values, when the schema has examples
            generated/
              <schema>.event.yaml           # event: final, self-contained AsyncAPI
              java/…                        # generated code, one dir per language
            .superschema/
              <schema>.tsp                  # logical source (TypeSpec, full closure)
              <schema>.superschema.yaml     # canonical document (GitOps storage)
              <format>.manifest.json        # delivery bookkeeping, pinned references
              codegen.manifest.json
```

### Version directory contents

| File | Entity | Event | Notes |
|---|---|---|---|
| `<schema>.schema.<ext>` | ✅ | — | Event payloads are entities; they are not copied into the event dir |
| `<schema>.example.yaml` | when examples exist | when message examples exist | Event: from `DocMessage.examples`, keyed by message |
| `generated/asyncapi/<schema>.event.yaml` | — | ✅ | Final AsyncAPI 3.0; payloads embedded; CloudEvents + custom traits included |
| `generated/<language>/…` | — | when codegen selected | Two generators for one language → `generated/<language>/<role>/` |
| `.superschema/<schema>.tsp` | ✅ | ✅ | Frozen logical source |
| `.superschema/<schema>.superschema.yaml` | GitOps only | GitOps only | Canonical document for round-trip |
| `.superschema/<format>.manifest.json` | ✅ | ✅ | Hashes + pinned references (path, version, hash) |
| `.superschema/codegen.manifest.json` | — | when codegen selected | Generators, versions, options, `dir` |

Not produced: `asyncapi.json`, `<schema>.metadata.yaml` (CloudEvents and custom message
traits live in the final AsyncAPI), separate per-reference payload files.

### Payload file names

| Format | File |
|---|---|
| avro | `<schema>.schema.avsc` |
| json-schema | `<schema>.schema.json` |
| protobuf | `<schema>.proto` |
| bigquery / postgresql / spanner | `<schema>.sql` |
| openapi3 | `<schema>.openapi.yaml` |

### Self-containment by format

| Artefact | Shared types | Referenced entities | Change needed |
|---|---|---|---|
| `generated/asyncapi/<event>.event.yaml` | inlined | embedded payloads | none |
| JSON Schema | `$defs` | `$defs` | rename `bundle.json` |
| Protobuf | single file | single file | rename |
| Avro | inlined per entity block | **separate `<Model>.avsc.json` files** | merge the closure into one file: referenced records defined inline as nested named types on first use |
| SQL / OpenAPI | n/a / `components` | n/a / `components` | rename |

Schema-registry delivery (`src/lib/deployments/registry.ts`) registers the
self-contained schema as one subject. Registry references (one subject per referenced
entity) remain an opt-in workflow setting for registries that require them.

## References

For an entity (or event message) pinned to `<ref>@<ver>`:

1. The payload / AsyncAPI inlines the referenced schema.
2. Each message in `generated/asyncapi/<event>.event.yaml` carries
   `x-superschema-payload: <tenant>/<domain>/<product>/<entity>/<ver>` (also for
   `headers` and key pins).
3. `.superschema/<format>.manifest.json` lists every pinned reference:
   `{ path, version, hash }`.
4. The PR adds the referenced entity's own contract (`<ref>/<ref>.yaml`,
   `<ref>/<ver>/<ref>.schema.<ext>`, `.superschema/…`) only when that version is absent
   from the destination.
5. Pinned versions are immutable, so the inlined copy cannot drift; CI (Super Schema
   validator and ESC) verifies inlined copy ≡ referenced file at the pinned path.

## Events

- A Super Schema event is an AsyncAPI document whose message payloads, headers and keys
  are entity pins (`DocMessage.payload: EntityPin`). Multi-message and multi-channel
  events are allowed: "one payload per schema" holds because each payload is its own
  entity schema.
- Repositories that want ESC's one-topic-per-event rule enable tenant setting
  `eventAuthoring.singleChannel` (default off): publishing an event with more than one
  channel is then blocked; otherwise it warns.
- The schema-level file declares `kind: Event`.

## Level configuration files

All level files share `version: 1.0.0` and `kind: Tenant|Domain|Product|Entity|Event`.
Only contract-relevant settings; operational connection data stays out.

| File | Keys |
|---|---|
| `<tenant>.tenant.yaml` | `name`, `description`; `eventAuthoring.*`; `codegen.packagePattern`; `codegen.generators.<id>.{enabled, defaults, locked}` (from `parseTenantCodegen`) |
| `<domain>.domain.yaml` | `name`, `description`; `policyTemplate` |
| `<product>.product.yaml` | `name`, `description`; `owners` (`ownerTeam`, `engineeringLead`, `manager`); `tier` |
| `<schema>/<schema>.yaml` | `kind`; `codegen.packages` (from `CodegenPackageOverride`) |

- Lowest level wins; keys listed in a tenant generator's `locked` cannot be overridden below.
- No product-level codegen keys until a product-level override exists.
- Excluded: `deploymentEnvironmentDetails`, `deploymentTargetMethods`, connection settings.
- GitOps storage and deployment PRs use **one renderer**, so both write identical bytes to
  the same repository. A deployment PR writes a level file only when its content differs
  from the destination.

## GitOps content storage

`canonicalPath` (`src/lib/gitops/canonical.ts:333`) changes from

```text
<base>/tenant.yaml
<base>/domains/<d>/domain.yaml
<base>/domains/<d>/products/<p>/product.yaml
<base>/domains/<d>/products/<p>/<collection>/<slug>/<ver>/<kind>.yaml
```

to

| Kind | Path |
|---|---|
| Tenant | `<base>/<tenant>/<tenant>.tenant.yaml` |
| Domain | `<base>/<tenant>/<d>/<d>.domain.yaml` |
| Product | `<base>/<tenant>/<d>/<p>/<p>.product.yaml` |
| Entity, Event | `<base>/<tenant>/<d>/<p>/<slug>/<ver>/.superschema/<slug>.superschema.yaml` + `<slug>/<slug>.yaml` + physical files as in a PR |
| Trait, Enum, Scalar, Union, Model, Decorator, Service, Interface | `<owner-level>/.superschema/<kinds>/<slug>/<ver>/<slug>.<kind>.yaml` |

Shared types are logical only: they never produce a physical file of their own
(principle 5 inlines them), so they have no positional directory, which keeps "every
directory below a product is a schema" true. The `<kinds>` segment prevents two kinds
sharing a slug from colliding.

Path readers change with it: content-store discovery (`.yaml` filters,
`src/services/gitops/content-store.ts:549-558`), CODEOWNERS generation
(`src/services/gitops/delivery.ts:251`), workspace prefix
(`src/services/gitops/workspace.ts:136`), validator fixtures
(`scripts/verify-gitops-validator.mjs`), `basePath` default (`superschema` →
`schemas`, `src/lib/gitops/contracts.ts:160`).

## Implementation plan

1. **Layout module** `src/lib/repository-layout/` — the single source of the path grammar
   (`levelFile`, `schemaRoot`, `versionRoot`, `payloadFileName`, `generatedDir`,
   `logicalDir`, `sharedTypePath`) and the level-file renderer. Golden-tree unit tests.
2. **Avro self-containment** — merge closure emission into one `<schema>.schema.avsc`
   (nested named types); JSON Schema / Protobuf / SQL / OpenAPI renames. Registry delivery
   registers one subject; references opt-in.
3. **Deployment PRs** (`src/lib/deployments/artifact.ts`, `adapters.ts`) —
   `gitArtifactRoot` adds the tenant; `hierarchyFiles` uses the layout module: payload
   rename, level files (write-if-changed), `.superschema/` logical files and manifests,
   referenced entity contracts when absent.
4. **Events** (`src/services/events/event-deployment-artifact.ts`) — bundle =
   `generated/asyncapi/<schema>.event.yaml` + `.superschema/*` + `<schema>.example.yaml` from
   message examples; drop `asyncapi.json`; add `x-superschema-payload`. Codegen reads
   `generated/asyncapi/<schema>.event.yaml` (`src/lib/codegen/plan.ts:35`,
   `src/services/deployment-workflow.service.ts:395`).
5. **Codegen** (`src/lib/codegen/plan.ts`, `plan-manifest.ts`) — output under
   `generated/<language>/`; manifest `dir` follows (`file-groups.ts` unchanged).
6. **GitOps storage** (`src/lib/gitops/canonical.ts`, `src/services/gitops/*`) — new
   `canonicalPath`, readers, CODEOWNERS, fixtures, `basePath` default.
7. **Validation** — Super Schema PR validation: inlined references ≡ referenced files at
   pinned paths; layout grammar; `singleChannel` policy.
8. **ESC toolkit adapter** (`scripts/prepare-event-contract.py`, `adapters.ts:36-40`) —
   feed layout-rendered files instead of scaffolding; allow AsyncAPI events; allow
   `gitRoot`; drop `metadata.yaml`. Depends on the ESC proposal.
9. **UI + docs** — PR preview grouped Hierarchy · Schema · Version · Generated · Logical;
   update `docs/gitops-storage.md` and deployment docs.

## Out of scope

- Migrating repositories delivered with the old layout.
- Product-level codegen overrides.
- Examples for entities (until entities support example values).

## Implementation notes (2026-11-18)

Decisions taken while implementing, superseding the sections above where they differ:

- **Avro was already self-contained** per entity file (closure emission inlines the first use of a referenced record),
  so no merge was needed. **JSON Schema** closures (one file per entity with sibling `$ref`s) are bundled as a 2020-12
  compound document. **Protobuf** cannot inline another package: imports are rewritten to the referenced contract's
  positional path.
- The frozen bundle keeps its raw closure files (registry and API delivery resolve references between them); the layout
  is applied only when rendering Git files (`renderSchemaLayout`). Event bundles likewise keep `asyncapi.json` and
  `asyncapi.yaml`; Git receives only `generated/asyncapi/<schema>.event.yaml`.
- Referenced entity contracts are written from the root's own closure files (same emission as the inlined copy), with
  their `<ref>.yaml` and TypeSpec source but not their tenant/domain/product level files.
- Event PRs do not add the payload entities' contracts; `x-superschema-payload` names their path.
- An event's logical form is its source document, `.superschema/<schema>.event-source.yaml` (events are not TypeSpec);
  `<schema>.superschema.yaml` is reserved for GitOps canonical documents so the two writers never collide.
- SQL payloads are `<schema>.<target>.sql` so datastores of one schema never share a file.
- Reference contracts carry `.superschema/<format>.reference.json`; the entity's own deployment may supersede them.
  Reference files are only created, never merged. Protobuf support files (metadata options, entities without a contract
  identity) stay in the version directory with imports rewritten.
- One object per schema directory, enforced at Git preview and GitOps save. An entity's destination version defaults to its
  version label (as events already did), matching the paths references pin.
- Names are transliterated (NFKD, accents stripped); other non-ASCII names cannot be deployed to Git. HTTP/registry
  delivery of such events keeps the `event-<id>` schema identifier.
- GitOps stores **every** canonical document under `.superschema/`, including Tenant/Domain/Product
  (`<level dir>/.superschema/<slug>.superschema.yaml`); it does not write level files (deployment PRs do) or physical
  payloads (artifact targets and PRs do). Entities/events without a product go under `<owner>/.superschema/entities|events/`.
- The Event Schema Central adapter no longer scaffolds: it validates the layout-rendered files with the destination's
  own gates and returns `product-manifest.json`. It requires the `schemas/` root and now applies to events too.
- The legacy `git.service` export (pre-deployments Git sync) is unchanged.
