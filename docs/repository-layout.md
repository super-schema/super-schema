# Repository layout

Every file Super Schema writes to Git — deployment PRs for entities and events, GitOps content storage and GitOps
artifact targets — uses one positional layout. It follows the organisation of Event Schema Central
(`docs/repository-layout.md` in that project) without copying its exact file set.
Design: [superpowers/specs/2026-11-18-repository-layout-alignment-design.md](superpowers/specs/2026-11-18-repository-layout-alignment-design.md).
Code: `src/lib/repository-layout/`.

```text
<root>/                                        # workflow gitRoot / GitOps basePath (default "schemas")
  <tenant>/
    <tenant>.tenant.yaml                       # tenant-level configuration
    <domain>/
      <domain>.domain.yaml                     # domain-level configuration
      <product>/
        <product>.product.yaml                 # product-level configuration
        <schema>/
          <schema>.yaml                        # kind (Entity | Event) + schema-level overrides
          <version>[_snapshot]/
            <schema>.schema.avsc               # entity payload (extension by format, see below)
            <schema>.example.yaml              # event message examples, when present
            generated/
              <schema>.event.yaml              # event: the final AsyncAPI document
              java/…                           # generated code, one directory per language
            .superschema/                      # Super Schema logical artefacts only
              <schema>.tsp                     # entity TypeSpec source
              <schema>.event-source.yaml       # event source document
              <schema>.superschema.yaml        # GitOps canonical document (GitOps storage only)
              <format>.manifest.json           # delivery bookkeeping and pinned references
              codegen.manifest.json
```

## Rules

- **Positional.** No collection directories. Every directory below a product is a schema; every directory below a schema
  is a version (`X.Y.Z` or `X.Y.Z_snapshot`). Dot-directories are never schemas or versions.
- **Owner-prefixed names.** `<tenant>.tenant.yaml`, `<schema>.schema.avsc`, `generated/<schema>.event.yaml`.
- **Schema directory = schema name.** Entities use their slug; events use the kebab-case form of their name
  (`AccountChanged` → `account-changed`). A name with no letters or digits cannot be deployed until it is renamed.
- **Self-contained physical files.** Payloads and everything under `generated/` work on their own: Avro files inline
  referenced records, JSON Schema closures are bundled as one 2020-12 compound document (`$defs` with each sibling's
  `$id`), events embed their payloads. Protobuf cannot inline another package, so its imports point at the referenced
  contract's positional path (resolve with the repository root as include path).
- **`.superschema/` is for loading only.** TypeSpec, canonical documents, shared types and manifests; never needed at
  runtime or by codegen.
- **References are owned at their own path.** A referenced entity's contract is written at
  `<tenant>/<domain>/<product>/<entity>/<version>/` only when the destination does not have it yet; an existing one is
  never rewritten, and a reference file the destination already has is left as it is. A contract written this way carries
  `.superschema/<format>.reference.json`; that entity's own deployment may replace it. Event messages name their payload
  contract with `x-superschema-payload`.
- **One object per schema directory.** A Git preview or GitOps save is refused when another entity or event of the
  product already resolves to the same `<schema>/` directory.
- **Destination version.** Defaults to the published version label of the entity or event (`1.0.0`, `1.1.0_snapshot`),
  the same label references pin, unless the deployer overrides it.

| Format | Payload file |
|---|---|
| avro | `<schema>.schema.avsc` |
| json-schema | `<schema>.schema.json` |
| protobuf | `<schema>.proto` |
| bigquery / postgresql / spanner | `<schema>.<target>.sql` (e.g. `account.bigquery.sql`) |
| openapi3 | `<schema>.openapi.yaml` |
| java-pojo | `generated/java/…` |

## Level configuration files

Each level file holds the contract settings set in Super Schema at that level; lower levels override higher ones, and
keys locked by a tenant code generator cannot be overridden below it. A PR merges into an existing file: keys Super
Schema manages are replaced, every other key (hand edits, other tools) is kept, and an unchanged file is left out of
the PR.

| File | Keys Super Schema manages |
|---|---|
| `<tenant>.tenant.yaml` | `name`, `description`, `eventAuthoring`, `codegen` (`packagePattern`, `generators.<id>.{enabled, defaults, locked}`) |
| `<domain>.domain.yaml` | `name`, `description`, `policyTemplate` |
| `<product>.product.yaml` | `name`, `description`, `owners` (`team`, `engineeringLead`, `manager`), `tier` |
| `<schema>/<schema>.yaml` | `codegen.packages` |

Operational settings (environments, target methods, connections) never appear in these files.

## Events

A message payload is always an entity, so an event directory holds no payload file. `generated/<schema>.event.yaml`
embeds every payload and adds `x-superschema-payload: <tenant>/<domain>/<product>/<entity>/<version>` to each message.
Tenants that want one channel per event set `eventAuthoring.singleChannel: true`; previews of events with more channels
are then refused.

## GitOps storage

Canonical documents are logical artefacts, so they always live in a `.superschema/` directory:

| Kind | Path |
|---|---|
| Tenant / Domain / Product | `<level dir>/.superschema/<slug>.superschema.yaml` |
| Entity, Event (with a product) | `<product dir>/<slug>/<version>/.superschema/<slug>.superschema.yaml` |
| Trait, Enum, Scalar, Union, Service, Interface, Model, Decorator, and entities/events without a product | `<owner dir>/.superschema/<kinds>/<slug>/<version>/<slug>.superschema.yaml` |

Only `.superschema/**/<slug>.superschema.yaml` files are read as canonical documents, so level files and generated
contracts in the same tree never are. Artifact targets default to `{tenant}/{domain}/{product}/{object}/{version}`
with the layout's file names; their provenance is `.superschema/<target>.provenance.json`.

## Event Schema Central repositories

A Git workflow with **Validate with the repository's Event Schema Central toolkit** renders the same files under
`schemas/`, writes them into an isolated copy of the destination and runs its `validate`, evolution and product-manifest
gates before the PR is created (`scripts/prepare-event-contract.py`). The destination toolkit must accept Super
Schema-authored contracts; see `event-schema-central/docs/proposal-superschema-layout-alignment.md`.
