# Publish Is Deploy (Plan 1: foundations + events) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An event's Publish creates the version and delivers it to the first environment of the default workflow; the header shows
the next version, what the first environment has, and every environment's version in a menu.

**Architecture:** A new `EnvironmentDeployment` table is the single "version on environment" record, written by deliveries
(registry success, Git PR merge) and by manual recording. A resolver picks the default workflow (product, else tenant). A publish
status service computes the header state without compiling; `publishAndDeployEvent` chains the existing `publishEvent`,
`previewDeployment` and `queueDeployment`.

**Tech Stack:** Next.js 15 app router, TypeScript, Prisma (PostgreSQL / PGlite), Vitest + Testing Library, shadcn/base-ui.

**Spec:** `docs/superpowers/specs/2026-11-26-publish-is-deploy-design.md` (read it first; "Settled after the builder check" holds
the rules this plan implements). Plan 2 (entities + pins + GitOps environment records) follows separately.

## Global Constraints

- Beta: no compatibility shims; migrate `event_deployment_records` rows into the new table and drop the old table.
- Author migrations against PostgreSQL (`npm run db:migrate`); PGlite applies them in-process (`src/lib/pglite-migrate.ts`).
  Never edit an applied migration (PGlite checksum guard).
- Production environments take released versions only (`isProductionEnvironment`, `snapshotInProductionMessage`).
- Default workflow resolution: product default (`isDefault`, active, `entityId` null) → tenant default (`productId` and `entityId`
  null, `isDefault`, active) → none. First environment = that workflow's `environment`.
