# Repository Layout Alignment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every file Super Schema writes to Git (deployment PRs, GitOps storage, GitOps artifact targets) follows the positional layout `<root>/<tenant>/<domain>/<product>/<schema>/<version>/` with owner-prefixed names, level config files, self-contained physical artefacts and logical-only `.superschema/`.

**Architecture:** One pure module `src/lib/repository-layout/` owns the path grammar, payload naming, JSON Schema bundling, Protobuf import rewriting, level-file rendering/merging and event post-processing. Deployment (`src/lib/deployments/*`), event freezing, codegen and GitOps call it; nothing else builds paths.

**Tech Stack:** TypeScript, Next.js services, Prisma, `yaml`, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-18-repository-layout-alignment-design.md`

## Global Constraints

- Segments match `^[a-z0-9]+(?:-[a-z0-9]+)*$` (`segment` in `src/lib/deployments/contracts.ts:10`).
- Version dir `X.Y.Z` or `X.Y.Z_snapshot`.
- Level files start `version: 1.0.0` then `kind:`.
- No backward compatibility with old paths; old tests asserting old paths are rewritten, not kept.
- `.superschema/` never holds Avro/JSON Schema/Protobuf/SQL/AsyncAPI/code.
- `asyncapi.json` and `<schema>.metadata.yaml` are never produced.
- Deterministic output: same input → byte-identical files, sorted paths.

## Review Focus

1. Event slug: today `event-<cuid>`; must be the kebab of the event name — empty/non-ASCII names must fail with a clear error, not produce `""`.
2. A destination level file with keys Super Schema doesn't manage (hand edits, ESC keys) must keep them after a PR (merge, not overwrite).
3. Re-delivering an identical version must still be accepted (immutability check limited to version-dir files; level files and ref contracts excluded).
4. Referenced entity whose contract already exists in the destination must not be rewritten; one with no published artefact in the format is skipped with a validation note, not a crash.
5. JSON Schema closure with a root that already has `$defs`, or two siblings whose stems collide with existing `$defs` keys, must still bundle without losing a definition.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/lib/repository-layout/paths.ts` (new) | path grammar, `kebabName`, payload names |
| `src/lib/repository-layout/level-files.ts` (new) | level config types, render, merge |
| `src/lib/repository-layout/json-bundle.ts` (new) | JSON Schema 2020-12 compound bundling |
| `src/lib/repository-layout/protobuf.ts` (new) | rewrite `import` lines to positional paths |
| `src/lib/repository-layout/event.ts` (new) | `x-superschema-payload`, examples file |
| `src/lib/repository-layout/index.ts` (new) | re-exports |
| `src/lib/deployments/artifact.ts` | freeze → layout bundle; `hierarchyFiles` |
| `src/lib/deployments/contracts.ts` | `ArtifactBundle.layout` |
| `src/lib/deployments/adapters.ts` | immutability scope, level merge, ref skip |
| `src/services/deployment-layout.service.ts` (new) | load level config, logical sources, ref contracts from DB |
| `src/services/deployment-workflow.service.ts` | wire layout context |
| `src/services/events/event-deployment-artifact.ts` | event bundle |
| `src/lib/codegen/plan.ts`, `plan-manifest.ts` | `generated/<language>/`, input file |
| `src/lib/gitops/canonical.ts`, `contracts.ts`, `src/services/gitops/*` | GitOps paths |
| `scripts/prepare-event-contract.py` | ESC adapter |

---

### Task 1: Layout path grammar

**Files:** Create `src/lib/repository-layout/paths.ts`, `index.ts`; Test `tests/unit/lib/repository-layout/paths.test.ts`

