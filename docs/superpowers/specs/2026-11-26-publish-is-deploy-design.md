# Publish is deploy: one step to make a version usable

Date: 2026-11-26 · Status: draft for approval · Applies to: schemas (entities) and event specs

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
- **Higher environments are promotions.** Stage, production… receive a version already on the first environment. Promoting to a
  production environment is what turns a snapshot into a release.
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
| `source` | `RUN` (written by a delivery) or `MANUAL` (recorded by a person, as `recordEventDeployment` does today) |
| `runId?` | the run that delivered it (`source = RUN`) |
| `recordedBy`, `recordedAt` | |

Unique per (subject, environment): the row is the *current* version on that environment, upserted. History stays in
`DeploymentRun`. Existing `event_deployment_records` rows migrate as `MANUAL`.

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
- **Manual records** keep working for events and become available for entities (same rules: production takes releases only).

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
- **Manual records** are allowed for environments other than the first; the first environment is written by deliveries only.
  Per environment the latest write wins.
- **Release on promotion:** promoting a snapshot to a production environment releases it first, then delivers. If delivery is
  refused or the PR never merges, the version stays released and the menu shows production without it. When the workflow order
  has no production environment, the Versions tab keeps its Release action.
- **"Unpublished changes"** = the draft differs from the latest version (today's `hasUnpublishedChanges`) or the latest version is
  not on the first environment. The next label comes from the existing previews' planners (`previewPublish` for entities,
  `gatherPublishFacts` + `planVersionedPublish` for events), which do not compile.

## Earlier calls (the builder can revisit)

- The environment list follows the default workflow's order (GitOps stages, else tenant environments).
- Promotion to production performs the release; the separate Release button goes.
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
