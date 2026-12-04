# Configuration in Git Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Git-mode tenants keep every user-entered setting in their repository (`<level>/.config/*.yaml`, identity in level files), edited through draft → PR → merge → sync, with the database as a projection.

**Architecture:** Two new pure modules parse repository files into today's in-memory shapes: `level-documents.ts` turns `<slug>.<level>.yaml` into the existing Tenant/Domain/Product `CanonicalDocument`s (so `rebuildProjection` is unchanged for them), and `config-files.ts` turns `.config/*.yaml` into typed `ConfigFile`s. One read filter, `isSourcePath`, replaces `isCanonicalPath` at every reader. Synchronization stores config files in a new `GitConfigDocument` table and projects them with a new `projectConfiguration`. Change sets gain tenant scope and a config item type; every config service saves a draft instead of a row in Git mode. Secrets move to a tenant secret store referenced by name.

**Tech Stack:** TypeScript, Next.js app router, Prisma (PostgreSQL / PGlite), zod, `yaml`, vitest.

**Spec:** `docs/superpowers/specs/2026-12-03-gitops-config-in-git-design.md`

## Global Constraints

- Beta, no compatibility: no dual read of old paths, no upgrade command, no shims. Old `<level dir>/.superschema/<slug>.superschema.yaml` and `<root>/environments/**` are reported as index errors, never read.
- Config file envelope: `apiVersion: superschema.io/v1`, `kind` ∈ `Environments | Connections | Workflows | Governance | Attributes | Dictionary | Webhooks | ProductWorkflow`. Keys sorted on write (reuse `stable()` from `src/lib/gitops/canonical.ts`).
- File names inside `.config/`: `environments.yaml`, `connections.yaml`, `workflows.yaml`, `governance.yaml`, `attributes.yaml`, `dictionary.yaml`, `webhooks.yaml` (tenant); `workflow.yaml` (product). No `.config/` at domain level. Any other file under `.config/` is an index error.
- Overrides: install default → tenant → product; entries keyed by name replace whole; lists replace whole.
- Secrets never in Git: config bodies carry only `credentialRef` / `secretRef`. Values stored with `sealSecret(…, "TenantSecret.value")`.
- Migrations: one new folder `prisma/migrations/20261204100000_config_in_git/`. Author with `npm run db:migrate -- --name config_in_git` against PostgreSQL when available; otherwise hand-write the SQL in that folder. PGlite applies it via `applyPgliteMigrations`.
- No new npm dependencies.
- After any change to `scripts/gitops-validate.ts` or what it imports, run `npm run gitops:build-validator` and commit `.github/actions/gitops-validate/validate.cjs`.
- CI is known broken (`docs/testing/ci-status.md`); verification is local `npx vitest run <path>` plus `npx tsc --noEmit`.
- Users, roles, invitations: untouched.

## Review Focus

