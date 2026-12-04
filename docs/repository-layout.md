# Repository layout

Every file Super Schema writes to Git — deployment PRs for entities and events, GitOps content storage and GitOps
artifact targets — uses one positional layout. It follows the organisation of Event Schema Central
(`docs/repository-layout.md` in that project) without copying its exact file set.
Design: [superpowers/specs/2026-11-18-repository-layout-alignment-design.md](superpowers/specs/2026-11-18-repository-layout-alignment-design.md).
Code: `src/lib/repository-layout/`.

```text
<root>/                                        # workflow gitRoot / GitOps basePath (default "schemas")
  <tenant>/
    <tenant>.tenant.yaml                       # tenant-level configuration (GitOps storage: always, with the tenant id)
    .config/<file>.yaml                        # tenant configuration (GitOps storage only, see below)
    <domain>/
      <domain>.domain.yaml                     # domain-level configuration (only when configured)
      <product>/
        <product>.product.yaml                 # product-level configuration (only when configured)
        .config/access.yaml                    # roles a person needs to change the product (only when configured)
        .config/workflow.yaml                  # the product's workflow (GitOps storage only)
        .superschema/environments/<env>.json   # deployed state written by promotion PRs (GitOps storage only)
        <schema>/
          <schema>.yaml                        # schema-level overrides (only when configured)
          <version>[_snapshot]/
            <schema>.schema.avsc               # entity payload (extension by format, see below)
                                               # events: payload, metadata and example inputs (see Events)
            generated/                         # one folder per kind of generated output
              asyncapi/<schema>.event.yaml     # event: the final AsyncAPI document
              java/…                           # generated code, one directory per language
            .superschema/                      # Super Schema logical artefacts only
              <schema>.tsp                     # logical schema: TypeSpec with metadata decorators (entity; event payload)
              <schema>.superschema.yaml        # GitOps canonical document (entities and events; GitOps storage only)
              <format>.manifest.json           # entities: delivery bookkeeping, pinned references, spec version
              codegen.manifest.json            # events: the generators and options behind generated/
```

## Rules

- **Positional.** No collection directories. Every directory below a product is a schema; every directory below a schema
  is a version (`X.Y.Z` or `X.Y.Z_snapshot`). Dot-directories are never schemas or versions.
- **`generated/` by kind.** Everything generated sits in a folder of its kind: `generated/asyncapi/` for the event
  document, `generated/<language>/` for code.
- **Owner-prefixed names.** `<tenant>.tenant.yaml`, `<schema>.schema.avsc`, `generated/asyncapi/<schema>.event.yaml`.
- **Schema directory = schema name.** Entities use their slug; events use their name exactly as written
  (`AccountChanged` → `AccountChanged/`). A name that cannot name a folder (a leading `.`, a trailing `.`, a Windows device name
  such as `CON`, over 100 characters) cannot be delivered to Git until it is renamed. Two names that differ only in case cannot
  share a product: they would be one directory on macOS and Windows.
- **Self-contained physical files.** Payloads and everything under `generated/` work on their own: Avro files inline
  referenced records, JSON Schema closures are bundled as one 2020-12 compound document (`$defs` with each sibling's
  `$id`), events embed their payloads. Protobuf cannot inline another package, so its imports point at the referenced
  contract's positional path (resolve with the repository root as include path).
- **`.superschema/` is for loading only.** The logical schema as TypeSpec (with every metadata decorator), canonical
  documents, shared types and manifests; never needed at runtime or by codegen. An entity version records one
  `<format>.manifest.json` per format (several formats share its directory) with the specification version the files follow
  (`"spec": { "name": "Apache Avro", "version": "1.12.2" }`), from [specification versions](specification-versions.md). An
  event version has one format and no manifest: `generated/asyncapi/<event>.event.yaml` names every input file and payload entity,
  and marks the version as delivered.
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

Each level file holds the contract settings set in Super Schema at that level; lower levels override higher ones. A level
file is **created only when it carries configuration** (the keys in the last column). Without any, every value is the
default and the file is left out: the display name comes from the directory slug and nothing is inherited. Event Schema
Central treats a committed `generated/asyncapi/<event>.event.yaml` as authored when the event has no `<event>.yaml`, or one
with `kind: Event` (which Super Schema always writes), so `asyncapi.source` is never needed. A name and description on their own never create a
file. A file the repository already has is kept in sync: the PR merges into it (a key Super Schema manages is replaced when
Super Schema sets it and otherwise left as it is, except `codegen`, which only Super Schema writes and which goes once no
override is left; every other key — hand edits, other tools — is kept), and an unchanged file is left out of the PR.

| File | Keys Super Schema manages | Configuration (creates the file) |
|---|---|---|
| `<tenant>.tenant.yaml` | `name`, `description`; GitOps storage adds `id`, `codeowners` | none: never created by deployment PRs, only kept in sync; GitOps storage always writes it |
| `<domain>.domain.yaml` | `name`, `description`, `policyTemplate`; GitOps storage adds `id`, `codeowners` | `policyTemplate` (GitOps storage: always) |
| `<product>.product.yaml` | `name`, `description`, `owners` (`team`, `engineeringLead`, `manager`), `tier`; GitOps storage adds `id`, `codeowners`, `teamEmails`, `compatibilityMode` | `owners`, `tier` (GitOps storage: always) |
| `<schema>/<schema>.yaml` | `codegen.packages` | `codegen.packages`; for an entity always (`kind: Entity`) |

