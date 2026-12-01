# Tenant Tabs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One tab per tenant in Admin › Tenant (with ＋ New tenant), Workflows moved under Tenant, code generation made platform-wide under Emitters.

**Architecture:** Tenant tabs switch the active-tenant cookie through the existing `setActiveTenantAction`, so every tenant page keeps reading
the active tenant. Code generation settings move from `tenants.deploymentCodeGenerators` to a singleton `codegen_config` row read by every
delivery path. Routes move with `git mv`; no redirects.

**Tech Stack:** Next.js App Router (server components + server actions), Prisma (PostgreSQL / PGlite), Vitest + Testing Library, Playwright fixtures.

**Spec:** `docs/superpowers/specs/2026-11-30-tenant-tabs-design.md`

## Global Constraints

- Beta: no compatibility shims, no redirects from `/admin/workflows/*`, no versioned built-ins.
- Migrations are hand-written SQL in `prisma/migrations/<ts>_<name>/migration.sql` (PGlite applies them in-process); run `npm run db:generate` after schema edits.
- Platform-wide codegen permission: `emitter.manage`. Tenant tab visibility: `tenant.admin`. New tenant: capability `tenants` (`tenant.create`).
- User-facing location string for codegen: `Admin › Emitters › Code generation`; route `/admin/emitters/codegen`.
- Workflows routes: `/admin/tenant/workflows/{environments,connections,default,targets,gitops}`.

## Review Focus

- Switching tenant while on `/admin/tenant/workflows/gitops?productId=<old tenant product>` must land on the new tenant's GitOps page without the stale `productId` (Task 4 test).
- A tenant admin (not platform admin) must not see ＋ New tenant and must not be able to save platform codegen settings (Tasks 1, 4 tests).
- Codegen saved once must be what every tenant's workflow picker and plan validation see (Task 1 integration test, tenant B reads tenant-A-saved settings).
- Top-bar switcher label must follow a tenant-tab switch, a tenant creation and a rename (Task 4 test on the event listener).
- Global admin whose active tenant is inactive: the active tenant still appears as a tab (Task 4 service test).

---

### Task 1: Platform-wide code generation storage and services

**Files:**
- Modify: `prisma/schema.prisma` (drop `Tenant.deploymentCodeGenerators` + comment; add `model CodegenConfig`)
- Create: `prisma/migrations/20261130100000_platform_code_generators/migration.sql`
- Modify: `src/lib/codegen/settings.ts` (rename `parseTenantCodegen` → `parseCodegenSettings`, `validateTenantCodegen` → `validateCodegenSettings`)
- Create: `src/services/codegen-settings.service.ts`
- Modify: `src/services/deployment-workflow.service.ts` (remove the three codegen settings functions; all `deploymentCodeGenerators` reads → `loadCodegenSettings()`)
- Modify: `src/services/codegen-packages.service.ts`, `src/services/entity-java-packages.ts`, `src/lib/gitops/mode.ts`, `src/app/(dashboard)/deployments/settings-actions.ts`
- Test: `tests/integration/db/codegen-settings-pglite.test.ts` (new), update `tests/integration/db/deployment-workflows-pglite.test.ts`, `tests/unit/lib/codegen/settings.test.ts`

**Interfaces:**
- Produces:
  - `model CodegenConfig { id String @id; settings Json @default("{}"); updatedBy String?; updatedAt DateTime @updatedAt; @@map("codegen_config") }`, row id `"global"`.
  - `loadCodegenSettings(db?: PrismaClient | Prisma.TransactionClient): Promise<CodeGeneratorSettings>` (missing row → empty settings).
  - `getCodeGeneratorSettings(ctx: ServiceContext): Promise<{ settings; generators: CodegenGeneratorView[] }>`, `installCodeGenerators(ctx)`, `saveCodeGeneratorSettings(raw: unknown, ctx)` — each refuses without `emitter.manage` ("Platform administrator access is required to configure code generation").
  - `getCodeGeneratorSettingsAction()`, `installCodeGeneratorsAction()`, `saveCodeGeneratorSettingsAction(input)` in `src/app/(dashboard)/admin/emitters/codegen/actions.ts` (moved out of `deployments/settings-actions.ts`), guarded by `emitter.manage`.

- [ ] **Step 1: Write the failing integration test** `codegen-settings-pglite.test.ts`:
  - `"a platform administrator's code generation settings apply to every tenant"`: save `{ enabled: { "asyncapi-html": true }, defaults: {}, locked: {} }` as a global admin; `getTenantWorkflowConfiguration("second", ctx)` lists the enabled generator ids that the runner reports available (stub runner as the existing deployment test does).
  - `"a tenant administrator cannot change platform code generation"`: tenant-ADMIN ctx → `saveCodeGeneratorSettings` rejects with the message above; row unchanged.
  - `"the migration keeps the non-empty tenant settings, preferring the system tenant"`: covered by asserting `loadCodegenSettings()` returns `{}`-shaped settings on a fresh DB (migration path verified in Step 4 by running PGlite migrate).