1. A user pastes a token into a connection's `config` (or a webhook body) → the file must be rejected as `Config files must not contain secret values (<json path>); use credentialRef`. Test in Task 3.
2. A `credentialRef` with no stored secret → merge and sync succeed with a tenant warning; a deployment on that connection fails with `Secret "<name>" is not set for this tenant`. Tests in Tasks 6 and 7.
3. Renaming a connection that past runs reference → the old row is deactivated (`active=false`), its runs still load, the new name gets a new row. Test in Task 7.
4. Hand-edited invalid YAML in `.config/connections.yaml` merged in GitHub → index error on that path, previous projection still served, other config files still projected. Test in Task 7.
5. A tenant draft and a product draft both touching `cards.product.yaml` (or the same config file) → the second submit reports `OUT_OF_DATE` exactly as two product drafts do. Test in Task 8.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/lib/gitops/level-documents.ts` (new) | Level file path recognition, level file ⇄ Tenant/Domain/Product `CanonicalDocument` |
| `src/lib/gitops/config-files.ts` (new) | Config kinds, paths, zod body schemas, parse/serialize, secret-value guard |
| `src/lib/gitops/config-validate.ts` (new) | Cross-file checks over a full set of config files + documents |
| `src/lib/gitops/config-projection.ts` (new) | `ConfigFile[]` → database rows inside the projection transaction |
| `src/lib/gitops/source-files.ts` (new) | `isSourcePath`, `readSourceFiles` — the single entry point readers use |
| `src/services/tenant-secret.service.ts` (new) | Tenant secret store CRUD and `resolveTenantSecret` |
| `src/services/gitops/config-drafts.ts` (new) | `saveConfigDraft` — the one function config services call in Git mode |
| `src/services/gitops/config-export.ts` (new) | Bootstrap export of current DB configuration into files, secret move |
| `src/components/gitops/ConfigDraftNotice.tsx` (new) | Draft/PR state banner shown on config screens |
| `src/app/(dashboard)/admin/tenant/secrets/page.tsx` (new) | Secrets screen |
| Modified | `canonical.ts`, `contracts.ts`, `paths.ts`, `level-files.ts`, `projection.ts`, `mode.ts`, `sync.ts`, `content-store.ts`, `delivery.ts`, `settings.ts`, `scripts/gitops-validate.ts`, config services, `prisma/schema.prisma`, `secret-box.ts`, docs |

---

### Task 1: Hierarchy identity in level files (pure)

**Files:**
- Create: `src/lib/gitops/level-documents.ts`
- Modify: `src/lib/repository-layout/level-files.ts:30-50` (managed keys)
- Test: `tests/unit/lib/gitops/level-documents.test.ts`

**Interfaces:**
- Produces:
  - `isLevelFilePath(base: string, path: string): boolean` — true for `<base>/<t>/<t>.tenant.yaml`, `<base>/<t>/<d>/<d>.domain.yaml`, `<base>/<t>/<d>/<p>/<p>.product.yaml` (file slug must equal its directory).
  - `levelFilePath(base: string, owner: { tenant: string; domain?: string; product?: string }): string`
  - `parseLevelFiles(base: string, files: { path: string; content: string }[]): { documents: { path: string; content: string; document: CanonicalDocument }[]; errors: { path: string; message: string }[] }` — two passes: tenants, then domains (scope from parent tenant's `id`), then products.
  - `renderLevelDocument(d: CanonicalDocument, existing?: string): string` — uses `mergeLevelFile`.
- Level file keys (Super Schema keys, primary): all levels `id`, `name`, `description`, `codeowners` (the document's `owners` array of GitHub handles); Domain adds `policyTemplate`; Product adds `owners` (`team`, `engineeringLead`, `manager`), `tier` (name), `teamEmails`, `compatibilityMode`.
- Product `record` carries `tierName` (not `tierId`); Task 2 resolves it in projection.

- [ ] **Step 1: Write failing tests** in `level-documents.test.ts`:
  - `parses a tenant file into a Tenant document`: input `schemas/acme/acme.tenant.yaml` = `id: t_acme\nname: Acme\n` → `document` equals `{ apiVersion: "superschema.io/v1", kind: "Tenant", id: "t_acme", scope: { tenantId: "t_acme", tenantSlug: "acme" }, owners: [], references: [], spec: { record: { id: "t_acme", name: "Acme", slug: "acme" }, children: {} } }`.
  - `scopes a product from its parent files`: tenant + `payments.domain.yaml` (`id: d_pay`) + `cards.product.yaml` (`id: p_cards`, `tier: TIER_1`, `owners: {team: cards}`, `codeowners: ["@acme/cards"]`) → product scope `{ tenantId: "t_acme", tenantSlug: "acme", domainId: "d_pay", domainSlug: "payments", productId: "p_cards", productSlug: "cards" }`, `owners: ["@acme/cards"]`, `record.tierName === "TIER_1"`, `record.ownerTeam === "cards"`.
  - `reports a level file without id`: error message `Level file needs an id`.
  - `reports a product whose domain file is missing`: error message `Parent level file is missing`.
  - `isLevelFilePath rejects mismatched slug`: `schemas/acme/other.tenant.yaml` → false; `schemas/acme/payments/cards/card/card.yaml` → false.
  - `renderLevelDocument keeps unknown keys`: existing `name: Old\nx-team-note: keep\n` rendered with name `New` → contains `x-team-note: keep` and `name: New` and `id:`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/lib/gitops/level-documents.test.ts` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement.** Add `id` and `codeowners` to `MANAGED_KEYS` and `CONFIG_KEYS` for Tenant/Domain/Product, and `teamEmails`, `compatibilityMode` to Product `MANAGED_KEYS`. Deployment PR rendering never passes `id`/`codeowners`, so `mergeLevelFile` keeps existing values. Write `level-documents.ts` per the interface.
- [ ] **Step 4: Run** same command — Expected: PASS. Also `npx vitest run tests/unit/lib/repository-layout` — Expected: PASS (update any snapshot that lists managed keys).
- [ ] **Step 5: Commit** `feat(gitops): parse hierarchy identity from level files`.

---

### Task 2: Readers use level files; `.superschema/` hierarchy files retired