**Interfaces — Produces:**
- `type SchemaIdentity = { tenant: string; domain: string; product: string; schema: string }`
- `kebabName(name: string): string` — camel split, lowercase, non-alnum → `-`, trim; throws `Error("… needs a lowercase kebab-case name")` when result is empty/invalid.
- `levelFilePath(root: string | undefined, level: "tenant" | "domain" | "product", id: Partial<SchemaIdentity> & { tenant: string }): string`
- `schemaDir(root, id)`, `schemaConfigPath(root, id)` (`<schema>/<schema>.yaml`), `versionDir(root, id, version)`
- `payloadFileName(schema: string, format: string): string` — avro `.schema.avsc`, json-schema `.schema.json`, protobuf `.proto`, bigquery/postgresql/spanner `.sql`, openapi3 `.openapi.yaml`; unknown → `.<format>`.
- `LOGICAL_DIR = ".superschema"`, `eventFileName(schema) = "generated/<schema>.event.yaml"`, `exampleFileName(schema)`, `logicalSourceName(schema, kind: "tsp" | "superschema")`, `generatedLanguageDir(language: string, role?: string)`.
- `sharedTypePath(root, owner: { tenant; domain?; product? }, kind: string, slug: string, version: string)` → `<owner>/.superschema/<kinds>/<slug>/<version>/<slug>.superschema.yaml`.
- `canonicalLogicalPath(root, …)` used by GitOps (Task 8).

- [ ] Step 1: tests — `versionDir("schemas", {tenant:"acme",domain:"compliance",product:"onescm",schema:"scm-case-created"},"1.0.0")` = `schemas/acme/compliance/onescm/scm-case-created/1.0.0`; root `undefined` omits prefix; `levelFilePath("schemas","product",…)` = `schemas/acme/compliance/onescm/onescm.product.yaml`; `payloadFileName("account","avro")` = `account.schema.avsc`; `kebabName("ScmCaseCreated")` = `scm-case-created`; `kebabName("  ")` throws; invalid segment throws.
- [ ] Step 2: run `npx vitest run tests/unit/lib/repository-layout/paths.test.ts` → FAIL
- [ ] Step 3: implement (validate every segment with `segment.parse`).
- [ ] Step 4: run → PASS. Commit.

### Task 2: Level files

**Files:** Create `level-files.ts`; Test `level-files.test.ts`

**Interfaces — Produces:**
- `type LevelConfigs = { tenant: TenantLevel; domain: DomainLevel; product: ProductLevel; schema: SchemaLevel }`
  - `TenantLevel = { name: string; description?: string; eventAuthoring?: Record<string, unknown>; codegen?: { packagePattern?: string; generators?: Record<string, { enabled?: boolean; defaults?: Record<string, unknown>; locked?: string[] }> } }`
  - `DomainLevel = { name; description?; policyTemplate?: unknown }`
  - `ProductLevel = { name; description?; owners?: { team?; engineeringLead?; manager? }; tier?: string }`
  - `SchemaLevel = { kind: "Entity" | "Event"; codegen?: { packages?: Record<string, unknown> } }`
- `renderLevelFile(kind: "Tenant"|"Domain"|"Product"|"Entity"|"Event", body: object): string` — YAML, `version: 1.0.0`, `kind`, then keys in declared order; empty objects/undefined dropped.
- `MANAGED_KEYS: Record<kind, string[]>`
- `mergeLevelFile(existing: string | undefined, rendered: string, kind): string` — parse existing; replace managed keys (delete those absent in rendered); keep others; invalid YAML existing → throw `DeliveryError("<path> is not valid YAML")` (caller passes path).
- `levelFiles(root, id, configs): ArtifactFile[]` — four files (tenant, domain, product, schema config).

- [ ] Step 1: tests — render orders keys and drops empties; merge keeps `ownership: {team: x}` unknown key and replaces `owners`; merge with undefined existing returns rendered; merge removes managed key no longer set.
- [ ] Steps 2–4: fail, implement, pass. Commit.

### Task 3: JSON Schema bundling + Protobuf import rewrite

**Files:** Create `json-bundle.ts`, `protobuf.ts`; Tests alongside.

**Interfaces — Produces:**
- `bundleJsonSchema(files: ArtifactFile[], primary: string): string` — root parsed; each other file embedded under `root.$defs[<stem>]` keeping its `$id` (2020-12 compound document, sibling `$ref: "X.json"` resolves by embedded `$id`); key collision → `<stem>_2`…; output `JSON.stringify(x, null, 2) + "\n"`; single file → returned unchanged.
- `rewriteProtoImports(content: string, map: Record<string, string>): string` — replaces `import "a.proto";` (also `import public`) whose path is in `map`.

- [ ] Tests: two-file bundle → root has `$defs.Address.$id === "Address.json"`, root `$ref` untouched; root already has `$defs.Address` → sibling stored as `Address_2`; proto import rewritten, unknown import kept.
- [ ] Fail → implement → pass. Commit.

