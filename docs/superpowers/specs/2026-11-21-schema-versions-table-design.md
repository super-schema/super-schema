# Schema versions in their own table (proposal)

Status: proposal, not started. Follows the schema change management gap report (item "schema versions live in mutable entity metadata").

## Why

Every generated schema version of an entity (`SchemaVersion`: per target, draft / published / deployed, files, resolution, and since this branch
the format-native `compatibility` verdict) lives in one JSON key, `entities.metadata.schemaVersions`. That has four costs:

1. **Not immutable.** A published version is a contract consumers and registries depend on, yet its row is a JSON value any metadata write
   rewrites whole. Entity versions and event versions are immutable (DB trigger); schema versions are not. The client patch path was closed on
   this branch (`schemaVersions` is server-owned), but every writer still rewrites the whole list.
2. **Lost updates.** Generate, publish and deploy each read the list, change one element and write the list back. Two writers at once lose one
   change (publish and deploy have no row lock today; `updateEntityMetadataAction` takes one).
3. **Size and reads.** Every read of an entity row carries every file of every version of every target. Redaction (KD-046) has to scrub it on
   every exit (`schema-versions-scan`).
4. **No queries.** "Which schema versions are deployed to production", "the published versions of the current MAJOR" or "the verdicts of a
   target" need a scan of JSON in application code.

The project is pre-production (beta, no compatibility work needed), so this can be done as a straight move.

## Proposal

New table `schema_versions` (Prisma `SchemaVersionRow`):

| column | type | notes |
|---|---|---|
| id | text pk | cuid |
| entityId | text fk → entities (cascade) | |
| target | text | `avro`, `protobuf`, `json-schema`, ... |
| version | int | per (entityId, target), monotonic |
| entityVersion | int | the entity version sequence it was generated from |
| status | text | `draft` / `published` / `deployed` (CHECK) |
| output | text | bundled string |
| files | jsonb null | EmittedFile[] |
| primaryFile | text null | |
| resolution | jsonb null | |
| fieldTypeMappings, typeOverrideSnapshot, overrideDriftSummary | jsonb null | as today |
| compatibility | jsonb null | CompatibilityReport, set at publish |
| generatedAt, publishedAt, deployedAt | timestamptz | |

- Unique `(entityId, target, version)`; index `(entityId, target, status)`.
- **Immutability trigger**: once `status <> 'draft'`, only `status` (published ↔ deployed) and `deployedAt` may change; content, compatibility
  and `publishedAt` may not. Same pattern as `entity_versions`.
- Content storage guard (GitOps) and canonical rows: the table joins the guarded content tables, and the Git projection writes it from the
  artifact cache instead of the metadata key.

## Steps

1. Migration: create the table and trigger; move every element of `metadata.schemaVersions` into rows; remove the key from metadata. No
   dual-write, no fallback reader (beta).
2. A small service `src/services/schema-versions.service.ts`: `listSchemaVersions(entityId, target?)`, `createDraft`, `publish` (with the
   compatibility check, under a row lock on the entity), `deploy` (one deployed version per target, in one transaction).
3. Move the 17 files that read or write `schemaVersions` to it: the entity actions (generate / publish / deploy / getSchemaVersions /
   drift / deployment status), `SchemasTab`, `EntityHeader`, the deployment workflow service, `entity-compat-preview.service`, the GitOps
   projection / canonical / artifact cache, git and git-pr services, entity alerts and the entity snapshot helpers.
4. Redaction: `getSchemaVersionsAction` keeps calling the redaction on rows; the metadata exits no longer carry versions, so most of the
   `schema-versions-scan` STORED list goes away.
5. Tests: the PGlite suites for generate / publish / deploy, the immutability trigger, concurrent publish + deploy, and the migration
   (metadata → rows, key removed).

## Size

About 2–3 days: one migration, one service, 17 files moved, tests. Risk is contained to schema generation and deployment flows, which have
good PGlite coverage.

## Decision needed

Go / no-go, and whether drafts should be kept at all after a newer draft of the same target exists (today every generated draft is kept).