**Files:**
- Create: `src/lib/gitops/source-files.ts`
- Modify: `src/lib/gitops/canonical.ts:336-363, 394-402, 509-540`, `src/lib/gitops/contracts.ts` (`CanonicalSchema.configuration` removed), `src/lib/repository-layout/paths.ts:113` (delete `levelLogicalPath`), `src/lib/gitops/projection.ts:171-190, 347+` (`tierName` → `tierId`; drop `configuration`), `src/services/gitops/sync.ts:72-80, 240-265`, `src/services/gitops/content-store.ts:201, 347-375, 430-440, 555-570, 690`, `src/services/gitops/delivery.ts:251-256, 370-410`, `scripts/gitops-validate.ts`
- Test: `tests/unit/lib/gitops/canonical.test.ts`, `tests/integration/db/gitops-storage-pglite.test.ts`

**Interfaces:**
- Consumes: Task 1.
- Produces (`source-files.ts`):
  - `isSourcePath(base: string, path: string): boolean` = `isCanonicalPath(path) || isLevelFilePath(base, path) || isConfigPath(base, path)` (Task 3 adds the last; until then it is absent).
  - `readSourceFiles(base: string, files: { path: string; content: string }[], previous?: …, external?: CanonicalDocument[]): { documents; configs: ConfigFile[]; errors }` — splits by path type, runs `parseLevelFiles`, `validateRepository` over canonical + level documents, and (Task 3/4) config parsing and validation.
- `canonicalPath` for Tenant/Domain/Product returns `levelFilePath(...)`. `isCanonicalPath` no longer matches hierarchy files.
- A path matching `<level dir>/.superschema/<level slug>.superschema.yaml` or starting with `<base>/environments/` is an error: `Retired layout file; remove it (hierarchy identity lives in the level file)`.
- CODEOWNERS (`delivery.ts:254`): directory = `dirname(canonicalPath(...))` for level documents.
- `sync.ts:240-265` product-configuration projection is deleted here; Task 7 replaces it.
- `saveProductSettings` (`settings.ts:500-505`) stops writing `document.configuration`; until Task 9 it writes `document.owners` only.

- [ ] **Step 1: Update/add tests** in `canonical.test.ts`: `canonicalPath of a Product is its level file` → `schemas/acme/payments/cards/cards.product.yaml`; `isCanonicalPath ignores level files`; `readSourceFiles reports retired hierarchy file` (path `schemas/acme/.superschema/acme.superschema.yaml` → error above); `readSourceFiles reports <base>/environments files`. In the PGlite test, change the fixture tree to level files with `id` and assert sync projects Tenant/Domain/Product rows with `tierId` resolved from `tierName`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/lib/gitops/canonical.test.ts tests/integration/db/gitops-storage-pglite.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** per interfaces. Replace every `isCanonicalPath(p)` read filter listed above with `isSourcePath(binding.basePath, p)` and every `validateRepository(` reader call with `readSourceFiles(`. Bootstrap (`content-store.ts:347-375`) writes level files via `renderLevelDocument`, passing the existing blob when present.
- [ ] **Step 4: Run** Step 2 command plus `npx vitest run tests/unit/lib/gitops tests/integration/emission/gitops-event-metadata.test.ts` and `npx tsc --noEmit` — Expected: PASS.
- [ ] **Step 5:** `npm run gitops:build-validator`; **Commit** `feat(gitops): hierarchy documents are level files`.

---

### Task 3: Config file model (pure)

**Files:**
- Create: `src/lib/gitops/config-files.ts`
- Modify: `src/lib/gitops/source-files.ts` (add `isConfigPath`, parse configs)
- Test: `tests/unit/lib/gitops/config-files.test.ts`

**Interfaces:**
- Produces:
  - `CONFIG_KINDS`, `type ConfigKind`, `CONFIG_FILE_NAMES: Record<ConfigKind, string>`, `LEVEL_CONFIG_KINDS: { tenant: readonly ConfigKind[]; product: readonly ConfigKind[] }` (values from Global Constraints).
  - `type ConfigOwner = { tenant: string; domain?: string; product?: string }` (slugs).
  - `type ConfigFile<K extends ConfigKind = ConfigKind> = { kind: K; owner: ConfigOwner; path: string; body: ConfigBodies[K] }`.
  - `configPath(base: string, owner: ConfigOwner, kind: ConfigKind): string`.
  - `isConfigPath(base: string, path: string): boolean` — any `*.yaml` directly under a level's `.config/` (so unknown names reach the parser and fail loudly).
  - `parseConfigFile(base: string, path: string, text: string): ConfigFile` — throws `GitOpsError`.
  - `serializeConfigFile(file: Pick<ConfigFile, "kind" | "body">): string`.
