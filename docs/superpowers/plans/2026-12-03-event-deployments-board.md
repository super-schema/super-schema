# Event Deployments Board Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split the event page so Publish only delivers to the first environment and Deployments becomes a promotion board whose Git
promotions open one squashed PR carrying only the version's changes from the environment below.

**Architecture:** Environments keep every version that reached them (migration). The board is computed on the client from the
existing deployment workspace by a pure builder. Git promotion is a new service that reads the source PRs' commits from GitHub,
squashes the event's files, relabels `_snapshot` on the first promotion, and stores a PREVIEWED run whose plan the existing
`queueDeployment` → `processDeploymentRun` → `deliverPrepared` path delivers. PR health (checks, mergeability) is read by the existing
PR confirmation job and stored on the run receipt.

**Tech Stack:** Next.js 16 server actions, React 19, Prisma 7 (PGlite + PostgreSQL), GitHub REST via `GitHubClient`, `@dnd-kit/core`
(already a dependency), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-03-event-deployments-board-design.md` (read it with this plan).

## Global Constraints

- Beta: no compatibility shims, no feature flags; remove the Publish tab's promote mode outright.
- Migrations: authored against PostgreSQL (`npm run db:migrate`), applied to PGlite in-process by `src/lib/pglite-migrate.ts`; both
  providers must pass (`docs/database.md`).
- No new npm dependencies. If a lockfile changes anyway, rewrite corporate mirror URLs to registry.npmjs.org before committing.
- Every status chip = colour + icon + word. Never colour alone.
- PR title rule: `<event>: <version> → <environment>` (`generatedGitPrTitle`).
- Tabs follow the four-level hierarchy (`src/components/ui/tabs.tsx` top comment); the board is not a tab row.
- Card label = the label **delivered** to that environment (`RunView.artifactVersionLabel`), never the version row's current label.
- Only a PR merged into the environment's **own** branch puts a version there; a `customBaseBranch` PR is a dead end, never promotable.
- Promotion goes to the **next** environment of the workflow's pipeline only.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Draft edited after publishing, then first promotion.** `promoteEvent` refuses with `DRAFT_NOT_SAVED`; the dialog must show that
   message and open no PR. → Task 7 test `refuses the first promotion when the draft changed since the snapshot`.
2. **Retry after a closed first-promotion PR.** The version row is already released; the retry must relabel from the source runs'
   `_snapshot` label and must not call `promoteEvent` again. → Task 7 test `promotes again after a closed promotion PR without releasing twice`.
3. **Human commits on the dev PR.** A reviewer's commit touching the event's files is included; one touching other paths is skipped
   and listed. → Task 5 test `skips paths the event does not own and lists them`.
4. **Two promoters at once.** A second preview for the same version and target while a promotion PR is open is refused
   ("PR open on staging"). → Task 7 test `refuses a second promotion while one is open on the target`.
5. **GitHub checks read fails (rate limit, missing permission).** The chip falls back to PR state only (🟡 Open), never 🔴.
   → Task 2 test `keeps the PR state when checks cannot be read`.

---

## File Structure

| File | Responsibility |
|---|---|
| `prisma/schema.prisma`, `prisma/migrations/20261204100000_environment_deployments_accumulate/migration.sql` | unique per (subject, environment, version) |
| `src/services/deployments/environment-deployments.ts` | record = upsert by version, no delete of other versions |
| `src/lib/deployments/github.ts` | `prHealth`, `pullCommits`, `commitFiles`, `fileAt` |
| `src/lib/deployments/contracts.ts` | receipt health fields, `PreparedPlan.promotion`, `RunView.actorName` |
| `src/services/deployments/pr-confirmation.ts` | store health on receipt, record late merges |
| `src/lib/deployments/delivery-status.ts` | run → chip (tone, icon, word) |
| `src/components/custom/deployments/DeliveryStatusChip.tsx` | renders a chip |
| `src/lib/deployments/promotion-board.ts` | workspace → columns/cards/promotable |
| `src/lib/deployments/promotion-squash.ts` | pick files, relabel, hot-patch detection (pure) |
| `src/services/deployments/promotion.service.ts` | sources, preview, confirm for Git promotion |
| `src/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-deployment-actions.ts` | promotion actions |
| `src/features/events/event-page/EventDeployments.tsx` | Publish tab: first environment only |
| `src/features/events/event-page/deployments-board/*` | board, card, promotion dialog, drawer, compare |
| `src/features/events/event-page/EventPage.tsx` | Deployments tab renders the board |

---

### Task 1: Environments accumulate

**Files:**
- Modify: `prisma/schema.prisma` (model `EnvironmentDeployment`, ~L1161-1162)
- Create: `prisma/migrations/20261204100000_environment_deployments_accumulate/migration.sql`
- Modify: `src/services/deployments/environment-deployments.ts:18-25`
- Modify: `src/services/deployments/pr-confirmation.ts:49-58` (drop the `newer` guard)
- Modify: `src/services/deployment-workflow.service.ts:132` (order `recorded` newest version first)
- Modify: `src/services/publish-status.service.ts:48-52` (`rowOf` = highest sequence for the environment)
- Test: `tests/integration/db/environment-deployments-pglite.test.ts`, `tests/integration/db/pr-confirmation-pglite.test.ts`

**Interfaces:**
- Produces: `recordEnvironmentDeployment(tx, input)` unchanged signature; now replaces only the row with the same
  (subject, environment, version). "Newest per environment" everywhere = highest version `sequence`.

- [ ] **Step 1: Rewrite the uniqueness test**

Replace `keeps one row per subject and environment…` with:

```ts
it("keeps one row per subject, environment and version", async () => {
  await record({ eventSpecId: "event", eventSpecVersionId: versionId });
  await record({ eventSpecId: "event", eventSpecVersionId: otherVersionId });            // same env, other version: allowed
  await expect(record({ eventSpecId: "event", eventSpecVersionId: versionId })).rejects.toThrow(); // duplicate
  await expect(record({})).rejects.toThrow();
});
it("recording a version again replaces only its own row", async () => {
  await recordEnvironmentDeployment(db, { tenantId: "tenant", subject: { eventSpecId: "event" }, environment: "development", versionId, source: "RUN", userId: "actor" });
  await recordEnvironmentDeployment(db, { tenantId: "tenant", subject: { eventSpecId: "event" }, environment: "development", versionId: otherVersionId, source: "RUN", userId: "actor" });
  await recordEnvironmentDeployment(db, { tenantId: "tenant", subject: { eventSpecId: "event" }, environment: "development", versionId, source: "RUN", userId: "actor" });
  expect(await db.environmentDeployment.count({ where: { eventSpecId: "event", environment: "development" } })).toBe(2);
});
```

In `pr-confirmation-pglite.test.ts`, change the existing "abandoned PR merged late does not replace the newer delivery" case to
expect **both** rows to exist after the late merge.

- [ ] **Step 2: Run them, expect FAIL**

Run: `npx vitest run tests/integration/db/environment-deployments-pglite.test.ts tests/integration/db/pr-confirmation-pglite.test.ts`
Expected: FAIL on the unique constraint / row count.

- [ ] **Step 3: Schema + migration**

In `schema.prisma` replace the two `@@unique` lines with
`@@unique([entityId, environment, entityVersionId], map: "environment_deployments_entity_environment_version_key", where: raw("\"entityId\" IS NOT NULL"))`
and the `eventSpecId`/`eventSpecVersionId` equivalent (`environment_deployments_event_environment_version_key`). Generate the
migration with `npm run db:migrate -- --name environment_deployments_accumulate --create-only` against PostgreSQL, rename the folder to
`20261204100000_environment_deployments_accumulate`, check it drops the two old indexes and creates the two new partial ones.

- [ ] **Step 4: Code**

- `recordEnvironmentDeployment`: `deleteMany` filters on subject + environment + the version id; then `create`.
- `pr-confirmation.ts` `check`: remove the `newer` lookup; record whenever `changed.count === 1 && record`.
- `getDeploymentWorkspace` event `recorded` query: `orderBy: { eventSpecVersion: { sequence: "desc" } }` so `recorded.find(env)` is the
  newest. `publish-status.service.ts`: same `orderBy` on its `findMany` (entity: `entityVersion.sequence`).

- [ ] **Step 5: Run Task 1 tests + the existing deployment suites, expect PASS**

Run: `npx vitest run tests/integration/db/environment-deployments-pglite.test.ts tests/integration/db/pr-confirmation-pglite.test.ts tests/integration/db/event-publish-deploy-pglite.test.ts tests/integration/db/deployment-workflows-pglite.test.ts`
Expected: PASS. Then `npx tsc --noEmit` clean.

- [ ] **Step 6: Commit** — `feat(deployments): environments keep every version that reached them`

---

### Task 2: PR health from GitHub

**Files:**
- Modify: `src/lib/deployments/github.ts` (add `prHealth`)
- Modify: `src/lib/deployments/contracts.ts:149-157` (`DeliveryReceipt`)
- Modify: `src/services/deployments/pr-confirmation.ts:32-64` and `src/services/deployment-workflow.service.ts` `refreshDeploymentReceipt`
- Test: `tests/unit/deployments/github.test.ts`, `tests/integration/db/pr-confirmation-pglite.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ChecksSummary { passed: number; failed: number; pending: number; overall: "passed" | "failed" | "pending" | "none" | "unknown" }
  export interface PullRequestHealth { state: PullRequestState; url: string; headSha: string; mergeCommitSha: string | null;
    mergeable: boolean | null; mergeableState: string | null; checks: ChecksSummary }
  GitHubClient.prHealth(number: number): Promise<PullRequestHealth>
  // DeliveryReceipt gains: checks?: ChecksSummary; mergeable?: boolean | null; mergeableState?: string | null; headSha?: string; mergeCommitSha?: string | null
  ```

- [ ] **Step 1: Failing unit tests in `github.test.ts`** (mock `externalJson` like the existing `remote()` helper)

```ts
it("summarises check runs and commit statuses on the PR head", async () => {
  // GET /pulls/17 → { state:"open", draft:false, merged_at:null, html_url, head:{sha:"h1"}, merge_commit_sha:null, mergeable:true, mergeable_state:"clean" }
  // GET /commits/h1/check-runs → { check_runs:[{status:"completed",conclusion:"success"},{status:"completed",conclusion:"skipped"},{status:"in_progress",conclusion:null}] }
  // GET /commits/h1/status → { statuses:[{state:"success"}] }
  expect((await client.prHealth(17)).checks).toEqual({ passed: 3, failed: 0, pending: 1, overall: "pending" });
});
it("counts neutral and skipped as passed, failure/cancelled/timed_out/action_required as failed", ...)  // overall "failed" when any failed
it("reports overall none when the head has no checks and no statuses", ...)
it("keeps the PR state when checks cannot be read", async () => {
  // check-runs request throws (403) → state "open", checks.overall "unknown"; no throw
});
```

- [ ] **Step 2: Run, expect FAIL** — `npx vitest run tests/unit/deployments/github.test.ts` → "prHealth is not a function".

- [ ] **Step 3: Implement `prHealth`** — `GET /pulls/{n}`, then `GET /commits/{head}/check-runs?per_page=100` and
`GET /commits/{head}/status`, each in its own try/catch (a failure makes `overall: "unknown"`). Pending = check run not `completed`
or status `pending`. Overall: any failed → failed; else any pending → pending; else passed>0 → passed; else none.

- [ ] **Step 4: Confirmation stores health** — in `check()` call `prHealth` instead of `prStatus`; merge
`{ state, checks, mergeable, mergeableState, headSha, mergeCommitSha }` into the receipt. Same in `refreshDeploymentReceipt`'s fallback.
Update `pr-confirmation-pglite.test.ts` mocks (`prHealth` instead of `prStatus`) and add an assertion that the receipt holds `checks`.

- [ ] **Step 5: Run both files, expect PASS** — plus `npx tsc --noEmit`.

- [ ] **Step 6: Commit** — `feat(deployments): read PR checks and mergeability into the run receipt`

---

### Task 3: Status chip

**Files:**
- Create: `src/lib/deployments/delivery-status.ts`, `src/components/custom/deployments/DeliveryStatusChip.tsx`
- Test: `tests/unit/lib/deployments/delivery-status.test.ts`

**Interfaces:**
- Consumes: `RunView` (Task 2 receipt fields).
- Produces:
  ```ts
  export type StatusTone = "green" | "yellow" | "red" | "grey";
  export interface DeliveryStatus { tone: StatusTone; word: string; icon: "check" | "clock" | "x" | "alert" | "minus" }
  export function deliveryStatus(run: RunView, opts?: { live?: boolean }): DeliveryStatus
  export function DeliveryStatusChip({ status }: { status: DeliveryStatus }): JSX.Element  // data-testid="status-chip" data-tone={tone}
  ```

- [ ] **Step 1: Table-driven failing test** — one case per row of the spec's colour table:

| run | expected `{tone, word}` |
|---|---|
| git SUCCEEDED, receipt.state merged | green "Merged" (`live:true` → "Live") |
| git open, checks passed, mergeableState "clean" | green "Ready to merge" |
| git open, checks passed, mergeableState "blocked" | yellow "Awaiting review" |
| git open/draft, checks pending or unknown | yellow "Open" / "Draft" |
| status QUEUED or RUNNING | yellow "Delivering" |
| git open, checks failed | red "Checks failed" |
| git open, mergeable false / mergeableState "dirty" | red "Conflict" |
| receipt.state closed | red "Closed" |
| status FAILED | red "Failed" |
| receipt.customBaseBranch set | grey "Dead end" (wins over merged) |
| prState abandoned (receipt.state open, run abandoned flag from RunView) | grey "Stopped waiting" |
| registry/http SUCCEEDED | green "Delivered" (`live:true` → "Live") |
| checks.overall "none", open, clean | green "Ready to merge" |

If `RunView` lacks `prState`, add `prState?: string | null` to `RunView` and `RUN_VIEW_SELECT`/`runView` in this task.

- [ ] **Step 2: Run, expect FAIL.** `npx vitest run tests/unit/lib/deployments/delivery-status.test.ts`
- [ ] **Step 3: Implement** `deliveryStatus` (first matching row wins, in table order: dead end, failed, delivering, closed, stopped,
  merged/delivered, checks failed, conflict, ready, awaiting review, open/draft) and the chip (lucide icons: Check, Clock, X,
  AlertTriangle, Minus; green/yellow/red/grey from existing theme tokens, text always visible).
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** — `feat(deployments): green, yellow, red delivery status chip`

---

### Task 4: Board builder

**Files:**
- Create: `src/lib/deployments/promotion-board.ts`
- Modify: `src/lib/deployments/contracts.ts` (`RunView.actorName?: string | null`), `src/services/deployment-workflow.service.ts`
  (`RUN_VIEW_SELECT` + `runView`: creator's display name)
- Test: `tests/unit/lib/deployments/promotion-board.test.ts`

**Interfaces:**
- Consumes: `DeploymentWorkspace`, `deliveryStatus` (Task 3).
- Produces:
  ```ts
  export type Promotable = { ok: true } | { ok: false; reason: string };
  export interface BoardCard { key: string; environment: string; sequence: number; label: string; run: RunView; status: DeliveryStatus;
    live: boolean; deadEnd: boolean; promotable: Promotable; next: { environment: string; state: "merged" | "open" } | null }
  export interface BoardColumn { environment: string; branch: string | null; cards: BoardCard[] }
  export interface PromotionBoard { workflowId: string; method: DeploymentMethod; columns: BoardColumn[] }
  export function buildPromotionBoard(data: DeploymentWorkspace, workflowId: string): PromotionBoard
  ```

- [ ] **Step 1: Failing tests** (fixture workspaces built inline):

```ts
it("one column per pipeline environment, in order, with its branch")
it("one card per (version, environment) from the newest non-PREVIEWED run; newest version on top")
it("card label is the delivered label: dev keeps 1.2.0_snapshot after release, staging shows 1.2.0")
it("marks the newest merged card in each column live")
it("merged card on dev is promotable when staging lacks the version")
it("open PR card is not promotable: reason 'PR not merged yet'")
it("dead end card is not promotable: reason 'Dead end: PR into feature/x'")
it("card whose version is open on staging: not promotable, next = { environment: 'staging', state: 'open' }, reason 'PR open on staging'")
it("card whose version is merged on staging: next.state 'merged', reason 'Already on staging'")
it("last column cards: reason 'Last environment'")
it("a closed promotion PR on staging leaves the dev card promotable again")
```

- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Pipeline = `data.pipelines[workflowId]`; branch from `data.gitDestinations[workflowId][env]?.branch`;
  runs filtered to the workflow, excluding `PREVIEWED`; merged = a `recorded` row for (env, sequence) or a run with status chip
  green. Group key `${sequence}:${env}`.
- [ ] **Step 4: Run, expect PASS**; `npx tsc --noEmit`.
- [ ] **Step 5: Commit** — `feat(deployments): build the promotion board from the deployment workspace`

---

### Task 5: Squash, relabel, hot-patch detection (pure) + GitHub reads

**Files:**
- Create: `src/lib/deployments/promotion-squash.ts`
- Modify: `src/lib/deployments/github.ts` (`pullCommits`, `commitFiles`, `fileAt`)
- Test: `tests/unit/lib/deployments/promotion-squash.test.ts`, `tests/unit/deployments/github.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface SourceCommit { sha: string; message: string; author: string; date: string; prNumber: number;
    files: { path: string; status: "added" | "modified" | "removed" | "renamed"; previousPath?: string }[] }
  export interface SquashPick { path: string; fromSha: string; deleted: boolean }
  // commits oldest → newest
  export function pickSquash(commits: SourceCommit[], selected: ReadonlySet<string>, owned: ReadonlySet<string>): { picks: SquashPick[]; skippedPaths: string[] }
  export function relabel(files: ArtifactFile[], deletions: string[], from: string, to: string): { files: ArtifactFile[]; deletions: string[] }
  export function hotPatches(paths: string[], targetNow: ReadonlyMap<string, string>, lastPromoted: ReadonlyMap<string, string> | null): { path: string; before: string; promoted: string }[]
  GitHubClient.pullCommits(number: number): Promise<{ sha: string; message: string; author: string; date: string }[]>
  GitHubClient.commitFiles(sha: string): Promise<SourceCommit["files"]>
  GitHubClient.fileAt(sha: string, path: string): Promise<string | null>   // null on 404
  ```

- [ ] **Step 1: Failing pure tests**

```ts
it("takes each path from the newest selected commit that touched it")
it("an unselected newer commit falls back to the newest selected one for that path")
it("a path removed by its newest selected commit is a deletion; a rename deletes previousPath")
it("skips paths the event does not own and lists them")          // Review Focus 3
it("relabel replaces the exact snapshot label in paths and contents only", () => {
  const r = relabel([{ path: "orders/1.2.0_snapshot/a.yaml", content: "version: 1.2.0_snapshot\nother: 1.2.0_snapshotx\n" }], ["orders/1.2.0_snapshot/old.yaml"], "1.2.0_snapshot", "1.2.0");
  expect(r.files[0]).toEqual({ path: "orders/1.2.0/a.yaml", content: "version: 1.2.0\nother: 1.2.0_snapshotx\n" });
  expect(r.deletions).toEqual(["orders/1.2.0/old.yaml"]);
});
it("hotPatches lists paths whose target content differs from what the last promotion wrote; none without a last promotion")
```

`owned` = every path in the source runs' `plan.fileChanges` (the delivery's own layout) — the service builds it (Task 7).
The relabel token boundary: the label must not be followed by `[A-Za-z0-9_]`.

- [ ] **Step 2: Failing GitHub tests** — `pullCommits` pages `GET /pulls/{n}/commits?per_page=100&page=k` until a short page;
  `commitFiles` reads `GET /commits/{sha}` → `files[].filename/status/previous_filename`; `fileAt` reads
  `GET /contents/{path}?ref={sha}` base64 and returns null on 404.
- [ ] **Step 3: Run both, expect FAIL.**
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run, expect PASS.**
- [ ] **Step 6: Commit** — `feat(deployments): squash a version's commits for promotion`

---

### Task 6: Plan and run contract for promotions

**Files:**
- Modify: `src/lib/deployments/contracts.ts` (`PreparedPlan.promotion`)
- Modify: `src/lib/deployments/adapters.ts` (export `availableBranch`)
- Modify: `src/services/deployment-workflow.service.ts` (export `reusableGitPreview`; `queueDeployment` refuses an unacknowledged hot patch)
- Test: `tests/integration/db/deployment-workflows-pglite.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // PreparedPlan gains:
  promotion?: { sourceEnvironment: string; sourceRunIds: string[]; selectedCommits: string[]; skippedPaths: string[];
    releasedFrom?: string; hotPatches: { path: string; before: string; promoted: string }[] };
  // ExecuteSchema gains: acknowledgeOverwrites?: boolean
  ```

- [ ] **Step 1: Failing test** — a PREVIEWED run whose plan has `promotion.hotPatches` non-empty: `queueDeployment` without
  `acknowledgeOverwrites` rejects with `Confirm replacing the changes made directly on staging`; with it, the run is QUEUED.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** the type, the schema field and the check (message uses `run.environment`).
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** — `feat(deployments): promotion plans and hot-patch acknowledgement`

---

### Task 7: Promotion service and actions

**Files:**
- Create: `src/services/deployments/promotion.service.ts`
- Modify: `src/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-deployment-actions.ts`
- Test: `tests/integration/db/event-promotion-pglite.test.ts` (mock `GitHubClient` methods and `credentialsOf` as
  `pr-confirmation-pglite.test.ts` does)

**Interfaces:**
- Consumes: Tasks 1, 2, 5, 6; `promoteEvent` (`src/services/events/event-publish.service.ts:419`); `queueDeployment`,
  `subjectFor`-style ownership via `DeploymentSubject`; `generatedGitPrTitle`.
- Produces:
  ```ts
  type Target = { workflowId: string; version: number; environment: string };   // environment = the target
  export interface PromotionSources { sourceEnvironment: string; targetEnvironment: string; releasedFrom?: string; releaseLabel: string;
    commits: { sha: string; message: string; author: string; date: string; prNumber: number; files: number }[] }
  export function listPromotionSources(subject: DeploymentSubject, target: Target, ctx: ServiceContext): Promise<PromotionSources>
  export function previewPromotion(subject: DeploymentSubject, input: Target & { selectedCommits: string[]; idempotencyKey: string }, ctx: ServiceContext): Promise<{ run: RunView; plan: PreparedPlan; reused?: true }>
  export function confirmPromotion(subject: DeploymentSubject, input: { runId: string; planHash: string; acknowledgeOverwrites?: boolean }, ctx: ServiceContext): Promise<RunView>
  // actions: listEventPromotionSourcesAction(eventId, productId, target), previewEventPromotionAction(eventId, productId, input),
  //          confirmEventPromotionAction(eventId, productId, input)  — confirm schedules processDeploymentRun with after(), like executeEventDeploymentAction
  ```

**Rules the service enforces** (each is a test):
- Git workflows only (`Promotion by squash applies to Git workflows`); target index > 0 in the workflow pipeline.
- Source = runs of this version on the previous environment with `prState = "merged"` and no `customBaseBranch`
  (none → `v<label> is not on <env> yet`).
- Target has no open promotion run for this version (`A PR for v<label> is already open on <env>`) and no recorded row
  (`<env> already has v<label>`).
- Commits: for each source run, `pullCommits(prNumber)` + `commitFiles(sha)`, ordered oldest → newest. Staging → prod: the single
  promotion run's commits.
- `selectedCommits` must be a non-empty subset of the listed shas.
- Owned paths = union of source runs' `plan.fileChanges[].path`. Contents via `fileAt(pick.fromSha, path)`.
- `releasedFrom` = source runs' `artifactVersionLabel` when it ends `_snapshot`; release label = it without the suffix; relabel.
- Base = `client.base(targetBranch)`; `fileChanges` against the target tree (reuse the shape `prepareDelivery` produces); all unchanged →
  `The promotion contains no file changes`.
- Hot patches: `lastPromoted` = files of the plan of the newest recorded run on the target environment; `targetNow` = target
  contents of the squash paths.
- Plan: copy `bundle`/`settings`/`connectionConfig` from the newest source run's plan; set `bundle.versionLabel` and
  `settings.contractVersion` to the release label; `connectionConfig.baseBranch` = target branch; `branch` from `availableBranch`;
  `environment` = target; `promotion` filled. Run row: PREVIEWED, `artifactVersionLabel` = release label, `eventSpecVersionId` = version.
- Fingerprint: digest of { workflow+connection revisions, version, target, sorted selectedCommits, baseSha }; reuse via
  `reusableGitPreview`.
- Confirm: if `plan.promotion.releasedFrom` and the version row is still `SNAPSHOT`: the event's open snapshot must be this version
  (`v<label> is no longer the open snapshot`), then `promoteEvent`; its error message is returned as is. Then `queueDeployment` with
  `acknowledgeOverwrites`.

- [ ] **Step 1: Write failing tests**

```ts
it("lists the version's merged dev commits, oldest first, with the release label")
it("refuses a source whose PR is still open")
it("refuses a dead-end source")
it("refuses a second promotion while one is open on the target")                       // Review Focus 4
it("squashes only owned paths, relabels the snapshot, and stores a PREVIEWED run with the release label")
it("lists hot patches when staging changed since the last promotion; confirm requires acknowledgement")
it("releases the snapshot on confirming the first promotion and queues the run")
it("refuses the first promotion when the draft changed since the snapshot")              // Review Focus 1: DRAFT_NOT_SAVED surfaced, run stays PREVIEWED
it("promotes again after a closed promotion PR without releasing twice")                // Review Focus 2
it("staging → prod uses the one staging commit and does not relabel")
```

- [ ] **Step 2: Run, expect FAIL.** `npx vitest run tests/integration/db/event-promotion-pglite.test.ts`
- [ ] **Step 3: Implement the service and the three actions.**
- [ ] **Step 4: Run, expect PASS**; also `tests/integration/db/pr-confirmation-pglite.test.ts` (a merged promotion run records the
  release on the target).
- [ ] **Step 5: Commit** — `feat(deployments): promote an event by squashing its changes into a PR`

---

### Task 8: Publish tab delivers to the first environment only

**Files:**
- Modify: `src/features/events/event-page/EventDeployments.tsx` (remove `EnvironmentTabs`, `TabBranch`'s tab placement, `ReleaseStep`,
  `DeliveryForm` `mode: "promote"`, the `environment` state; the custom base-branch edit moves onto the form)
- Modify: `src/features/events/event-page/EventPage.tsx` (Versions tab `onDeploy` keeps going to Publish)
- Test: `tests/unit/components/event-deployments.test.tsx`, `tests/unit/components/events/event-page-publish.test.tsx`

**Interfaces:**
- Consumes: `deliveryStatus`, `DeliveryStatusChip` (Task 3).
- Produces: the Publish panel no longer renders `data-testid="environment-tabs"`; renders `data-testid="publish-prs"` (this event's runs
  on `pipeline[0]`, open first, each with a chip and PR link) and a link button `See all environments on Deployments` that calls
  `onOpenDeployments`. New prop `onOpenDeployments?: () => void` on `EventDeploymentsProps`.

- [ ] **Step 1: Update tests first** — assert: title `Publish <event> to <first env>`; no `environment-tabs`; base-branch pencil on
  the form edits the PR's base; `publish-prs` lists an open PR with a yellow chip; the Deployments link calls `onOpenDeployments`.
  Delete tests that drive promotion or release from this panel.
- [ ] **Step 2: Run, expect FAIL.** `npx vitest run tests/unit/components/event-deployments.test.tsx tests/unit/components/events/event-page-publish.test.tsx`
- [ ] **Step 3: Implement.** In `EventPage`, pass `onOpenDeployments={() => setTab("deployments")}`.
- [ ] **Step 4: Run, expect PASS**; `npm run lint -- src/features/events` clean.
- [ ] **Step 5: Commit** — `feat(events): Publish delivers to the first environment only`

---

### Task 9: Promotion dialog

**Files:**
- Create: `src/features/events/event-page/deployments-board/PromotionDialog.tsx`
- Test: `tests/unit/components/events/promotion-dialog.test.tsx`

**Interfaces:**
- Consumes: Task 7 actions; for registry/API workflows `promoteEventAction`, `previewEventDeploymentAction`,
  `executeEventDeploymentAction`; `DeliveryPlanPreview` (`src/components/custom/deployments/DeliveryParts.tsx`).
- Produces: `PromotionDialog({ eventId, productId, card, target, workflow, onClose, onPromoted }: { …; card: BoardCard; target: string; workflow: WorkflowView; onClose(): void; onPromoted(): void })`

Behaviour:
- Git, step 1 (`What goes up`): commits from `listEventPromotionSourcesAction`, all ticked; unticking any shows
  `<Target> will get a combination that was never on <source>.`; first promotion shows callout `Releases <releasedFrom> as <releaseLabel>.`
  Skipped when there is exactly one commit.
- Git, step 2 (`Review PR`): `previewEventPromotionAction`, then `DeliveryPlanPreview`; skipped paths listed; hot patches listed
  with diffs under `<target> changed these files since <last label>; this PR replaces them`, and a checkbox `Replace these changes`
  that enables the button. Button: `Open PR to <target>` → `confirmEventPromotionAction`.
- Registry/API: first promotion of a snapshot shows `Release <snapshot> as <release>` (calls `promoteEventAction`), then the existing
  preview and `Deliver to <target>`.
- Errors from actions show in `role="alert"`; nothing closes on error.

- [ ] **Step 1: Failing tests** (mock the actions):

```ts
it("lists the source commits ticked and warns when one is unticked")
it("shows the release callout on the first promotion")
it("skips step 1 for a single commit")
it("keeps Open PR disabled until hot patches are acknowledged")
it("shows the DRAFT_NOT_SAVED message and stays open")
it("registry: releases, previews, then delivers")
```

- [ ] **Step 2: Run, expect FAIL.**  - [ ] **Step 3: Implement.**  - [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** — `feat(events): promotion review dialog`

---

### Task 10: The board on the Deployments tab

**Files:**
- Create: `src/features/events/event-page/deployments-board/DeploymentsBoard.tsx`, `BoardCard.tsx`
- Modify: `src/features/events/event-page/EventPage.tsx` (Deployments tab renders `DeploymentsBoard`, lazy like `EventDeployments`)
- Test: `tests/unit/components/events/deployments-board.test.tsx`

**Interfaces:**
- Consumes: `getEventDeploymentWorkspaceAction`, `buildPromotionBoard` (Task 4), `DeliveryStatusChip`, `PromotionDialog` (Task 9).
- Produces: `DeploymentsBoard({ eventId, productId, eventName }: {…})`; test ids `deployments-board`, `board-column-<env>`,
  `board-card-<sequence>-<env>`, `promote-<sequence>-<env>`.

Behaviour:
- Header: event name, workflow menu (same filter and default as Publish: active AsyncAPI workflows on active connections, default
  first), refresh button, `Compare environments` button (Task 11).
- Columns with arrows between them; header = environment, branch, `N versions`.
- Card: label, chip, PR number link, one-line detail (checks `2/3 checks`, or `merged 2d ago · <actorName>`), muted next note
  (`promoted to staging` / `PR open on staging`).
- dnd-kit: `DndContext` with pointer and keyboard sensors; only `promotable.ok` cards are draggable; while dragging, the next column
  is the only droppable and is highlighted, others dimmed; drop opens `PromotionDialog`. Non-promotable cards show `promotable.reason`
  as a tooltip. `Promote →` button opens the same dialog.
- Polls every 3 s while any card is yellow (as `EventDeploymentsPage` does).
- No workflow → the existing `NoWorkflow` message (export it from `EventDeployments.tsx`).

- [ ] **Step 1: Failing tests**

```ts
it("renders one column per environment with its cards and chips")
it("Promote → on a merged dev card opens the dialog targeting staging")
it("an open PR card has no Promote button and explains why")
it("a dead-end card is grey and not draggable")
it("keyboard drag of a promotable card onto the next column opens the dialog")
it("polls while a card is yellow and stops when none is")
```

- [ ] **Step 2: Run, expect FAIL.**  - [ ] **Step 3: Implement.**  - [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** — `feat(events): promotion board on the Deployments tab`

---

### Task 11: Card drawer and compare environments

**Files:**
- Create: `src/features/events/event-page/deployments-board/CardDrawer.tsx`, `CompareEnvironments.tsx`
- Modify: `DeploymentsBoard.tsx` (open drawer on card click; compare button), `src/services/deployments/promotion.service.ts`,
  `event-deployment-actions.ts`
- Test: `tests/unit/components/events/deployments-board.test.tsx` (extend)

**Interfaces:**
- Consumes: `BoardCard`, `PromotionBoard`, `refreshEventDeploymentReceiptAction`; existing Stop waiting action used by the Publish tab.
- Produces:
  ```ts
  // promotion.service.ts
  export function compareEnvironments(subject: DeploymentSubject, input: { workflowId: string; a: string; b: string }, ctx: ServiceContext):
    Promise<{ a: string | null; b: string | null; files: { path: string; a: string | null; b: string | null }[] }>  // a/b = newest labels
  // action: compareEventEnvironmentsAction(eventId, productId, input)  ("deploy.read")
  CardDrawer({ card, runs, onClose }), CompareEnvironments({ eventId, productId, board, onClose })
  ```

Behaviour:
- Drawer (`Sheet`): every run behind the card (newest first) with chip, PR link, who/when, check counts, `plan.promotion.selectedCommits`
  for promotion runs, Refresh and Stop waiting where the run is open.
- Compare: two environment selects (default: last two columns); lists versions in A not in B and B not in A by label; below, the file
  diff between the newest version of each, from `compareEnvironments` (files of the plan of the newest recorded run on each
  environment; only paths that differ), rendered with the diff view `GitPrPreview` uses.

- [ ] **Step 1: Failing tests** — `clicking a card opens its drawer with every run`, `compare lists staging versions prod lacks`,
  `compare shows the file diff between the newest versions`; in `event-promotion-pglite.test.ts`:
  `compareEnvironments returns only differing paths of the newest recorded runs`.
- [ ] **Step 2: Run, expect FAIL.**  - [ ] **Step 3: Implement.**  - [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** — `feat(events): deployment card details and environment compare`

---

### Task 12: End-to-end and docs

**Files:**
- Create: `tests/e2e/events-deployments-board.spec.ts`
- Modify: `tests/e2e/events-publish.spec.ts` (no environment tabs on Publish)
- Modify: `docs/superpowers/specs/2026-11-26-publish-is-deploy-design.md` (Remaining work table: gap #2 done for events and entities)

- [ ] **Step 1: Write the e2e** with the registry workflow fixture the publish spec already uses: publish → board shows the version
  on the first column with a green chip → `Promote →` → release → deliver → card on the second column.
- [ ] **Step 2: Run** `npx playwright test tests/e2e/events-deployments-board.spec.ts tests/e2e/events-publish.spec.ts` → PASS
  (CI is known broken, see `docs/testing/ci-status.md`; run locally).
- [ ] **Step 3: Full checks** — `npx vitest run`, `npx tsc --noEmit`, `npm run lint` → clean (report any pre-existing failures
  separately).
- [ ] **Step 4: Commit** — `test(events): promotion board end to end`
