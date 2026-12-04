# Publish is deploy: one step to make a version usable

Date: 2026-11-26 · Revised 2026-11-30 (environment lifecycle) · Status: Plan 1 (events) built; revision not built yet · Applies
to: schemas (entities) and event specs

> **Revision 2026-11-30.** The user set the environment lifecycle below. It supersedes earlier text on manual records, one current
> version per environment, and release at production. See [Environment lifecycle](#environment-lifecycle-2026-11-30) and
> [Remaining work](#remaining-work-2026-11-30).

## Intent

"Published" must mean that producers and consumers can use the version. The only thing that makes that true is a deployment
(a merged PR into the Git repository, or a version registered in a schema registry). Today a version is created by Publish and
delivered later through a separate Deployments step, which may never happen. So "v1.1.0" in the header can describe something
nobody can consume.

After this change:

- **Publishing delivers.** Publish creates (or updates) the snapshot and delivers it to the first environment of the product's
  default deployment workflow, in one action.
- **Published = on the first environment.** A version counts as published when it reached that environment: a registry run
  succeeded, or a Git PR merged. Everything else is a draft.
- **Higher environments are promotions.** Stage, production… receive a version already on the environment before them. The first
  promotion (first environment → second) is what turns a snapshot into a release; later promotions carry the same release.
- **Nobody records environments by hand.** The environment-to-branch mapping decides: a merge into an environment's branch makes the
  version available there.
- **The header says where things stand** (the user picked mockup A): a split Publish button that names the version publishing
  would produce and what the first environment has, and a read-only menu listing the version on every environment.

## Goals

1. One Publish action for entities and events that versions and delivers.
2. A per-environment record of which version is deployed, for entities and events, written by deliveries themselves.
3. A compact header: icon-only actions with tooltips, the split Publish button, its environment menu.
4. Pins (an event's payload entity, library traits, referenced events) only to versions that are on the first environment.

## Non-goals

- Changing how delivery works (bundles, layouts, PR contents, registry subjects, GitOps stages). Publish reuses it as it is.
- Promotion UI redesign. Promotion stays on the Deployments tab; only its effect (production = release) changes.
- Multiple default workflows per product or tenant, or per-entity defaults.

## Anti-goals (failure even if it works)

- A version shown as published (in the header, the menu, or a pin picker) that is not usable on the first environment.
- A Publish that silently does nothing: every outcome (PR opened, registered, refused, failed) is visible on the button or in the
  dialog.
- Two sources of truth for "what version is on which environment" (the per-format entity `DeploymentRecord` keeps its drift role).

## Constraints found in the code

- A product has at most one default workflow (`DeploymentWorkflow.isDefault`); a workflow has one `environment` (the first
  environment) and is delivered to other environments by passing `environment` to `previewDeployment`.
- The environment order is the GitOps product stages (`gitOpsWorkflowPolicy`) or the tenant's `deploymentEnvironments` list.
  GitOps already refuses to deliver to stage N before the same commit reached stage N-1.
- Production environments take released versions only (`isProductionEnvironment`, `snapshotInProductionMessage`).
- Delivery is a two-phase run: `previewDeployment` builds and stores the plan (status PREVIEWED), `queueDeployment` queues it,
  the worker (`POST /api/deployments/process` → `processDueDeployments`) delivers it. A Git run's receipt carries the PR number;
  `GitHubClient.prStatus` reads merged / closed.
- A Git preview with no file changes is refused ("The preview contains no file changes").
- Publishing an event or entity with an open snapshot updates that snapshot in place (or raises it); a release is made by
  `promoteEntityVersion` / `promoteEvent`.
- `EventDeploymentRecord` (events only, manual, one row per event and environment) already feeds production-use checks.
- Beta: no compatibility shims; fix forward.

## Approaches considered

1. **Deployment records as the source of truth (chosen).** One `EnvironmentDeployment` table (entity or event, environment, version,
   how it got there). Deliveries write it: a registry run on success, a Git run when the worker sees its PR merged. Publish
   keeps creating/updating the snapshot and queues delivery. A PR closed unmerged leaves the snapshot off the first environment;
   the next Publish re-delivers it (or updates it in place when the draft changed). Header, menu and pin rule read one table.
2. **A delivery state column on each version** (pending / delivered / withdrawn). Explicit, but duplicates what runs know, adds a
   withdrawn state every version query must respect, and still needs per-environment data for the menu.
3. **Create the version only after delivery succeeds.** Rejected: delivery builds its files from a stored version, and the draft
   may change while a PR waits.

## Design

### Data

`EnvironmentDeployment` replaces `EventDeploymentRecord` (named so because the entity-only `DeploymentRecord` table, per format
with drift reports, already exists and stays):

| column | meaning |
|---|---|
| `id` | |
| `tenantId` | |
| `entityId?` / `eventSpecId?` | exactly one is set (CHECK) |
| `environment` | environment name |
| `entityVersionId?` / `eventSpecVersionId?` | the version deployed there (matches the subject) |
| `source` | `RUN` (written by a delivery) or `MANUAL` (recorded by a person, as `recordEventDeployment` does today). *Revision 2026-11-30: `MANUAL` goes; every row is written by a delivery or promotion.* |
| `runId?` | the run that delivered it (`source = RUN`) |
| `recordedBy`, `recordedAt` | |

Unique per (subject, environment): the row is the *current* version on that environment, upserted. History stays in
`DeploymentRun`. Existing `event_deployment_records` rows migrate as `MANUAL`.

*Revision 2026-11-30:* unique per (subject, environment, version). An environment keeps every version that reached it; a promotion
adds a row, it never replaces one. Only a snapshot republished on the first environment rewrites its own row (same version).

`DeploymentRun` gains `prState` (`open` | `merged` | `closed`, Git only) and `confirmedAt` (when the record was written), so
the worker can find Git runs still waiting for a merge.

### When a record is written

- **Registry (and any non-Git method):** the worker marks the run SUCCEEDED and, in the same transaction, upserts the record for
  the run's environment.
- **Git (generic and GitOps):** the run SUCCEEDED means the PR is open. `processDueDeployments` also polls Git runs with
  `prState = open` (oldest first, bounded per call) through `prStatus`, using the run creator's credentials as delivery does.
  - merged → `prState = merged`, upsert the record, `confirmedAt = now`.
  - closed unmerged → `prState = closed`; no record. The version stays a snapshot that is not on that environment.
- **GitOps environment PRs** already tracked by `deliveryPullRequest` (state DELIVERED) also upsert the record when GitOps sync
  marks them delivered, so promotions through GitOps show in the menu.
- ~~**Manual records** keep working for events and become available for entities.~~ *Revision 2026-11-30: removed. Environment
  state comes from deliveries and promotions only.*

### Publish

One server action per subject (`publishAndDeploy`), used by the entity and event pages:

1. Resolve the default workflow (product default, else tenant default; tenant-level entities: tenant default). None → refuse with
   `NO_DEFAULT_WORKFLOW`; the button shows "Set up deployment" and links to the product's workflows tab (tenant-level entity:
   Settings › Deployments).
2. Version: the existing publish (`publishEntity` / `publishEvent`) with the dialog's bump and change summary. When the draft
   has no changes but the latest snapshot is not on the first environment, skip versioning and deliver that snapshot.
3. Deliver: `previewDeployment` for the default workflow and its environment, then `queueDeployment`, with the workflow's saved
   settings (PR title default, codegen defaults). A refused preview (delivery rule, no file changes because that version is
   already there) is returned with the version that was created, so the dialog shows "Version 1.1.0 created; delivery refused:
   …" and the button offers "Retry delivery".
4. Return the version label and the run.

The publish dialog keeps the bump choice, change summary, blockers and warnings, and adds a "Delivers to" line (workflow name,
environment, branch or registry) and a collapsed "Delivery settings" section (PR title, codegen) with the workflow defaults.

### Tenant default workflow

A `DeploymentWorkflow` with `productId` and `entityId` both null may be marked `isDefault` (at most one per tenant: a second
partial unique index, alongside the per-product one). Settings › Deployments gets a "Default workflow" picker for it, listing the
tenant's workflows. Delivery of a tenant-level entity uses the tenant layout the repository layout already defines.

### Promotion

*Revision 2026-11-30: superseded by [Environment lifecycle](#environment-lifecycle-2026-11-30). The release happens on the first
promotion (first environment → second), not on reaching production. The original text follows.*

Promotion stays on the Deployments tab (deliver an existing version to the next environment). Promoting a snapshot to a
production environment first runs the release (`promoteEntityVersion` / `promoteEvent`) as its own confirmed step in the panel,
then delivers the released version. Preview never releases: the release rewrites the version's label and `info.version`, so a
release at Execute would deliver files the preview did not show, and a release at Preview would outlive a cancelled preview.
The Versions tab "Release" button is removed.

### Pins

A pin picker offers, and the publish facts accept, only versions with a record on the referenced subject's first environment.
A pin to a version that is not there is an `UNPUBLISHED_PIN` blocker ("… is not on <environment> yet"). Applies to an event's
payload / key / header entity pins, library trait header pins and referenced events.

### Header (event page and entity page)

```
checkout-events ✎                         [🗄] [⟨/⟩] [⋯]  [⬆ Publish 1.1.0 ▾]
AsyncAPI 3.0 · ● Unpublished changes                       dev has 1.0.0
```

- Icon-only buttons with tooltips: lifecycle (deprecate), code panel, more (delete). Rename stays the pencil next to the name.
- The version badge and the Draft badge are removed; "● Unpublished changes" appears when the draft differs from the first
  environment's version.
- The split button's main part:

| state | main label | sub-label | enabled |
|---|---|---|---|
| draft has changes | Publish 1.1.0 | dev has 1.0.0 (or "not on dev yet") | yes |
| latest snapshot not on dev, no changes | Publish 1.1.0 | not on dev yet | yes (re-deliver) |
| PR open | Publishing 1.1.0 | PR #42 open · dev has 1.0.0 | no (link to PR) |
| nothing to publish | Up to date | dev has 1.0.0 | no |
| unsaved edits / problems | Publish 1.1.0 | save first / N problems | no |
| no default workflow | Set up deployment | needed to publish | yes (navigates) |

  "1.1.0" is the planner's label without the `_snapshot` suffix, computed without the compiler (snapshot + publish facts +
  bump classification), on page load and after each save.
- The caret opens a read-only menu "Deployed versions · <workflow name>": one row per environment in workflow order with a status
  dot, version, how it got there (PR #41 merged / registered / promoted / recorded) and age; "—" for an environment with
  nothing; a footer link to the Deployments tab.

## Decided by the user

- Publish and deployment are one step; published = on the first environment of the default workflow; everything else is draft.
- No default workflow → Publish is impossible; the button becomes "Set up deployment".
- Git counts when the PR merges; a closed PR leaves the changes unpublished.
- Applies to entities and events.
- Header: mockup A — split button with the version, environment list in its dropdown, icon-only actions.
- Subjects without a product (enterprise-level schemas) publish through a **tenant default workflow**, set in Settings ›
  Deployments, under the same rules.

## Settled after the builder check (my calls)

- **One resolver for "first environment".** The default workflow of the subject's product (`isDefault`, active), else the tenant's
  default workflow; a tenant-level entity uses the tenant's default directly. The first environment is that workflow's
  `environment`. Entity-scoped workflows never override it. The menu lists the workflow's environment list (GitOps stages, else tenant
  environments) in order and marks the first environment; when the workflow's environment is not first in that list it is still
  the one Publish delivers to. Publish, header, menu and pin rule all call this resolver.
- **One run per Publish.** `previewDeployment` already bundles every target of the workflow into one run (one PR, or one registry
  delivery); the version is published when that run is confirmed.
- **Runs point at their version.** `DeploymentRun` gains `entityVersionId?` / `eventSpecVersionId?`; the record copies it.
- **No second Publish while a PR is open** for the subject on its first environment: the button shows "Publishing 1.1.0" with a
  link to the PR and a "Stop waiting" action. "Stop waiting" marks the run `prState = abandoned` (the PR itself is left for the user
  to close; the menu says so). An abandoned PR is still checked: a later merge is recorded unless a newer delivery reached the
  environment first. A queued delivery (no worker picked it up) is pending too, and Stop waiting cancels it. This also prevents the open snapshot from being updated in place under an open PR.
- **PR status is refreshed two ways:** by the worker (`scripts/deployment-worker.mjs` → `processDueDeployments`, bounded batch,
  oldest first), and on demand when the subject's page loads and a PR is open (as `refreshDeploymentReceipt` does today, with
  the viewer's credentials), so local setups without the worker still see merges. A failed check keeps the run open and the
  button shows "couldn't check PR status · last checked …".
- **Pins:** every pin is checked (no grandfathering, beta): an existing event that pins a version not on its subject's first
  environment is blocked from publishing until that subject is delivered. The rule uses the referenced subject's own product.
- ~~**Manual records** are allowed for environments other than the first.~~ *Revision 2026-11-30: no manual records on any
  environment; environments keep every version that reached them, so no write replaces another.*
- **Release on promotion** (*revision 2026-11-30: on the first promotion, whatever the environment is called*): promoting a
  snapshot to a production environment releases it first, then delivers. If delivery is
  refused or the PR never merges, the version stays released and the menu shows production without it. When the workflow order
  has no production environment, the Versions tab keeps its Release action.
- **"Unpublished changes"** = the draft differs from the latest version (today's `hasUnpublishedChanges`) or the latest version is
  not on the first environment. The next label comes from the existing previews' planners (`previewPublish` for entities,
  `gatherPublishFacts` + `planVersionedPublish` for events), which do not compile.

## Earlier calls (the builder can revisit)

- The environment list follows the default workflow's order (GitOps stages, else tenant environments).
- ~~Promotion to production performs the release~~ (*revision 2026-11-30: the first promotion performs it*); the separate Release
  button goes.
- Pins require a record on the first environment; an open PR is not enough.
- Existing versions without a record show as "not on dev"; no backfill from old runs.
- The PR merge check lives in the existing deployment worker (polling), not a new webhook.

## Left to the builder

- Exact component structure, tooltip component, test ids.
- Poll batch size and back-off for PR status.
- Wording of refusals beyond the ones above.

## Delivery in two plans

Entity delivery is per format and needs each target generated and published first (today in the entity page's actions), so the
work ships in two plans:

1. **Foundations + events:** `EnvironmentDeployment`, tenant default workflow, the resolver, record writes (registry success, Git
   merge), Publish = deploy for events, the header, promotion = release for events, manual records rule.
2. **Entities + pins:** target generation moved into a service, Publish = deploy for entities and the entity header, the pin rule
   for events and entities, GitOps environment PRs writing records.

## Environment lifecycle (2026-11-30)

Decided by the user on 2026-11-30. Applies to entities and events, generic Git, GitOps, registry and API workflows alike.

1. **Environments are an ordered pipeline**, each mapped to one Git branch (GitOps stage branch, else the environment's configured
   branch, else a branch named after it). The workflow's environment is the first one.
2. **New content enters only the first environment, only through Publish**, as a snapshot (`1.1.0_snapshot`). There it is tested.
   While it has not been promoted, republishing updates the same snapshot in place.
3. **Availability is automatic.** A version is available on an environment once its PR merges into that environment's branch (a
   registry or API delivery: once it succeeds). There is no manual "record an environment deployment" on any environment.
4. **Promotion moves a version one environment up and changes nothing in it**, with one exception: the **first promotion** (first
   environment → second) releases the snapshot, dropping the suffix (`1.1.0_snapshot` → `1.1.0`). That is the only point where a
   version's name changes. Every later promotion carries the same released files to the next branch.
5. **Environments accumulate.** A promoted version is available on the higher environment in addition to the versions already
   there. Nothing is removed from an environment by a promotion.
6. **Above the first environment nothing is edited.** A change means a new Publish (a new snapshot on the first environment) and a
   new promotion chain.
7. **Only the environment's own branch counts** (decided 2026-11-30). A deployer may send one PR to another base branch (created
   from the environment's branch if missing), but that PR is a dead end: its merge does not put the version on the environment, and
   no later environment takes the version from it.

Consequences: a version can be promoted to environment N only when it is available on N-1; every environment after the first
holds released versions only (the "production takes releases only" rule becomes "only the first environment takes snapshots").

Further decisions (user, 2026-11-30):

- **Both Super Schema and the repository's pipeline open promotion PRs**, following one standard:
  [promotion standard](../../promotion-standard.md). The branch content decides availability; PR trailers only link.
- **The first environment shows the snapshot** it tested (`1.1.0_snapshot`) after the release; the release shows from the second
  environment up.
- **A single-environment pipeline keeps the Release action** (no promotion ever happens there).

## Remaining work (2026-11-30)

What the code does today against the lifecycle above, and what has to change. Plan 2 (entities + pins) is still open on top of this.

**Done for events (2026-11-30, [event deployments page](2026-11-30-event-deployments-page-design.md)):** #1 (event manual records
removed), #3 and #4 (enforced in `previewDeployment` for events: no snapshot after the first environment, a version must be on the
environment before), #5 (`deliveredIsCurrent` ignores the release; rows show the delivered label). Entities keep gaps #1, #3, #4 and #5; gap #2 is done for them too (below).