- Body top-level keys (inner field names follow today's DB/JSON shapes, spec "Left to the builder"):
  - `Environments`: `environments: { name; details? }[]`
  - `Connections`: `connections: Record<name, { method; config; credentialRef }>`
  - `Workflows`: `workflows: Record<name, { connection; environment; targets: string[]; settings }>`, `default?: name`, `targetMethods?`, `gitDefaults?`
  - `Governance`: `tiers?: Record<name, {…ProductTier display fields}>`, `classifications?: Record<name, {…ClassificationLevel fields}>`, `schemaPolicy?`, `eventAuthoring?`
  - `Attributes`: `attributes: Record<"x-…", {…MetadataAttributeDefinition fields incl. protobufOptionNumber}>`, `reserved: number[]`
  - `Dictionary`: `entries: Record<name, {…FieldDictionaryEntry fields; concept?: string}>`
  - `Webhooks`: `webhooks: Record<name, { url; events: string[]; active; secretRef }>`
  - `ProductWorkflow`: `stages`, `targets`, `workflow?: name`, `workflows?: Record<name, …same as Workflows>`, `repository?: { url; installationId; branch; basePath }` (reuse `StageSchema`, `TargetSchema`).

- [ ] **Step 1: Write failing tests:**
  - `round-trips connections` — serialize then parse equals input; output keys sorted (`apiVersion` first line, `kind` last).
  - `rejects a kind not allowed at its level` — `schemas/acme/payments/cards/.config/connections.yaml` → `connections.yaml is not allowed at product level`.
  - `rejects a domain .config file` — `schemas/acme/payments/.config/workflow.yaml` → `Domains have no .config files`.
  - `rejects an unknown file` — `schemas/acme/.config/conections.yaml` → `Unknown configuration file conections.yaml`.
  - `rejects a kind that does not match the file name` — `kind: Webhooks` in `connections.yaml` → `File connections.yaml must have kind Connections`.
  - `rejects secret values` — connection `config: { password: x }` → `Config files must not contain secret values (connections.kafka-prod.config.password); use credentialRef`. Same for keys `token`, `secret`, `privateKey`, `clientSecret`, `apiKey` (case-insensitive), at any depth.
- [ ] **Step 2: Run** `npx vitest run tests/unit/lib/gitops/config-files.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** per interfaces; wire `isConfigPath` into `isSourcePath` and config parsing into `readSourceFiles` (parse errors become `errors` entries).
- [ ] **Step 4: Run** Step 2 + `npx vitest run tests/unit/lib/gitops` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(gitops): configuration file model`.

---

### Task 4: Cross-file configuration validation

**Files:**
- Create: `src/lib/gitops/config-validate.ts`
- Modify: `src/lib/gitops/source-files.ts`, `scripts/gitops-validate.ts`
- Test: `tests/unit/lib/gitops/config-validate.test.ts`

**Interfaces:**
- Produces: `validateConfiguration(configs: ConfigFile[], documents: CanonicalDocument[], base: ConfigFile[] = []): { path: string; message: string }[]` — `base` is the same tenant's config files on the base branch.
- Rules and exact messages:
  - workflow `connection` exists → `Workflow <w> uses unknown connection <c>`
  - workflow `environment` and product `stages[].name` exist in the tenant's environments (install default list when no file) → `Unknown environment <e>`
  - `Workflows.default` / `ProductWorkflow.workflow` names an existing workflow → `Unknown workflow <w>`
  - dictionary `classification` names a built-in or tenant classification → `Unknown classification <c>`
  - product level file `tier` names a built-in or tenant tier → `Unknown tier <t>` (reported on the level file path)
  - protobuf numbers within 50000–99999, unique across `attributes` + `reserved` → `Protobuf option number <n> is used twice`; every number present in `base` (assigned or reserved) is still present → `Protobuf option number <n> was released; move it to reserved`

- [ ] **Step 1: Write failing tests**, one per rule above, plus `passes a consistent tenant` (all seven files cross-referencing correctly → `[]`).
- [ ] **Step 2: Run** `npx vitest run tests/unit/lib/gitops/config-validate.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement**; call it from `readSourceFiles` (with `previous` mapped to base configs) and make `scripts/gitops-validate.ts` select `isSourcePath` files and print config errors like canonical ones.
- [ ] **Step 4: Run** Step 2 + `npm run gitops:build-validator && npx vitest run tests/unit/lib/gitops` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(gitops): validate configuration across files`.

---

### Task 5: Schema migration

**Files:**
- Modify: `prisma/schema.prisma`, `src/lib/crypto/secret-box.ts:23`
- Create: `prisma/migrations/20261204100000_config_in_git/migration.sql`
- Test: `tests/integration/db/gitops-storage-pglite.test.ts` (migrations apply in `beforeAll` already)

**Interfaces:**
- Produces (Prisma):
  - `GitConfigDocument { id, bindingId, tenantId, productId String?, kind String, path String, blobSha String, content String, commitSha String, body Json }`, `@@unique([bindingId, path])`, map `git_config_documents`.
  - `TenantSecret { id, tenantId, name String, value String /* sealed */, updatedBy String, createdAt, updatedAt }`, `@@unique([tenantId, name])`, map `tenant_secrets`, relation to `Tenant` with cascade.
  - `ChangeSet.productId String?`; new `ChangeSet.scope String @default("PRODUCT")` (`"TENANT" | "PRODUCT"`).
  - `DeploymentConnection.credentials String?`, `DeploymentConnection.credentialRef String?`.
  - `WebhookEndpoint.name String?` with `@@unique([tenantId, name])`, `WebhookEndpoint.secret String?`, `WebhookEndpoint.secretRef String?`.
  - `ProductTier.tenantId String?`, `ClassificationLevel.tenantId String?`; replace `name @unique` with `@@unique([tenantId, name])` on both (`NULL` tenant = built-in).
  - `SecretField` gains `"TenantSecret.value"`.

- [ ] **Step 1:** Edit `schema.prisma`; create the migration (see Global Constraints); `npm run db:generate`.
- [ ] **Step 2: Run** `npx vitest run tests/integration/db/gitops-storage-pglite.test.ts && npx tsc --noEmit` — Expected: PASS after fixing compile errors from now-nullable fields (`credentialsOf`, webhook signing, `ProductTier`/`ClassificationLevel` `findUnique({ where: { name } })` → `findFirst({ where: { name, tenantId: null } })`).
- [ ] **Step 3: Commit** `feat(db): tables and columns for configuration in Git`.

---

### Task 6: Tenant secret store

**Files:**
- Create: `src/services/tenant-secret.service.ts`, `src/app/(dashboard)/admin/tenant/secrets/page.tsx` (+ `actions.ts`)
- Modify: `src/services/deployments/connection-credentials.ts:14-30`, `src/services/webhook.service.ts` (signing), tenant tab list (where tabs for `/admin/tenant/*` are declared)
- Test: `tests/unit/services/tenant-secret.service.test.ts`

**Interfaces:**
- Produces:
  - `listTenantSecrets(tenantId: string, ctx: ServiceContext): Promise<{ name: string; updatedAt: Date; usedBy: string[] }[]>` (never returns values)
  - `setTenantSecret(tenantId: string, name: string, value: string, ctx: ServiceContext): Promise<void>` — requires tenant-admin; `name` matches `^[a-z0-9][a-z0-9-]{0,99}$`; `value` for connections is the JSON the credentials column held.
  - `deleteTenantSecret(tenantId: string, name: string, ctx: ServiceContext): Promise<void>`
  - `resolveTenantSecret(tenantId: string, name: string): Promise<string>` — throws `GitOpsError("Secret \"<name>\" is not set for this tenant", "SECRET_MISSING")`.
- `credentialsOf(row, …)`: when `row.credentialRef` is set, read via `resolveTenantSecret(row.tenantId, row.credentialRef)`; else the sealed column (database-mode tenants). Same pattern for webhook `secretRef`.

- [ ] **Step 1: Write failing tests:** `set then resolve returns the value`; `list never includes values`; `resolve of an unknown name throws SECRET_MISSING with the exact message`; `credentialsOf uses credentialRef when present`; `non-admin cannot set`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/services/tenant-secret.service.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** service, resolution in `credentialsOf`/webhook signing, and the Secrets page (table of name, used by, updated; "Set value" dialog with a password input; values never rendered).
- [ ] **Step 4: Run** Step 2 + `npx vitest run tests/unit/services` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(tenant): secret store referenced by name`.

---

### Task 7: Synchronization stores and projects configuration

**Files:**
- Create: `src/lib/gitops/config-projection.ts`
- Modify: `src/services/gitops/sync.ts:72-200`, `src/lib/gitops/projection.ts` (export the projection-write wrapper if needed)
- Test: `tests/integration/db/gitops-config-projection-pglite.test.ts` (new, harness copied from `gitops-storage-pglite.test.ts:1-40`)

**Interfaces:**
- Consumes: Tasks 3–6.
- Produces: `projectConfiguration(tx: Prisma.TransactionClient, tenantId: string, configs: ConfigFile[], products: Map<string /*slug path t/d/p*/, string /*productId*/>): Promise<{ warnings: string[] }>`.
- Projection rules:
  - Environments → `Tenant.deploymentEnvironments` (names, in order) and `deploymentEnvironmentDetails`; no file → install default `["development","staging","production"]`, `{}`.
  - Connections → `DeploymentConnection` upsert by `(tenantId, name)`: `method`, `config`, `credentialRef`, `credentials = null`, `active = true`, `revision + 1` when changed. Removed names: `active=false` if any `DeploymentRun`/`DeploymentWorkflow` references the row, else delete.
  - Workflows → `DeploymentWorkflow` upsert by `(tenantId, productId null, name)`; product `ProductWorkflow.workflows` by `(productId, name)`; `isDefault` from `default`/`workflow`; same remove rule (referenced by runs or `ProductGitSettings.workflowId`). `targetMethods` → `Tenant.deploymentTargetMethods`; `gitDefaults` → root `TenantGitBinding.workflowDefaults`.
  - ProductWorkflow → `ProductGitSettings` (`stages`, `targets`, `workflowId`, repository overrides).
  - Governance → tenant-scoped `ProductTier`/`ClassificationLevel` rows (`tenantId` set) upserted by `(tenantId, name)`, unlisted tenant rows deleted when unreferenced; `Tenant.schemaPolicy`, `Tenant.eventAuthoring` (`{}` when absent).
  - Attributes → `MetadataAttributeDefinition` upsert by `(tenantId, key)` including `protobufOptionNumber`; removed keys deleted (stored values keep their key; same as today's delete).
  - Dictionary → `FieldDictionaryEntry` upsert by `(tenantId, name)`; `concept` resolves to `BusinessConcept.id` by name.
  - Webhooks → `WebhookEndpoint` upsert by `(tenantId, name)`; `secret = null`, `secretRef` set.
  - Each `credentialRef`/`secretRef` with no `TenantSecret` row adds warning `Secret "<name>" is not set`.
  - Schema level files `<schema>/<schema>.yaml` `codegen.packages` → `CodegenPackageOverride` upsert by `(entityId | eventSpecId, language)`, unlisted languages deleted. `isSourcePath` (Task 2) gains these files for this purpose; they are not canonical documents.
- **Rebuild projection from Git** (forced sync) re-projects configuration as well; test it with the first test below run through `synchronizeBinding(id, provider, true)`.
- `sync.ts`: read `isSourcePath` files; on success write `GitConfigDocument` rows (delete rows whose path is gone) and call `projectConfiguration` inside the same projection transaction; append warnings to `TenantGitBinding.lastError` with status unchanged. A config file with errors is skipped (its previous `GitConfigDocument.body` is reused for projection) and reported as an `IndexError`.
- Writes go through `withProjectionWrites` (Task 9 adds these models to the guard).

- [ ] **Step 1: Write failing tests** (fake provider tree as in the existing PGlite test):
  - `projects all seven tenant files and a product workflow` — assert rows and tenant columns.
  - `renaming a referenced connection deactivates the old row` (Review Focus 3) — seed a run on `kafka-prod`, rename to `kafka-main`; old row `active=false`, run still loads with its connection, new row exists.
  - `missing secret is a warning, not a failure` (Review Focus 2) — `lastSyncStatus` stays success; `lastError` contains `Secret "kafka-prod" is not set`.
  - `invalid connections.yaml keeps the previous projection` (Review Focus 4) — second sync with broken YAML: `IndexError` on that path, connection rows unchanged, an edit to `environments.yaml` in the same commit is projected.
  - `deleting attributes.yaml number without reserving it is an index error`.
- [ ] **Step 2: Run** `npx vitest run tests/integration/db/gitops-config-projection-pglite.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** per interfaces.
- [ ] **Step 4: Run** Step 2 + `npx vitest run tests/integration/db` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(gitops): synchronize configuration files`.

---

### Task 8: Tenant-scoped change sets and config drafts

**Files:**
- Create: `src/services/gitops/config-drafts.ts`
- Modify: `src/services/gitops/content-store.ts:74-97` (`ownedSet`, `openSet`), `:388-545` (`submit`), `:546-636` (`refresh`), `src/services/gitops/workspace.ts` (list tenant change sets)
- Test: `tests/integration/db/gitops-config-drafts-pglite.test.ts`

**Interfaces:**
- Produces:
  - `openSet(scope: { tenantId: string; productId?: string }, ctx: ServiceContext, kind = "EDIT")` — `openKey = ${userId}:${productId ?? "tenant:" + tenantId}:${kind}`; tenant scope requires tenant-admin, product scope keeps `entity.write`.
  - `saveConfigDraft(input: { tenantId: string; productId?: string; kind: ConfigKind; body: unknown | null /* null = delete file */ }, ctx: ServiceContext): Promise<ChangeSet>` — validates with `parseConfigFile` (via serialize→parse), stores a `ChangeSetItem` with `objectKind = "Config:" + kind`, `objectId = productId ?? tenantId`, `path = configPath(...)`, `baseBlobSha` from the binding's current `GitConfigDocument`, `contentOverride = serializeConfigFile(...)`, `document = body`.
  - `saveLevelDraft(document: CanonicalDocument, ctx)` — existing `saveDraft` path, now writing `renderLevelDocument` output to `contentOverride`.
- `submit`: items whose `objectKind` starts with `Config:` skip `validateDocument`/`mayEdit`; content is `contentOverride` (or deletion when `document` is null). The candidate tree passed to `readSourceFiles` includes config files, so Task 4's rules run before a PR opens. Branch: `ss/${cs.productId ?? "tenant-" + tenantSlug}/${cs.id}`. PR title default for tenant scope: `Configuration: <tenant name>`.

- [ ] **Step 1: Write failing tests:**
  - `saving a connection opens a tenant draft` — `ChangeSet.scope === "TENANT"`, `productId === null`, item path `schemas/acme/.config/connections.yaml`.
  - `submit opens a PR containing the config file` — fake provider receives `schemas/acme/.config/connections.yaml` with the serialized body.
  - `submit rejects an invalid cross-reference` — workflow naming unknown connection → `VALIDATION_ERROR` containing `uses unknown connection`.
  - `tenant and product drafts on the same file conflict` (Review Focus 5) — both edit `cards.product.yaml`; merge the first; second `submit` throws `OUT_OF_DATE`.
  - `a non-admin cannot open a tenant draft`.
- [ ] **Step 2: Run** `npx vitest run tests/integration/db/gitops-config-drafts-pglite.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** per interfaces.
- [ ] **Step 4: Run** Step 2 + `npx vitest run tests/integration/db` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(gitops): tenant change sets for configuration`.

---

### Task 9: Config services save drafts in Git mode — deployment settings

**Files:**
- Modify: `src/lib/gitops/mode.ts:19-41`, `src/services/deployment-workflow.service.ts:180-205, 225-460`, `src/services/gitops/settings.ts:447-587`, `src/services/gitops/configuration.ts` (`apply` in Git mode → drafts)
- Test: `tests/unit/services/deployment-config-gitmode.test.ts`

**Interfaces:**
- Consumes: Task 8 `saveConfigDraft`.
- Add to `CONTENT_MODELS`: `DeploymentConnection`, `DeploymentWorkflow`, `ProductGitSettings`, `WebhookEndpoint`, `MetadataAttributeDefinition`, `FieldDictionaryEntry`, `ProductTier`, `ClassificationLevel`. For `Tenant`, guard only the config columns `deploymentEnvironments`, `deploymentEnvironmentDetails`, `deploymentTargetMethods`, `schemaPolicy`, `eventAuthoring` (extend `assertContentWrite`'s args check). `ProductTier`/`ClassificationLevel` writes with `tenantId: null` (built-ins) stay allowed.
- Each save function below, when the tenant is Git mode, reads the current file body from the projection (`GitConfigDocument`, or the open draft item), applies the edit, calls `saveConfigDraft`, and returns `{ draft: ChangeSet }` in place of the row (callers/actions render `ConfigDraftNotice`, Task 11):
  - `saveDeploymentEnvironments` → `Environments`
  - `saveTenantDeploymentConnection` → `Connections` (incoming credential: `setTenantSecret(tenantId, connectionName, value)` immediately, body gets `credentialRef: connectionName`)
  - `saveTenantDeploymentWorkflow`, `saveDeploymentTargetMethods` → `Workflows`
  - `saveProductDeploymentWorkflow`, `saveProductSettings` → `ProductWorkflow`; owners → product level file `codeowners` via `saveLevelDraft`
  - `saveDeploymentConnection(entityId…)`, `saveDeploymentWorkflow(entityId…)` → throw `GitOpsError("Entity-scoped connections and workflows are not available in Git mode; use tenant or product workflows")`
  - `applyGitOpsConfiguration` → drafts for product `workflow.yaml` and tenant `workflows.yaml` instead of row writes when the tenant is already in Git mode.

- [ ] **Step 1: Write failing tests** (Git-mode tenant fixture, `saveConfigDraft` spied): one per bullet asserting the draft kind and body; `direct prisma write to DeploymentConnection in Git mode throws` (`assertContentWrite`); `database-mode tenant still writes rows`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/services/deployment-config-gitmode.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2 + `npx vitest run tests/unit/services tests/unit/lib/gitops` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(deployments): settings save as Git drafts in Git mode`.

---

### Task 10: Config services save drafts in Git mode — governance, attributes, dictionary, webhooks

**Files:**
- Modify: `src/services/metadata-attribute.service.ts:103-300`, `src/services/metadata-pack.service.ts`, `src/services/codegen-packages.service.ts`, `src/services/field-dictionary.service.ts:207-296`, `src/services/webhook.service.ts:120-270`, `src/services/tenant-details.service.ts:152`, `src/services/events/event-authoring.service.ts:40`, readers of tiers/classifications (`src/services/classification-taxonomy.service.ts:101`, `src/services/product.service.ts`)
- Test: `tests/unit/services/governance-config-gitmode.test.ts`

**Interfaces:**
- Same draft pattern as Task 9:
  - `createMetadataAttribute`/`updateMetadataAttribute`/`deleteMetadataAttribute`, metadata pack install → `Attributes`. Create picks `max(assigned ∪ reserved ∪ {49999}) + 1` from the current body (not `takeProtobufOptionNumber`); delete moves the number to `reserved`. Exhausted → existing `optionNumbersExhausted()`.
  - field dictionary create/update/delete → `Dictionary`.
  - webhook create/update/delete → `Webhooks` (name required in Git mode; secret → `setTenantSecret(tenantId, "webhook-" + name, value)`, body `secretRef`).
  - `updateTenantSchemaPolicy`, `saveEventAuthoringConfiguration` → `Governance`.
  - `updateTenantDetails` (name/description) → tenant level file via `saveLevelDraft`.
  - codegen package overrides (`src/services/codegen-packages.service.ts`) → the schema's `<schema>/<schema>.yaml` `codegen.packages` via a change-set item with `contentOverride` from `mergeLevelFile`.
- Readers: `getClassificationLevels(tenantId?: string)` and tier lookups return tenant rows overriding built-ins of the same name (tenant first, then `tenantId: null`).

- [ ] **Step 1: Write failing tests:** one per bullet asserting draft kind/body; `attribute delete reserves its number`; `create after a reserved number skips it`; `classification list prefers the tenant override of a built-in`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/services/governance-config-gitmode.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** Step 2 + `npx vitest run tests/unit/services` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(governance): tenant settings save as Git drafts in Git mode`.

---

### Task 11: Bootstrap exports configuration; settings screens show draft state

**Files:**
- Create: `src/services/gitops/config-export.ts`, `src/components/gitops/ConfigDraftNotice.tsx`
- Modify: `src/services/gitops/content-store.ts:309-387` (`bootstrap`), the pages under `src/app/(dashboard)/admin/tenant/{workflows/*,attributes,dictionaries,events,details}` and their actions
- Test: `tests/integration/db/gitops-config-export-pglite.test.ts`

**Interfaces:**
- Produces:
  - `exportTenantConfiguration(db: Prisma.TransactionClient, tenantId: string, base: string): Promise<{ files: { path: string; content: string }[]; secrets: { name: string; value: string }[] }>` — one file per kind that differs from install defaults; product `workflow.yaml` per product with settings; connection/webhook sealed values decrypted into `secrets` under the connection name / `webhook-<name>`.
  - Bootstrap: writes `secrets` with `setTenantSecret` before opening the PR, adds `files` as change-set items alongside level files and content. Bootstrap becomes tenant-scoped when it includes tenant config (`scope = "TENANT"`).
  - `<ConfigDraftNotice draft={ChangeSet | null} />` — "Saved as a draft. Changes take effect after the pull request merges." with PR link/status; rendered on each config screen when the tenant is Git mode; forms show the draft value when one is open for this user.

- [ ] **Step 1: Write failing tests:** `exports only non-default kinds`; `moves connection credentials into the secret store and writes credentialRef`; `export then sync reproduces the same rows` (round trip through Task 7, row IDs unchanged).
- [ ] **Step 2: Run** `npx vitest run tests/integration/db/gitops-config-export-pglite.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** export, bootstrap wiring, `ConfigDraftNotice` and page wiring.
- [ ] **Step 4: Run** Step 2 + `npx vitest run tests/integration/db && npx tsc --noEmit` — Expected: PASS. Then use the `run` skill: Git-mode tenant, edit a connection on `/admin/tenant/workflows/connections`, confirm the notice and PR link appear and the row is unchanged until merge.
- [ ] **Step 5: Commit** `feat(gitops): bootstrap exports configuration; draft notice on settings`.

---

### Task 12: Documentation

**Files:**
- Modify: `docs/repository-layout.md` (layout block, Level configuration files table gains `id`/`codeowners`/product keys, GitOps storage table, `.config/` section), `docs/gitops-storage.md` (layout block lines 117-127, worked example 160-200, hierarchy manifest prose 131, recovery 399, "DB still required" 99), `CLAUDE.md` only if it names retired paths; Event Schema Central `docs/repository-layout.md` if it mentions `<root>/environments/` (`/Users/jsenjaliya/src/my/event-schema-central`).

- [ ] **Step 1:** Update docs to the spec's layout and database-role table; worked example shows `acme.tenant.yaml` with `id`, a `.config/connections.yaml`, and no `.superschema/<level>.superschema.yaml`.
- [ ] **Step 2:** `grep -rn "superschema.yaml\b.*Tenant\|<root>/environments\|levelLogicalPath" docs src` — Expected: no stale references.
- [ ] **Step 3: Commit** `docs(gitops): configuration lives in Git`.
