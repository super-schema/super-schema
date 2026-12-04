# Event Deployments board: Publish goes to dev, Deployments promotes

Date: 2026-12-03 · Status: built · Applies to: the event page's **Publish** and **Deployments** tabs.
Builds on [publish is deploy](2026-11-26-publish-is-deploy-design.md) (environment lifecycle) and
[event deployments page](2026-11-30-event-deployments-page-design.md) (today's environment tabs).

## Intent

Today the **Publish** tab holds everything: a row of environment tabs (dev → staging → prod), and on each tab either the delivery
form (first environment) or a promotion form (later environments). The **Deployments** tab is a "Work in progress" placeholder.

The user wants the two jobs split:

- **Publish** is about one thing: generate the code, validate, review the PR, open it against the first environment (dev) so others
  can look at it and start testing. Publish always goes to dev.
- **Deployments** is where you see what is on each environment and move versions up. A version whose dev PR has merged can be
  picked (dragged) to staging; an open PR cannot be promoted. Promotion to staging creates a new PR into staging's branch that carries
  **only this version's changes**, squashed into one commit.

Why: the publisher and the promoter are doing different work at different times. Mixing them on one tab makes Publish noisy and makes
promotion hard to see across versions.

## What the user decided

1. Environment tabs leave **Publish**; promotion lives on **Deployments**.
2. Deployments is a board: one column per environment of the workflow's path, version cards in each column. Drag a merged card to the
   next environment to promote it.
3. Only merged (available) versions can be promoted. Open, draft, failed, or closed PRs cannot.
4. A promotion opens a PR into the target environment's branch. Nothing is written to that branch until the PR is reviewed and opened.
5. The promotion PR carries only this version's changes from the source environment, **squashed into one commit** (approach A).
   The review shows the source commits that make up the version; the promoter may leave some out.
6. Dev versions always carry `_snapshot`. The first promotion (first → second environment) removes it (`1.2.0_snapshot` → `1.2.0`).
   Later promotions carry the release unchanged. (Already the lifecycle rule; this design applies it to the squashed content.)
7. PR status is shown by colour: **green**, **yellow**, **red** (mapping below).

## Goals

1. Publish tab: first-environment delivery only, no environment tabs.
2. Deployments tab: a promotion board with drag and drop, plus a keyboard/button path that does the same.
3. Promotion PR = squash of this version's merged changes on the source environment, snapshot suffix removed on the first promotion.
4. Each environment can hold several versions (environments accumulate), so the board can show them.
5. PR status colour from GitHub: PR state, checks, mergeability.

## Non-goals

- The tenant-wide `/deployments` page. It keeps its current overview. (Assumed: the user did not ask for it; the board component
  should be reusable there later.)
- Entities. Their deployments tab stays as it is until Plan 2 of publish-is-deploy.
- Registry and API workflows on the board beyond what they do today (see Constraints).
- Rollback, approvals/gates, scheduled promotions.
- A literal `git cherry-pick` that preserves source commit history (approach B, rejected).

## Anti-goals (failure even if it works)

- Staging gets content that was never on dev: other people's changes, or code regenerated with a newer generator than the one tested.
- A version can be dragged somewhere it cannot legally go (skipping an environment, an open PR, a dead-end PR) and only fails after
  the drop.
- Colour is the only signal: every colour also has a text label and icon (accessibility).
- Publish grows back into a promotion surface.

## Approaches considered

| | Approach | Trade-off | Decision |
|---|---|---|---|
| **A** | **Squash this version's source changes.** Find the source-environment deliveries for this version, take exactly the files they changed as merged, remove `_snapshot` on the first promotion, write one commit on a branch from the target environment's branch, open a PR. | What was tested is what goes up. Reuses the GitHub trees/commits code we already have. Unticking commits can produce a mix that never existed on dev (warned). | **Picked** |
| B | Real cherry-pick: replay each source commit onto a branch from the target branch. | Keeps history 1:1. GitHub has no cherry-pick API (must emulate), conflicts when branches diverge, snapshot rename needs an extra commit. | Rejected |
| C | Keep today's behaviour: regenerate files from the stored version and open a PR into the target. | Simplest, already works. Does not pick dev's changes; a generator upgrade between environments ships untested code. | Rejected |

## Design

### Publish tab

Keeps: the header key/value list (Version, Workflow, Repository), and the first-environment delivery form as it is today (generated
code, language selector, validate and preview, review PR, open PR / add commit to PR, custom base branch on the form).

Removes: `EnvironmentTabs`, the promote mode of `DeliveryForm`, `ReleaseStep`. The page title says where it goes:
"Publish AccountActivationDecisionEvent to dev".

Adds, under the form: a short list of this event's PRs on the first environment (open ones first), each with its status colour, and
a link "See all environments on Deployments".

### Deployments tab: the board

```
AccountActivationDecisionEvent                 Workflow  Default (Git) ▾   ⟳     [Compare environments]

 dev                          →  staging                     →  prod
 main · 3 versions               release/staging · 2            release/prod · 1
┌──────────────────────────┐    ┌──────────────────────────┐   ┌──────────────────────────┐
│ 1.3.0_snapshot  🟡 Open  │    │ 1.2.0          🟡 Checks │   │ 1.1.0          🟢 Live   │
│ PR #142 · checks running │    │ PR #150 · 2/3 checks     │   │ merged 2d ago · jsen     │
├──────────────────────────┤    ├──────────────────────────┤   └──────────────────────────┘
│ 1.2.0_snapshot  🟢 Merged│ ⇢  │ 1.1.0          🟢 Live   │
│ 3 commits · [Promote →]  │    │ [Promote →]              │
├──────────────────────────┤    └──────────────────────────┘
│ 1.1.0_snapshot  🟢 Merged│
│ promoted to staging      │
└──────────────────────────┘
```

- **Columns** = the selected workflow's environment path, in order, with arrows. Column header: environment, branch, number of
  versions. Workflow selector shared with Publish (same default).
- **Cards** = one per version per environment (one or more delivery runs behind it). Newest on top. A card shows the version label,
  status chip (colour + icon + word), PR number and link, a one-line detail (checks, merged when, by whom), and what happened next
  ("promoted to staging" as a muted note).
- **Drag** a card onto the **next** column only. While dragging, the legal target column highlights; others dim. Illegal drags cannot
  start: cards that are not promotable are not draggable and say why on hover.
- **Promote → button** on each promotable card does the same as dropping (keyboard and touch). dnd-kit (already a dependency) also
  supplies keyboard dragging.
- **Drop or button** opens the promotion review dialog (below). Nothing is written until the promoter confirms.
- **Card drawer** (click a card): runs behind it, PR link, checks list, who/when, compatibility result, the squashed commit list for a
  promotion, Stop waiting / Close PR actions where they exist today.
  *Deferred, not built:* the drawer shows no compatibility result and has no Close PR action. It offers Refresh, and Stop waiting to
  viewers who can run deployments.
- **Compare environments**: pick two columns, see which versions one has that the other does not, and the file diff between the
  newest of each.
- Refresh: polls while any card is yellow (as the Publish tab does today), plus the ⟳ button.

### Promotable

A card on environment *E* is promotable to the next environment *E+1* when all hold:

- its delivery to *E* is **merged into E's own branch** (green); a PR into a custom base branch is a dead end and never promotable;
- *E+1* does not already have this version merged or open (else the card says "on staging" / "PR open on staging");
- the selected workflow has an *E+1*.

### Card identity (builder calls)

- A card = (version row, environment). Cards for the same version in different columns are linked by the version id; that is how
  "promoted to staging" is shown.
- A card's label is the label **delivered** to that environment (`DeploymentRun.artifactVersionLabel`), not the version row's current
  label. After release the dev card still reads `1.2.0_snapshot`; the staging card reads `1.2.0`.
- The snapshot label used by squash step 4 comes from the source runs' `artifactVersionLabel`, so "promote again" after a closed PR
  works without a previous plan.
- Commits and PRs for a promotion are written with the promoter's credentials (as deliveries are today), so "who" = the promoter.

### Promotion review dialog

Two steps, like Publish (cut, then review):

1. **What goes up.** Lists the source commits that make up this version on *E*: every delivery of this version that merged into
   *E*'s branch (first publish, commits added to its PR, republishes of the snapshot), newest first, all ticked. Each row: commit
   message, PR number, author, date, files changed. Unticking shows a warning: "Staging will get a combination that was never on dev."
   On the first promotion a callout says: "Releases 1.2.0_snapshot as 1.2.0."
2. **Review PR.** The prepared plan in the existing `DeliveryPlanPreview` / `GitPrPreview` (file tree and diffs against the target
   branch). Button: **Open PR to staging**. The PR title follows the existing rule: `<event>: <version> → <environment>`.

**Target edited directly (decided 2026-12-03: warn but allow).** Admins may hot-patch a higher environment's branch directly
(e.g. a hotfix on staging). Before step 2, for each path the squash writes, compare the target branch's current content with what the
target had from the last version promoted there (the newest `environment_deployments` row's run for that environment). Paths that
differ are listed in a warning: "staging changed these files since 1.1.0; this PR replaces them", each with a diff of the hot patch.
The **Open PR** button stays disabled until the promoter ticks "Replace these changes". Anyone who can promote can tick it; nothing is
blocked. A target with no previous version skips the check.

A later promotion (staging → prod) has one source commit (the staging promotion's squash). Step 1 shows it, read-only, with nothing to
untick. The dialog goes straight to step 2 when there is a single source commit.

Registry/API workflows: drag and button both work; step 1 is skipped; step 2 shows the payload preview that exists today.

Like Publish, the plan is a PREVIEWED run until confirmed; previews follow the existing fingerprint reuse rules (the selected commit
set is part of the fingerprint).

### Building the squashed content

For a promotion of version *V* from *E* to *E+1*:

1. **Collect** the delivery runs of *V* on *E* whose PRs merged into *E*'s own branch (`prState = merged`, no `customBaseBranch`).
   For a later promotion (staging → prod), the single run is the promotion PR into staging.
2. **Read** each selected run's PR from GitHub: its commits and the files each commit changed. Restrict to the paths this event owns
   under the workflow's Git root (the delivery's own layout); anything else in those commits is ignored and listed as skipped.
3. **Squash per file**: for each path, take its content as of the newest selected commit that touched it; a path deleted by that
   commit is deleted. (Content comes from the commit on the PR's head, so the repository's own merge mode, merge/squash/rebase, does
   not matter.)
4. **Release on the first promotion**: replace the exact snapshot label (`1.2.0_snapshot`) with the release label (`1.2.0`) in paths
   and contents. The review diff against *E*'s version must show only these replacements; anything else is a bug and blocks.
5. **Write** one commit on a new branch from *E+1*'s branch head with the existing GitHub trees/commits code, open the PR into *E+1*'s
   branch.
6. **On merge**, the existing PR confirmation records *V* on *E+1* (the release, after the first promotion).

The version row is released (snapshot suffix dropped) when the first-promotion PR is **opened**, the same point at which Publish cuts
its version. A promotion PR closed unmerged leaves the release cut but not on staging; the card says so and offers to promote again.
(Builder call, consistent with the Publish decision of 2026-12-04.)

### PR status colours

Every chip = colour + icon + word. Computed on the server from the run status and the PR's GitHub state.

| Colour | Word | When |
|---|---|---|
| 🟢 Green | Merged / Live | PR merged into the environment's own branch; on the newest column the newest merged card reads "Live" |
| 🟢 Green | Ready to merge | PR open, checks passed, `mergeable_state` clean (reviews satisfied) |
| 🟡 Yellow | Awaiting review | PR open, checks passed, `mergeable_state` blocked (review or other protection pending) |
| 🟡 Yellow | Open / Draft | PR open or draft, checks not finished |
| 🟡 Yellow | Delivering | run QUEUED or RUNNING |
| 🔴 Red | Checks failed | any required check failed |
| 🔴 Red | Conflict | PR not mergeable (merge conflict) |
| 🔴 Red | Closed | PR closed without merging |
| 🔴 Red | Failed | delivery run FAILED |
| ⚪ Grey | Dead end | PR into a custom base branch |
| ⚪ Grey | Stopped waiting | run abandoned (Stop waiting) |

Checks (builder calls): every check run and commit status on the PR head counts; no branch-protection lookup. `neutral` and
`skipped` count as passed. A PR with no checks at all counts as checks passed. Registry/API runs: SUCCEEDED = 🟢 "Delivered",
QUEUED/RUNNING = 🟡, FAILED = 🔴. "Live" = the newest merged card in **each** column.

Today `GitHubClient.prStatus` reads only open/draft/merged/closed. It must also read check results (check runs + commit statuses for
the PR head) and `mergeable`/`mergeable_state`, and the confirmation job stores them on the run receipt so the board does not call
GitHub per card on render.

### Data changes

- **Environments accumulate** (gap #2 of publish-is-deploy): `environment_deployments` becomes unique per (subject, environment,
  version); `recordEnvironmentDeployment` stops deleting the previous row except a snapshot replacing its own row. Header, menus, and
  the pin rule read "newest per environment" / "any available version". Migration authored against PostgreSQL.
- **Run receipt** gains: `checks` (summary: passed/failed/pending counts, overall), `mergeable`, `headSha`, `mergeCommitSha`.
- **Promotion plan** (snapshot of a PREVIEWED promotion run) gains: `sourceEnvironment`, `sourceRunIds`, `selectedCommits`,
  `skippedPaths`, `releasedFrom` (snapshot label) when it releases.

## Constraints

- Git workflows only get the squash path. Registry/API workflows have no commits; their cards still show on the board and their
  promotion stays today's (deliver the stored version to the next environment), with the same green/yellow/red mapping from run status.
- GitOps stage branches (`gitops-stage` destinations) stay read-only for base-branch edits, as today.
- Tab styling follows the four-level tab hierarchy; the board is not a tab row.
- Beta: no compatibility shims; remove the promote mode from the Publish tab outright.
- Both DB providers (PGlite and PostgreSQL) must pass the migration.

## Left to the builder

- Finding every reader that assumes one `environment_deployments` row per environment (header, menus, pin rule,
  `deliveredIsCurrent`, deployment workspace) and moving it to "newest per environment".
- Card density, drawer layout, compare view layout, exact copy beyond what is quoted here.
- How GitHub reads are batched and cached (rate limits), and how often the confirmation job refreshes checks.
- Whether skipped paths (step 2) block or only warn, if the list is non-empty for a normal delivery.
- Test split (unit for squash and colour mapping, PGlite integration for accumulate + promotion recording, e2e for drag and button
  promotion).