**Done for events and entities (2026-12-03, migration `20261204100000_environment_deployments_accumulate`):** #2 (environments accumulate). Promotion on the event page is now the board: see [event deployments board](2026-12-03-event-deployments-board-design.md).

| # | Gap | Today | Needed |
|---|---|---|---|
| 1 | Manual records | **Record an environment deployment** panel (`DeploymentWorkflowsTab`), `EventRecordedDeployments`, `recordEventDeploymentAction` / `removeEventDeploymentRecordAction`, `event-deployment-records.service.ts`; entities: `EntityDeploymentsTab` "Recorded environments" + `markEntityDeployedAction` (writes `DeploymentRecord`). `source = MANUAL`, menu shows "recorded". | Remove all of it; drop `MANUAL` (and the `source` column if `RUN` is the only value). Remove the entity drift check and `DeploymentRecord` with it (see [Drift check](#drift-check-recommendation-2026-11-30)); the entity Target versions matrix reads `environment_deployments`. |
| 2 | ~~Environments accumulate~~ **done 2026-12-03** (events and entities) | `environment_deployments` unique per (subject, environment); `recordEnvironmentDeployment` deletes the old row. | Unique per (subject, environment, version); no delete except a snapshot rewriting its own row. Header/menu show the newest per environment; production-use and the pin rule ask "any available version". Migration. |
| 3 | Release on first promotion | Release required only when the target is a *production* environment (`isProductionEnvironment` in `previewDeployment`, `releaseNeeded` in `DeploymentWorkflowsTab`), events only; Versions tab keeps **Release** when the pipeline has no production environment. | Release required when the target is any environment after the first; entities too. Refuse snapshots on every environment after the first. A single-environment pipeline keeps the Release action (decided). |
| 4 | Promotion order | Generic Git/registry/API workflows deliver any published version to any environment. Only GitOps enforces stage N-1 before N. | Deliver to environment N only versions available on N-1. The Deployments tab offers **Promote to <next>** for versions available on the previous environment instead of a free version × environment choice. The first environment is reached through Publish only. |
| 5 | Release keeps the first environment's availability | `promoteEvent` rewrites the snapshot row's label in place. The first environment's row then reads `1.1.0`, and `deliveredIsCurrent` sees `updatedAt` after the run, so the header says the first environment lacks it and Publish re-delivers. | Releasing must not take the version off the first environment, which keeps showing the snapshot (decided). Store the delivered label on each availability row (`1.1.0_snapshot` on the first environment, `1.1.0` above it) and stop `deliveredIsCurrent` treating the release as a change. |
| 6 | One promote step | Release is a separate confirmed click, then Preview delivers (preview never releases, so a cancelled preview leaves nothing behind). | One **Promote** action. Its preview renders the released files without persisting anything; Execute opens the PR; the version becomes released when the PR **merges** ([standard](../../promotion-standard.md#first-promotion-first-environment--second-release)). While that PR is open the snapshot is locked: Publish creates a new snapshot instead of updating it in place. |
| 7 | Promotion standard | Availability is written only for runs Super Schema created (worker polls their PRs). Event versions have no manifest; entity manifests have no identity or snapshot block; PRs carry a commit marker only. | Implement the [promotion standard](../../promotion-standard.md): `asyncapi.manifest.json` for events, the identity and `snapshot` block in every manifest, PR/commit trailers, a worker pass reading every environment branch (plus optional push webhook), the environment and promotion API for pipelines, and the warnings it lists. Update Event Schema Central's validator to accept the new manifest fields. |
| 8 | GitOps release | **Promote version** opens a separate release PR; stage promotion copies the canonical tree. | First stage promotion performs the release (`_snapshot` folder → released folder); later stage promotions copy unchanged. GitOps environment PRs write availability rows (already Plan 2). |
| 9 | Docs and tests | Updated 2026-11-30 to describe the lifecycle and mark these gaps. | Remove tests for manual records (`deployment-workflows-tab.test.tsx`, `environment-deployments-pglite.test.ts` MANUAL cases); add tests for accumulate, first-promotion release, order enforcement. |

## Drift check: recommendation (2026-11-30)

**What it is today.** An entity's Deployments tab has "Record an environment deployment or compare stored output". A person marks
"format F, artifact version N is on environment E" (`markEntityDeployedAction` → `DeploymentRecord`, one row per entity, format and
environment). **Check drift** then compares the stored output of version N with the stored output of the target's latest version
and flags the environment "drifted" when they differ. It never looks at Git, a registry or a running system: it only says "the
environment runs an older output than the latest one", based on a hand-entered row. Those rows also fill the entity's **Target
versions** matrix.

**Why it no longer fits.** Its only input is the manual record, which goes. Under the lifecycle, being behind the latest version is
normal (dev runs 1.3.0_snapshot while production runs 1.1.0 and 1.2.0) and is not drift. Real drift (a branch changed by hand) is
caught by the promotion standard's hash check ("changed during promotion").

**Recommendation.** Remove `DeploymentRecord`, `markEntityDeployedAction`, `checkTargetDriftAction` and the drift UI. Point the
entity Target versions matrix at `environment_deployments` (per environment: the versions available, newest first, per format from
the delivering run). Where "how far behind is this environment" is useful, show it in the matrix as "latest 1.3.0 · 2 versions
ahead", with a link to the existing version compare, not as a warning.