### Task 4: Entity bundle + `hierarchyFiles` on the layout

**Files:** Modify `src/lib/deployments/contracts.ts` (ArtifactBundle), `src/lib/deployments/artifact.ts`; Test `tests/unit/deployments/artifact.test.ts` (rewrite path assertions).

**Interfaces — Produces:**
- `ArtifactBundle.layout?: LayoutContext` where
  `LayoutContext = { levels?: LevelConfigs; logical?: ArtifactFile[]; references?: ReferenceContract[] }`,
  `ReferenceContract = { entityId: string; identity: SchemaIdentity; version: string; files: ArtifactFile[] /* relative to its version dir */; logical?: ArtifactFile[]; hash: string }`.
- `freezeArtifact(entity, format, version, layout?)` — files become version-dir-relative: primary → `payloadFileName`; json-schema → bundled; protobuf → primary with imports rewritten to ref positional paths (`identityByEntity` from `layout.references`), non-primary dropped; avro/openapi → non-primary dropped; java-pojo → every file under `generated/java/<path>`; sql → renamed.
- `hierarchyFiles(bundle, version, gitRoot?)` — version files + `.superschema/<format>.manifest.json` (adds `references: [{path, version, hash}]`) + `layout.logical` under `.superschema/` + level files + reference contracts (each at its own `versionDir`, plus its `<ref>.yaml` and logical). Returns `{ files, versionRoot, levelPaths: string[], referencePaths: string[] }` → rename to `layoutFiles(...)`; keep `hierarchyFiles` returning only `files` for existing callers.
- `gitArtifactRoot(entity, version, gitRoot)` → `versionDir(gitRoot, identity, version)` (adds tenant).

- [ ] Tests: avro → `schemas/acme/identity/accounts/account/1.0.0_snapshot/account.schema.avsc`, manifest under `.superschema/`, level files present, closure sibling `Address.avsc` absent; json-schema closure bundled into `account.schema.json`; java-pojo under `generated/java/`; reference contract emitted at `schemas/acme/identity/customer-profile/address/1.0.0/address.schema.avsc`.
- [ ] Fail → implement → pass (also fix `registry.ts` if its primary lookup breaks; registry uses bundle.files/primaryFile and keeps working with renamed primary). Commit.

### Task 5: Adapter rules

**Files:** Modify `src/lib/deployments/adapters.ts`; Test `tests/unit/deployments/git-preview-contract.test.ts`.

- Immutability/collision checks consider only paths under `versionRoot`.
- Level files: read existing at base, `mergeLevelFile`; identical → drop from plan files.
- Reference contracts: drop every file of a reference whose payload path already exists in the tree; validation note `Referenced <path> already present`.
- Validation line: `Tenant/domain/product/schema/version layout validated under the repository root`.

- [ ] Tests: existing level file with extra key keeps it; identical redelivery accepted; existing ref contract not rewritten.
- [ ] Fail → implement → pass. Commit.

### Task 6: Service wiring (entities)

**Files:** Create `src/services/deployment-layout.service.ts`; modify `deployment-workflow.service.ts`; Test `tests/integration/db/deployment-workflows-pglite.test.ts`.

**Interfaces — Produces:**
- `loadLevelConfigs(subject: { tenantId; domainId; productId; kind: "Entity"|"Event"; entityId?: string; eventSpecId?: string }): Promise<LevelConfigs>` — tenant name/description/eventAuthoring/`parseTenantCodegen(deploymentCodeGenerators)`; domain name/description/policyTemplate; product name/description/ownerTeam/engineeringLead/manager/tier.name; schema `CodegenPackageOverride` rows for event.
- `entityLogicalFiles(entityId, sequence, schema): Promise<ArtifactFile[]>` — `EntityVersion.resolvedSource` → `<schema>.tsp`.
- `referenceContracts(refs: { entityId: string; version: string }[], format: string): Promise<{ contracts: ReferenceContract[]; notes: string[] }>` — per ref: load entity (slugs), its `metadata.schemaVersions[format]` entry whose `entityVersion` = EntityVersion.sequence for `version`, status published/deployed; freeze it (no nested refs: transitive refs are already in the root resolution); skip with note when missing.