`<product>/.config/access.yaml` is not a level file: it is the product's required IAM roles (`apiVersion: superschema.io/v1`,
`kind: ProductAccess`, `requiredRoles`), written only when the list is not empty and read by the organization's own pull
request check. In database mode Super Schema owns it: every deployment PR for the product writes or deletes it, overwriting hand edits. In
Git mode you edit it by hand in the repository, by pull request; Super Schema does not read it for those tenants yet and its
deployment PRs never touch it. See [access-roles.md](access-roles.md).

An entity's `<schema>.yaml`, and one for each referenced entity's contract, is always written with `kind: Entity`: Event Schema
Central reads a schema directory without one as a topic. A referenced entity's existing file is left as it is.

Code generation is not a level setting: an event's Git PR selects the enabled (platform settings), installed Java generators by default (the
deployer can pick other languages or untick any for that PR; Publish, which does not ask, always uses the default; a promotion
reuses the previous environment's selection), and the choice is recorded in the
version's `.superschema/codegen.manifest.json`. When no generator is enabled or installed, the PR says so in its validation
notes. Operational settings (environments, target methods, connections) never appear in these files; under GitOps storage they live in the `.config/` files below.

## Events

One event is one topic: an event delivered to Git has at most one channel and one protocol, and may carry several
messages. All messages share one payload format, Avro or JSON Schema 2020-12 (draft-07 and Protobuf are refused). The
version directory holds the **inputs** a reviewer reads, built from the published event's resolved inputs (never
re-rendered), and the generated document:

```text
<event>/<version>/
  <event>.schema.avsc|json                 # one message: its payload (the pinned entity, inlined)
  <event>.<message>.schema.avsc|json       # several messages: one payload each (<message> = message key as written)
  <event>[.<message>].headers.schema.json  # application headers, when a message pins them
  <event>[.<message>].key.schema.avsc|json # Kafka key, when a message pins one
  <event>.metadata.yaml                    # CloudEvents extensions from the message traits (+ message map for several)
  <event>[.<message>].example.yaml         # the first example of each message, as a logical CloudEvent
  generated/asyncapi/<event>.event.yaml    # the published AsyncAPI; each message names x-superschema-key, -input and -entity
  generated/java/…                         # generated code (see Code generation above)
  .superschema/<event>[.<message>].tsp     # logical schema: TypeSpec source of each message's pinned payload entity version
```

Each message in the generated document carries `x-superschema-key` (its stable key: versions match messages by it, so a
renamed message is still the same message), `x-superschema-input` (its input files) and `x-superschema-entity` (the payload
entity and version). The GitOps check and Event Schema Central read these; there is no separate manifest. A message with an
inline payload (no entity) has no `.tsp` file.

The repository policy owns the CloudEvents identity attributes (`specversion`, `source`, `type`, `dataschema`); they are
never written to metadata. `<event>.metadata.yaml` lists CloudEvents extensions only: a trait header whose source is a payload field or a runtime supplier is a plain transport header, not an extension, so it is skipped there and the extension name rule does not apply to it. It stays visible to consumers through the `headers` of each message in the generated AsyncAPI (with `x-runtime-expression`). Design: `docs/superpowers/specs/2026-11-18-event-version-inputs-design.md`.

## GitOps storage

Canonical documents of entities, events and shared definitions are logical artefacts, so they live in a `.superschema/` directory. The hierarchy is carried by the level files, and a Git tenant's configuration by `.config/` files:

| Kind | Path |
|---|---|
| Tenant / Domain / Product (id, `codeowners`; product also `teamEmails`, `compatibilityMode`) | `<level dir>/<slug>.<level>.yaml` |
| Tenant configuration: environments, connections, workflows, governance, attributes, dictionary, webhooks | `<tenant dir>/.config/<name>.yaml` |
| Product workflow | `<product dir>/.config/workflow.yaml` |
| Deployed state per environment (written by promotion PRs) | `<product dir>/.superschema/environments/<environment>.json` |
| Entity, Event (with a product) | `<product dir>/<slug>/<version>/.superschema/<slug>.superschema.yaml` |
| Trait, Enum, Scalar, Union, Service, Interface, Model, Decorator, and entities/events without a product | `<owner dir>/.superschema/<kinds>/<slug>/<version>/<slug>.superschema.yaml` |

Only `.superschema/**/<slug>.superschema.yaml` files are read as canonical documents, so generated contracts in the same
tree never are; level files and `.config/` files are read by their own rules. Domains have no `.config/`. The old `.superschema/<level>.superschema.yaml` files and `<root>/environments/` are index errors. Secrets never appear in config files (`credentialRef` / `secretRef` name an entry in Admin → Tenant → Secrets). There is no manifest or index of the repository's content: each document carries its
own kind, id and scope, and its path is checked against them. Configuration semantics: [Configuration in Git](gitops-storage.md#configuration-in-git). Worked example and the synchronization rules:
[How synchronization reads the repository](gitops-storage.md#how-synchronization-reads-the-repository). Artifact targets default to `{tenant}/{domain}/{product}/{object}/{version}`
with the layout's file names; their provenance is `.superschema/<target>.provenance.json`.

## Event Schema Central repositories

A Git workflow with **Validate with the repository's Event Schema Central toolkit** renders the same files under
`schemas/`, writes them into an isolated copy of the destination and runs its `validate`, evolution and product-manifest
gates before the PR is created (`scripts/prepare-event-contract.py`). The destination toolkit must accept Super
Schema-authored contracts; see `event-schema-central/docs/proposal-superschema-layout-alignment.md`.

Super Schema's keys are primary in these repositories too: level files carry the same keys as anywhere else, never ESC's
names next to them. The toolkit reads them (`name` as its display name, `owners.team` as ownership, `tier` as the
criticality tier) and adapts where it needs to; a concept only ESC has becomes a Super Schema key first.
