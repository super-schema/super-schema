# Event deployments page: environments first

Date: 2026-11-30 · Status: built · Applies to: the event page's **Deployments** tab. Entity deployments keep their page until
Plan 2 of [publish is deploy](2026-11-26-publish-is-deploy-design.md).

Implements the [environment lifecycle](2026-11-26-publish-is-deploy-design.md#environment-lifecycle-2026-11-30) on the page where
people deliver and promote an event. Consolidates the user's page review of 2026-11-30 (ten points).

## What the user asked (consolidated)

| Review point | Decision |
|---|---|
| 1 Target versions matrix | Removed for events: an event has one target (AsyncAPI), already named in the page header. |
| 1 Environments | The primary navigation: one horizontal tab per environment, in the workflow's order, with arrows for the promotion path. Each tab shows the environment, the version it has and its branch. |
| 1 Two kinds of environment | The first environment **delivers** (PR creation, code generation, Publish). Every later environment **promotes**: it shows what it has and what the previous environment has, validates, and promotes. |
| 2 Target dropdown | Removed for events. |
| 3 Version | The primary selector, top right. Defaults to the unpublished candidate (the version the next Publish would create) when the draft has changes, else the latest published version. |
| 4 Version notice | Removed. The payload format moves into the version selector's rows; unpublished changes are the candidate row. |
| 5 Workflow selector | Top left, half width: the workflow's name and method, a menu listing the other workflows. No "Saved workflow" field, no New workflow button. |
| 6 Variables | Only the PR title and the version. The version follows the selector and is read-only unless the deployer chooses to edit it. |
| 7 Repository | One line: connection name, repository link, root folder. |
| 8 Codegen notes | The "N selected · goes to …" and header-sources lines are removed. |
| 9 Codegen language | A language selector (Java by default); languages with no installed generator are disabled; choosing one shows its generators and their configuration. Default code generation is Java. |
| 10 Record an environment deployment | Removed with its actions and service: environments come from deliveries only. |

## Second review (2026-11-30)

| Review point | Decision |
|---|---|
| Environment tabs | Spread across the full width (each tab grows), arrows between them. |
| Version, workflow, repository | Together at the top right as a key/value list (`Version`, `Workflow`, `Repository`), keys in one column. The left side names the event and the path ("Publish to dev, then promote one environment at a time"). |
| PR title | `<entity or event name>: <version> → <environment>`, the version being the one the PR carries. Applies to entities, events and Publish. |
| Base branch | Shown only on the environment's tab. The selected tab's branch has a pencil: edit it in place; ✕ goes back to the environment's branch. No separate Base branch row, no Override button. |
| Custom base branch | A branch other than the environment's is the deployer's own. If the repository lacks it, the delivery creates it from the environment's branch. Its PR is a **dead end**: merging it does not put the version on the environment, so nothing is promoted from it (every later environment refuses that version until it reaches the environment's own branch). The form, the tab and the history say so. GitOps stage branches cannot be changed. |
| Code generation language | A selection box at the right of **Generated code**, Java first. It lists every catalogued language; one with nothing usable is disabled, marked "not enabled" or "not installed", with how to make it available in its tooltip and a footer line. Choosing a language shows its generators and their options. |

## Layout

```
Deploy AccountChanged                                      Version     1.2.0 · unpublished ▾  ⟳
Publish to dev, then promote one environment at a time.    Workflow    Default AsyncAPI · Git PR · default ▾
                                                           Repository  Contracts · github.com/acme/contracts ↗ · 📁 schemas/
┌──────────────────┐   ┌──────────────────┐   ┌──────────────────┐   ┌──────────────────┐
│ dev      publish │ → │ staging  promote │ → │ integr.  promote │ → │ production promote│
│ 1.1.0_snapshot   │   │ 1.0.0            │   │ —                │   │ —                │
│ ⎇ develop      ✎ │   │ ⎇ staging        │   │ ⎇ integration    │   │ ⎇ main           │
└──────────────────┘   └──────────────────┘   └──────────────────┘   └──────────────────┘
dev (first environment): deliver
  PR title [ AccountChanged: 1.2.0 → dev ]          Version 1.2.0 ✎
  (custom branch only) This PR goes into feature/x … a dead end …
  Generated code                                     [ Java (1) ▾ ]
    ☑ Code generator  (options)
                                                        [Validate and preview]   (or: Publish 1.2.0, for the candidate)
  History on dev
staging (later environment): promote
  dev has 1.1.0_snapshot · staging has 1.0.0
  Promoting 1.1.0_snapshot releases it as 1.1.0.                          [Release v1.1.0]
  PR title [ AccountChanged: 1.1.0 → staging ]      Version 1.1.0 ✎
  Generated code: as delivered to dev
                                                        [Preview promotion to staging]
  History on staging
```

## Rules (server, events)

- **Pipeline.** A workflow's environments are its GitOps stages, else the tenant's environments, starting at the workflow's own
  environment (the first environment). Environments before it are not on this workflow's path.
- **Snapshots stay on the first environment.** A delivery of a snapshot to any later environment is refused.
- **Promotion order.** A delivery to a later environment needs the version on the environment before it.
- **Promotion copies generated code.** A promotion that does not choose generators uses the selection of the delivery that put
  the version on the previous environment.
- **A custom base branch is a dead end.** A preview with a base branch other than the environment's plans the PR as such
  (`customBaseBranch`; `createBaseBranch` when the repository lacks it, created at the environment branch's head when the delivery
  runs). Its receipt carries the branch, and its merge writes no environment row, so promotion from it is refused.
- **First environment shows the snapshot.** Each environment row shows the label it was delivered as (the run's label), so after
  the release the first environment still shows `1.1.0_snapshot`, and the release alone does not make it look out of date.

## Not in this change

One-step promote (preview renders the release without persisting it), environments keeping every version (one row per
environment for now), the promotion standard's manifest and branch scan, and entity pages. See the
[remaining work](2026-11-26-publish-is-deploy-design.md#remaining-work-2026-11-30).