- A Git delivery counts when its PR merges; a registry (any non-Git method) delivery counts when the run SUCCEEDS.
- Labels shown on the button drop the `_snapshot` suffix ("1.1.0").
- Exact UI copy (from the spec's table): "Publish {label}", "dev has {label}" (environment name substituted), "not on {env} yet",
  "Publishing {label}", "PR #{n} open", "Up to date", "Set up deployment", "needed to publish", "save first", "{n} problems",
  "couldn't check PR status", "Deployed versions · {workflow name}", "Stop waiting", "● Unpublished changes".
- Run the real checks: `npx tsc --noEmit -p .`, `npx vitest run <paths>`, `npx eslint <paths>`.

## Review Focus

1. A PR merges while no deployment worker runs (local dev) → opening the event page records it and the header shows the new
   version (test in Task 3: `refreshSubjectPullRequests` writes the record).
2. PR status check fails (expired token, revoked connection) → the run stays open, the error and time are stored, other runs in
   the batch are still checked (test in Task 3).
3. Publish clicked twice → one version and one run; the second call returns `PUBLISH_PENDING` (test in Task 5).
4. Delivery refused after the version was created → the version is kept and the next Publish delivers it without creating
   another version (test in Task 5).
5. Product default inactive while a tenant default exists → the tenant default is used; product default active → it wins
   (test in Task 2).

---

### Task 0: Branch

- [ ] **Step 1:** The working tree on `main` holds uncommitted work from earlier sessions. Ask the user whether to commit it
  first. Then `git switch -c feat/publish-is-deploy` (in place, so this work builds on it). Do not stash or discard anything.

### Task 1: Data — `EnvironmentDeployment`, run version link, tenant default workflow

**Files:**
- Modify: `prisma/schema.prisma` (models `EnvironmentDeployment` new, `DeploymentRun`, `DeploymentWorkflow`, `EntityVersion`,
  `EventSpecVersion`, `Entity`, `EventSpec`, `Tenant`; remove `EventDeploymentRecord`)
- Create: `prisma/migrations/20261127100000_environment_deployments/migration.sql`
- Modify: `src/services/events/event-deployment-records.service.ts`, `src/services/production-use.service.ts`,
  `src/services/deployment-workflow.service.ts:125-130` (the `recorded` list), `src/lib/gitops/mode.ts:237-246`
- Test: `tests/integration/db/environment-deployments-pglite.test.ts`

**Interfaces:**
- Produces model `EnvironmentDeployment` (table `environment_deployments`): `id`, `tenantId`, `entityId?`, `eventSpecId?`,
  `environment`, `entityVersionId?`, `eventSpecVersionId?`, `source` (`"RUN" | "MANUAL"`, string column), `runId?`,
  `recordedBy`, `recordedAt @default(now())`. Unique `(entityId, environment)` and `(eventSpecId, environment)` (two partial
  unique indexes in SQL, `WHERE ... IS NOT NULL`). CHECK exactly one of `entityId` / `eventSpecId`; CHECK the version column
  matches the subject. Cascades: subject and version `onDelete: Cascade`; run `SetNull`.
- `DeploymentRun` gains `entityVersionId String?`, `eventSpecVersionId String?`, `prState String?` (`open|merged|closed`),
  `prCheckedAt DateTime?`, `prCheckError String?`; index `(method, prState)`.
- `DeploymentWorkflow`: owner CHECK becomes "not both `entityId` and `productId`"; new partial unique index
  `deployment_workflows_one_default_per_tenant ON ("tenantId") WHERE "isDefault" AND "productId" IS NULL AND "entityId" IS NULL`.
- Migration copies every `event_deployment_records` row as `source = 'MANUAL'` (tenantId from the event), then drops the table.

- [ ] **Step 1: Write the failing integration test** (`createPgliteDb` helper as in `tests/integration/db/event-lifecycle-compat-pglite.test.ts`):
  - `it("keeps one row per subject and environment, refuses a row with both or neither subject")`
  - `it("allows one tenant default workflow without product or entity, and refuses a second")`
  - `it("deletes the rows with their event, and nulls runId when the run goes")`
- [ ] **Step 2:** Run `npx vitest run tests/integration/db/environment-deployments-pglite.test.ts` → FAIL (model missing).
- [ ] **Step 3:** Edit the schema, write the migration SQL by hand (copy, drop, indexes, CHECKs), `npx prisma generate`.
- [ ] **Step 4:** Point the three readers/writers at `environmentDeployment` (event records keep their behaviour: upsert on
  `(eventSpecId, environment)` with `source: "MANUAL"`; production-use reads `eventSpecVersionId` rows in production
  environments). Remove the `eventDeploymentRecord` entry in `mode.ts`.
- [ ] **Step 5:** Run the new test plus `tests/integration/db/event-lifecycle-compat-pglite.test.ts`,
  `tests/unit/services` → PASS; `npx tsc --noEmit -p .` clean.
- [ ] **Step 6:** Commit `feat(deployments): environment deployments table and tenant default workflow`.

### Task 2: Default workflow resolver + tenant default workflow settings

**Files:**
- Create: `src/services/deployments/default-workflow.ts`
- Modify: `src/services/deployment-workflow.service.ts` (`workflowWhere`: also match tenant workflows `{ productId: null,
  entityId: null }`; new `saveTenantDeploymentWorkflow`), `src/app/(dashboard)/deployments/settings-actions.ts`
  (`saveTenantDeploymentWorkflowAction`), `src/components/custom/deployments/ProductDeploymentWorkflows.tsx` (owner prop),
  `src/components/custom/deployments/TenantDeploymentSettings.tsx` (new view `"workflows"`), create
  `src/app/(dashboard)/admin/workflows/default/page.tsx`
- Test: `tests/integration/db/default-workflow-pglite.test.ts`, `tests/unit/components/product-deployment-workflows.test.tsx`

**Interfaces:**
- Produces `export type PublishSubject = { kind: "event"; id: string; productId: string } | { kind: "entity"; id: string }`
  (in `src/lib/publish/status.ts`, Task 4 owns the file; create it here with this type only).
- Produces `resolveDefaultWorkflow(db: Db, subject: PublishSubject): Promise<DefaultWorkflow | null>` where
  `DefaultWorkflow = { id: string; name: string; environment: string; method: string; source: "product" | "tenant";
  environments: string[] }`. `environments` = GitOps stages for that workflow when `gitOpsWorkflowPolicy` applies, else the
  tenant's `deploymentEnvironments`.
- Produces `saveTenantDeploymentWorkflow(tenantId: string, raw: unknown, ctx: ServiceContext)` with the same input schema and
  default-replacement rules as `saveProductDeploymentWorkflow` (clears the previous tenant default in the transaction).
- `ProductDeploymentWorkflows` takes `owner: { kind: "product"; productId: string } | { kind: "tenant" }` instead of `productId`.

- [ ] **Step 1: Failing tests:**
  - `it("uses the product default")`, `it("falls back to the tenant default when the product has none or it is inactive")`,
    `it("returns null when neither exists")`, `it("uses the tenant default for a tenant-level entity")`,
    `it("lists GitOps stages as environments for a GitOps-managed workflow, else the tenant environments")`
  - `it("saving a tenant default replaces the previous one")`
  - component: `it("offers 'Default workflow' for a tenant workflow and saves through the tenant action")`
- [ ] **Step 2:** Run them → FAIL.
- [ ] **Step 3:** Implement resolver, service, action (`deploy.configure` permission as the product variant uses), owner prop,
  page "Default workflow" under Settings › Workflows (nav entry beside Environments).
- [ ] **Step 4:** Run → PASS; existing `tests/unit/components/*deployment*` still PASS.
- [ ] **Step 5:** Commit `feat(deployments): tenant default workflow and default workflow resolver`.

### Task 3: Deliveries write `EnvironmentDeployment`; PR merge confirmation

**Files:**
- Create: `src/services/deployments/environment-deployments.ts`, `src/services/deployments/pr-confirmation.ts`
- Modify: `src/services/deployment-workflow.service.ts` (`previewDeployment` run create; `processDeploymentRun` final transaction;
  `processDueDeployments`)
- Test: `tests/integration/db/pr-confirmation-pglite.test.ts`

**Interfaces:**
- Produces `recordEnvironmentDeployment(tx: Db, input: { tenantId: string; subject: { entityId: string } | { eventSpecId: string };
  environment: string; versionId: string; source: "RUN" | "MANUAL"; runId?: string; userId: string }): Promise<void>` (upsert).
- Produces `confirmPullRequests(limit = 10): Promise<number>` — git runs `status SUCCEEDED, prState "open"`, oldest
  `prCheckedAt` first (nulls first); merged → `prState "merged"` + record (run's environment, its version id, source RUN);
  closed → `prState "closed"`; error → `prCheckError`, `prCheckedAt` set, run stays open. One run's failure never stops the batch.
- Produces `refreshSubjectPullRequests(subject: PublishSubject, ctx: ServiceContext): Promise<void>` — same check for that
  subject's open runs, with `credentialsOf(connection, ctx.userId)`; swallows errors into `prCheckError`.
- `previewDeployment` stores `eventSpecVersionId` (event: version by sequence) or `entityVersionId` (entity: `EntityVersion` with
  `sequence = version.entityVersion`) on the run.
- `processDeploymentRun` on SUCCEEDED: non-git → `recordEnvironmentDeployment` in the same transaction; git with
  `receipt.prNumber` → `prState: "open"`.
- `processDueDeployments` calls `confirmPullRequests(limit)` after delivering due runs; returns delivered + confirmed.
- PR status client: `GitHubClient(url, creds).prStatus(n)` → `{ state: "merged" | "open" | "closed"; url }` (existing).

- [ ] **Step 1: Failing tests** (stub `GitHubClient` with `vi.mock("@/lib/deployments/github")`):
  - `it("records a registry delivery when the run succeeds")`
  - `it("marks a git run open after delivery and records it when the PR merges")`
  - `it("marks a closed PR closed and records nothing")`
  - `it("keeps a run open and stores the error when the status check fails, and still checks the next run")`
  - `it("refreshSubjectPullRequests records a merge for that subject only")`
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS, plus `tests/integration/db/deployment-workflows-pglite.test.ts`, `tests/unit/deployments`.
- [ ] **Step 5:** Commit `feat(deployments): record versions per environment from deliveries and merged PRs`.

### Task 4: Publish status (no compiler) and the button state table

**Files:**
- Modify: `src/lib/publish/status.ts` (client-safe types + pure state function)
- Create: `src/services/publish-status.service.ts`
- Modify: `src/services/events/event-publish.service.ts` (export a compile-free `planEventPublishLabel(db, eventId)` built from
  the first half of `prepare`: snapshot → `validateDocumentRefs` → `gatherPublishFacts` → `planVersionedPublish`)
- Test: `tests/unit/lib/publish/status.test.ts`, `tests/integration/db/publish-status-pglite.test.ts`

**Interfaces:**
- Produces types:
  - `EnvironmentVersion = { environment: string; label: string | null; source: "RUN" | "MANUAL" | null; via: "pr" | "registry" |
    "promoted" | "recorded" | null; prNumber: number | null; at: string | null; first: boolean }`
  - `PendingDelivery = { runId: string; label: string; prNumber: number | null; prUrl: string | null; checkedAt: string | null;
    checkError: string | null }`
  - `PublishStatus = { workflow: { id: string; name: string; environment: string } | null; setupHref: string;
    nextLabel: string | null; hasChanges: boolean; latestOnFirst: boolean; firstLabel: string | null;
    environments: EnvironmentVersion[]; pending: PendingDelivery | null }`
  - `ButtonState = { kind: "publish" | "redeliver" | "pending" | "upToDate" | "blocked" | "setup"; label: string; sub: string;
    enabled: boolean; href?: string }`
- Produces `publishButtonState(status: PublishStatus, local: { dirty: boolean; saving: boolean; problems: number }): ButtonState`
  implementing the spec's table (order: setup → pending → blocked(local) → publish (hasChanges) → redeliver (!latestOnFirst) →
  upToDate). Sub-labels: "{env} has {label}" or "not on {env} yet"; pending "PR #{n} open · {env} has {label}", with
  "couldn't check PR status" replacing the PR part when `checkError`.
- Produces `getPublishStatus(subject: PublishSubject, ctx: ServiceContext): Promise<PublishStatus>` (events in this plan; an
  entity subject returns workflow/environments/pending with `nextLabel: null` until Plan 2). Calls
  `refreshSubjectPullRequests` first when a pending run exists.
- `setupHref`: product workflows tab (`assetHref(product, { query: { tab: "workflows" } })`), tenant-level →
  `/admin/workflows/default`.

- [ ] **Step 1: Failing unit tests**, one per row of the spec table, e.g.
  `expect(publishButtonState(status({ hasChanges: true, nextLabel: "1.1.0", firstLabel: "1.0.0" }), clean)).toEqual({ kind: "publish", label: "Publish 1.1.0", sub: "dev has 1.0.0", enabled: true })`
  and `expect(publishButtonState(status({ workflow: null }), clean)).toMatchObject({ kind: "setup", label: "Set up deployment", sub: "needed to publish", enabled: true })`.
- [ ] **Step 2: Failing integration test:** `it("reports the next label, the first environment's version and every environment in workflow order without compiling")`
  (assert the renderer stub is never called).
- [ ] **Step 3:** Run → FAIL. **Step 4:** Implement. **Step 5:** Run → PASS.
- [ ] **Step 6:** Commit `feat(publish): publish status and button state`.

### Task 5: Publish = deploy for events

**Files:**
- Create: `src/services/events/event-publish-deploy.service.ts`
- Modify: `src/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions.ts` (new `publishAndDeployEventAction`,
  `getEventPublishStatusAction`, `stopWaitingAction`)
- Test: `tests/integration/db/event-publish-deploy-pglite.test.ts`

**Interfaces:**
- Produces `publishAndDeployEvent(eventId: string, productId: string, input: PublishInput & { title?: string }, ctx: ServiceContext,
  deps?: EmitDeps): Promise<Result<{ version: EventVersionSummary | null; run: RunView | null; deliveryError: string | null }>>`:
  1. `resolveDefaultWorkflow` null → `err({ code: "NO_DEFAULT_WORKFLOW", message: "Set up a default deployment workflow to publish" })`.
  2. An open-PR run for the event on the first environment → `err({ code: "PUBLISH_PENDING", message: "Version {label} is waiting for PR #{n}" })`.
  3. Draft has changes → `publishEvent(...)`; else latest version not on first environment → reuse it (no new version); else
     `err({ code: "NO_CHANGES" })`.
  4. `previewDeployment({ kind: "event", id, productId }, { workflowId, version: sequence, idempotencyKey: randomUUID(),
     variables: title ? { title } : undefined }, ctx)` then `queueDeployment(subject, { runId, planHash }, ctx)`. A thrown
     `DeliveryError` → `ok({ version, run: null, deliveryError: message })`.
- Produces `stopWaiting(subject: PublishSubject, runId: string, ctx): Promise<Result<void>>` — sets `prState "closed"` on that
  open run (requires `deploy.run`).
- Actions return `ActionResult<…>` like the existing event actions.

- [ ] **Step 1: Failing tests** (PGlite; registry connection stub + git stub as in `deployment-workflows-pglite.test.ts`):
  - `it("refuses with NO_DEFAULT_WORKFLOW when no default workflow exists")`
  - `it("creates the snapshot and queues delivery to the default workflow's environment")`
  - `it("returns PUBLISH_PENDING on a second publish while the PR is open")`
  - `it("keeps the version when delivery is refused, and delivers that version on the next publish without a new one")`
  - `it("stopWaiting closes the pending run so publishing works again")`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(events): publish delivers to the default workflow`.

### Task 6: Event header — split Publish button, environment menu, icon actions

**Files:**
- Create: `src/components/custom/publish/PublishSplitButton.tsx`, `src/components/custom/publish/DeployedVersionsMenu.tsx`
- Modify: `src/features/events/event-page/EventPage.tsx` (header 243-305: icons with tooltips for lifecycle/code/more, remove
  version + Draft badges, add "● Unpublished changes" chip, replace `PublishVersionButton`), `src/features/events/shared/EventLifecycle.tsx`
  (icon-only trigger, tooltip "Deprecate" / "Lifecycle"), `src/features/events/event-page/load-event-page.ts` (initial
  `publishStatus`), `src/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/components/PublishEntityDialog.tsx`
  (optional `deliversTo?: { workflow: string; environment: string }` line + optional PR title input `onTitleChange`)
- Delete: `src/features/events/shared/PublishVersionButton.tsx` once unused (entity page does not use it — verify with grep)
- Test: `tests/unit/components/publish/publish-split-button.test.tsx`, update `tests/unit/components/events/event-page*.test.tsx`

**Interfaces:**
- `PublishSplitButton({ state: ButtonState; status: PublishStatus; onPublish: () => void; onStopWaiting: () => void; testId: string })`
  — main part renders `state.label` / `state.sub`; `kind "setup"` renders a link to `state.href`; `kind "pending"` renders the
  PR link and "Stop waiting"; caret opens `DeployedVersionsMenu`.
- `DeployedVersionsMenu({ status: PublishStatus })` — heading "Deployed versions · {workflow.name}", one row per
  `status.environments` (dot, environment, label or "—", "PR #n merged" / "registered" / "promoted" / "recorded", relative age),
  first environment marked, footer link "Promote from the Deployments tab →" (switches to the deployments tab).
- EventPage refetches `getEventPublishStatusAction` after save, publish and stop-waiting.

- [ ] **Step 1: Failing component tests:** each `ButtonState.kind` renders its label/sub and enabled state; the caret menu
  lists environments in order with the first marked; "Stop waiting" calls the handler; icon buttons have accessible names
  "Deprecate", "Show code panel" / "Hide code panel", "More actions" and tooltips.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement; update the existing event-page tests that read `event-version-badge` /
  `event-draft-badge` / `event-publish` to the new test ids. **Step 4:** Run `tests/unit/components/events tests/unit/components/publish` → PASS.
- [ ] **Step 5:** Commit `feat(events): header with publish split button and deployed versions menu`.

### Task 7: Promotion to production releases; manual records only after the first environment

**Files:**
- Modify: `src/services/deployment-workflow.service.ts` (`previewDeployment` production-snapshot branch), 
  `src/services/events/event-deployment-records.service.ts`, `src/features/events/event-page/VersionsTab.tsx`
- Test: `tests/integration/db/event-promotion-release-pglite.test.ts`, `tests/unit/components/events/versions-tab.test.tsx`

**Interfaces:**
- `previewDeployment` for an event snapshot to a production environment: instead of refusing, when `input.releaseFirst === true`
  (new optional `PreviewSchema` field) call `promoteEvent` and continue with the released sequence; without the flag keep the
  refusal text. The Deployments tab sends `releaseFirst: true` with a confirm ("Promoting to {env} releases v{label}").
- `recordEventDeployment` refuses the first environment of the default workflow: "{env} is recorded by publishing; record later
  environments only".
- `VersionsTab` hides the Release panel when the default workflow's `environments` contain a production environment.

- [ ] **Step 1: Failing tests:** `it("releases the snapshot and delivers the release when promoted to production with releaseFirst")`,
  `it("still refuses a snapshot to production without releaseFirst")`, `it("refuses a manual record on the first environment")`,
  `it("hides Release when the workflow has a production environment")`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(events): promotion to production releases the snapshot`.

### Task 8: Verify and document

- [ ] **Step 1:** `npx tsc --noEmit -p .`, `npx vitest run tests/unit tests/integration/db/*pglite*.test.ts`, eslint on changed files → clean.
- [ ] **Step 2:** Update `docs/deployment-workflows.md` (publish = deploy, tenant default workflow, PR confirmation, worker) and
  `docs/testing/known-defects.md` if a gap remains.
- [ ] **Step 3:** Commit `docs: publish is deploy for events`.