- [ ] **Step 2: Run** `npx vitest run tests/integration/db/codegen-settings-pglite.test.ts` — FAIL (module missing).
- [ ] **Step 3: Implement** schema + migration (create table; `INSERT … SELECT 'global', "deploymentCodeGenerators" FROM tenants ORDER BY ("deploymentCodeGenerators" = '{}'::jsonb), "isSystem" DESC, name LIMIT 1`; `ON CONFLICT DO NOTHING`; drop column), `npm run db:generate`, the service, and the rewiring. `assertCodegenStillEnabled` and `enabledCodeGenerators` take `CodeGeneratorSettings` instead of raw JSON. Remove `"deploymentCodeGenerators"` from `mode.ts` metadata keys (the DB guard function ignores absent keys; no guard rewrite).
- [ ] **Step 4: Run** the new test, `tests/integration/db/deployment-workflows-pglite.test.ts`, `tests/unit/lib/codegen` — PASS. `grep -rn deploymentCodeGenerators src tests prisma/schema.prisma` → no hits.
- [ ] **Step 5: Commit** `feat(codegen): make code generation settings platform-wide`.

### Task 2: Emitters › Code generation

**Files:**
- Create: `src/app/(dashboard)/admin/emitters/layout.tsx`, `src/components/custom/admin/EmittersNav.tsx`, `src/app/(dashboard)/admin/emitters/codegen/page.tsx` (+ `actions.ts` from Task 1)
- Modify: `src/app/(dashboard)/admin/emitters/page.tsx` (header moves to layout), `src/components/custom/deployments/CodeGeneratorSettings.tsx` (import actions from the new file; copy "Platform-wide code generation"), `CodegenPicker.tsx` copy, `EventDeployments.tsx`, `ProductDeploymentWorkflows.tsx` (configureHref → `/admin/emitters/codegen`), comments in `src/lib/codegen/{install,runner,catalog}.ts`, message in `deployment-workflow.service.ts` ("Admin › Emitters › Code generation")
- Delete: `src/app/(dashboard)/admin/workflows/codegen/`
- Test: `tests/unit/components/emitters-nav.test.tsx` (new), update `codegen-picker.test.tsx`, `code-generator-settings.test.tsx`

**Interfaces:**
- Produces: `EmittersNav()` — `nav aria-label="Emitter settings"` with links `Emitters → /admin/emitters` (active only on exact path) and `Code generation → /admin/emitters/codegen`.
- `configureHref` is shown only to platform admins: `canConfigure` for codegen = `emitter.manage` in the delivery payloads (`canConfigureCodegen: boolean` added next to `codeGenerators`).

- [ ] **Step 1: Failing tests** — `emitters-nav.test.tsx` `"links both emitter sections and marks the current one"` (pathname `/admin/emitters/codegen` → Code generation `aria-current="page"`, Emitters not); `codegen-picker.test.tsx` expects href `/admin/emitters/codegen`.
- [ ] **Step 2: Run** them — FAIL.
- [ ] **Step 3: Implement** files above; codegen page awaits `requirePageAccess()` and renders `<CodeGeneratorSettings />`.
- [ ] **Step 4: Run** `npx vitest run tests/unit/components` — PASS.
- [ ] **Step 5: Commit** `feat(admin): move code generation under Emitters`.

### Task 3: Workflows under Tenant

**Files:**
- Move: `src/app/(dashboard)/admin/workflows/{layout,page}.tsx` and `{connections,default,environments,gitops,targets}/` → `src/app/(dashboard)/admin/tenant/workflows/`
- Modify: `WorkflowsNav.tsx` (5 sections, new hrefs, `xl:grid-cols-5`), `AdminShell.tsx` (drop workflows tab), `src/lib/access/capabilities.ts` (drop `workflows`; update `tenants` comment), every `/admin/workflows` reference listed by `grep -rn "/admin/workflows" src tests scripts` (dashboard layout banner, gitops page/actions, settings/deployments + settings/storage pages/actions, publish-status, gitops/settings, MarkAsDeployedDialog, ProductDeploymentWorkflows, GitOpsWorkspace, DeploymentWorkflowsTab, EventDeployments), `tests/e2e/fixtures/routes.ts`
- Test: update `workflows-nav.test.tsx`, `admin-shell.test.tsx`, `deployment-workflows-tab.test.tsx`, capabilities tests

**Interfaces:**
- Produces: `WORKFLOW_SECTIONS` hrefs under `/admin/tenant/workflows/`. `tabOfPath("/admin/tenant/workflows/gitops") === "tenant"`.