- [ ] Integration test: preview of a published avro entity with a published reference → plan files include level files, ref contract, `.superschema/<schema>.tsp`.
- [ ] Fail → implement → pass. Commit.

### Task 7: Events + codegen

**Files:** Modify `event-deployment-artifact.ts`, `src/lib/repository-layout/event.ts`, `src/lib/codegen/plan.ts`, `plan-manifest.ts`, `deployment-workflow.service.ts:391-400`; Tests `tests/unit/lib/codegen/plan.test.ts`, new `tests/unit/lib/repository-layout/event.test.ts`.

**Interfaces — Produces:**
- Event schema = `kebabName(event.name)`.
- `annotateEventPayloads(yaml: string, pins: Record<string /*message key*/, string /*positional path*/>): string`
- `eventExamplesFile(document: EventDocument): string | undefined` — `{ <messageKey>: [{name?, summary?, headers?, payload?}] }`, undefined when no examples.
- Event bundle files: `generated/<slug>.event.yaml` (primary), `<slug>.example.yaml` when examples, layout.logical `.superschema/<slug>.superschema.yaml` (sourceDocument YAML).
- Codegen: `CODEGEN_DIR` replaced by `generatedLanguageDir(entry.language, role)`; manifest stays `.superschema/codegen.manifest.json`; input `bundle.files.find(f => f.path === bundle.primaryFile)`.
- `eventAuthoring.singleChannel` — tenant setting read at preview; >1 channel → `asError("This tenant allows one channel per event; …")`.

- [ ] Tests: annotate adds key to each `components.messages.<key>`; examples file shape; codegen files under `<root>/generated/java/`.
- [ ] Fail → implement → pass. Commit.

### Task 8: GitOps storage + artifact targets

**Files:** `src/lib/gitops/canonical.ts`, `contracts.ts`, `src/services/gitops/content-store.ts`, `delivery.ts`, `workspace.ts`, `scripts/verify-gitops-validator.mjs`, rebuild `.github/actions/gitops-validate/validate.cjs`; Tests `tests/unit/lib/gitops/canonical.test.ts`, `tests/integration/db/gitops-storage-pglite.test.ts`.

- `canonicalPath(base, d)`: Tenant `<base>/<t>/.superschema/<t>.superschema.yaml`; Domain `<base>/<t>/<d>/.superschema/<d>.superschema.yaml`; Product `…/<p>/.superschema/<p>.superschema.yaml`; Entity/Event `…/<p>/<slug>/<ver>/.superschema/<slug>.superschema.yaml`; other kinds `sharedTypePath`. Requires `scope.tenantSlug`.
- Discovery accepts only `*.superschema.yaml` under `.superschema/`.
- CODEOWNERS: owner dir = level dir (strip `.superschema/…`).
- Workspace prefix: `<t>/<d>/<p>/`.
- `basePath` default `schemas`; artifact target `pathTemplate` default `{tenant}/{domain}/{product}/{object}/{version}`; artifact outputs renamed via layout (event → `generated/<slug>.event.yaml`, entity primary → payload name), provenance → `.superschema/provenance.json`.

- [ ] Tests updated to new paths; round trip (write → read → same documents).
- [ ] Fail → implement → pass. Commit.

### Task 9: ESC adapter, UI grouping, docs

**Files:** `scripts/prepare-event-contract.py`, `adapters.ts:36-40`, `src/lib/deployments/file-groups.ts`, `deployment-workflow.service.ts:369,443`, `docs/gitops-storage.md`, spec.

- Adapter: write `plan.files` into the checkout instead of scaffolding; run validate / evolution / product-manifest; allow events and `gitRoot`.
- `groupPlanFiles`: groups Hierarchy (level files) · Schema (version payload/example) · Generated · Logical (`.superschema/`) · References.
- Docs updated.

- [ ] Tests: `file-groups.test.ts` new groups. Commit.

### Task 10: End-to-end verification

- [ ] `npx tsc --noEmit`, `npx eslint` on changed files, `npx vitest run` full unit + integration suites → all pass.
- [ ] Scripted E2E: seed PGlite, publish entity with reference + event, run `previewDeployment` against a fake GitHub client, assert full tree equals golden; GitOps write/read round trip.