- [ ] **Step 1: Update tests first** — workflows-nav: 5 links, `/admin/tenant/workflows/default`, no Code generation; admin-shell: `tabOfPath("/admin/tenant/workflows/gitops")` → `"tenant"`, no `admin-tab-workflows`; deployment tab link `/admin/tenant/workflows/connections`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** the move and reference updates.
- [ ] **Step 4: Run** `npx vitest run tests/unit` and `grep -rn "/admin/workflows" src tests scripts` → only none. PASS.
- [ ] **Step 5: Commit** `refactor(admin): move Workflows under Tenant`.

### Task 4: Tenant tabs and ＋ New tenant

**Files:**
- Create: `src/components/custom/admin/NewTenantDialog.tsx` (extracted), `src/components/custom/admin/TenantTabs.tsx`, `src/lib/tenant-events.ts`
- Modify: `TenantShell.tsx` (header + tenant tabs + sections incl. Workflows), `src/app/(dashboard)/admin/tenant/layout.tsx`, `src/services/tenant-details.service.ts` (`loadTenantTabs`), `src/services/tenant-storage.service.ts` (`newTenantOptions`; drop `canCreateTenant`), `TenantStorageSettings.tsx` (remove New tenant button/dialog; export `TextField`), `TenantSwitcher.tsx` (listen to event), `TenantDetailsSettings.tsx` (announce after save), `tests/fixtures/tenant-storage-preview/fixture.ts`
- Test: `tests/unit/components/tenant-shell.test.tsx` (new), `tests/integration/db/tenant-tabs-pglite.test.ts` (new), update `tenant-storage-settings.test.tsx`

**Interfaces:**
- Consumes: `setActiveTenantAction(tenantId)`, `createTenantStorageAction(input)` (unchanged), `accessibleTenants(principal)`.
- Produces:
  - `type TenantTab = { id: string; name: string; slug: string; description: string }`
  - `loadTenantTabs(principal: Principal, activeTenantId: string): Promise<{ tenants: TenantTab[]; active: TenantTab }>` — accessible tenants filtered by `tenant.admin`, active appended if missing.
  - `type NewTenantOptions = { database: string; appConfigured: boolean; defaults: { branch: string; basePath: string; stages: TenantGitProfile["stages"] } }`; `newTenantOptions(ctx): Promise<NewTenantOptions>` (requires `platform.admin`).
  - `TenantShell({ tenants, active, newTenant: NewTenantOptions | null, children })`.
  - `TENANTS_CHANGED_EVENT = "superschema:tenants-changed"`, `announceTenantsChanged(): void`.

- [ ] **Step 1: Failing tests**
  - `tenant-shell.test.tsx`: `"shows one tab per tenant and the active tenant's name, slug and description"`; `"switching a tenant tab sets the active tenant, announces it and reloads the section without its query"` (mock `setActiveTenantAction` → `{success:true}`, pathname `/admin/tenant/workflows/gitops`, expect `router.replace("/admin/tenant/workflows/gitops")`, `router.refresh`, event dispatched); `"offers New tenant only when allowed"` (`newTenant=null` → no button); `"marks Workflows active on a workflow sub-page"`.
  - `tenant-tabs-pglite.test.ts`: `"lists only tenants the viewer administers"` (VIEWER in tenant B → B absent); `"a platform administrator sees every active tenant, plus an inactive active tenant"`.
- [ ] **Step 2: Run** them — FAIL.
- [ ] **Step 3: Implement.** Tenant tab row: `nav aria-label="Tenants"`, `overflow-x-auto`, buttons with `aria-current="true"` on the active one, `data-testid="tenant-tab"`; New tenant button `data-testid="tenant-tab-new"`. After creation: `announceTenantsChanged()`, `router.push("/admin/tenant/details")`, `router.refresh()`. Empty description copy: "No description yet. Add one in Details."
- [ ] **Step 4: Run** `npx vitest run tests/unit/components tests/integration/db/tenant-tabs-pglite.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(admin): tenant tabs with New tenant`.

### Task 5: Docs and end-to-end verification

**Files:** `docs/code-generation.md`, `docs/deployment-workflows.md`, `docs/gitops-storage.md`, `docs/testing/e2e-coverage-matrix.md` (paths and locations only).

- [ ] **Step 1:** Update docs to the new locations.
- [ ] **Step 2:** `npx tsc --noEmit`, `npm run lint`, `npx vitest run` — no new failures vs. `main` baseline.
- [ ] **Step 3:** Start the dev server; as the seeded platform admin load `/admin/tenant/details`, create a tenant, switch tabs, open `/admin/tenant/workflows/environments` and `/admin/emitters/codegen`; confirm the switcher label follows.
- [ ] **Step 4: Commit** `docs: tenant tabs and platform code generation locations`.
