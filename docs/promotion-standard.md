# Promotion standard

Status: agreed direction 2026-11-30, **not built yet**. Standard id: `superschema.promotion/1`.

How a contract version moves through environments in a Git repository, so that Super Schema and a repository's own pipeline can
both open promotion PRs and Super Schema still knows which version is on which environment, which PR put it there, and which
snapshot it came from. The lifecycle it implements is in [deployment workflows](deployment-workflows.md#environment-lifecycle).

## Principles

1. **The branch is the truth.** A version is available on an environment when its version directory, with a valid manifest, is on
   that environment's branch. Who merged it, how (merge, squash, rebase) and through which tool does not matter.
2. **PR metadata links, it does not decide.** Trailers in the PR and commit tie a promotion to its origin for history and links.
   A promotion without trailers still counts; it is only shown with less context.
3. **Promotion copies; only the first promotion renames.** Later promotions carry byte-identical files.
4. **Super Schema renders releases.** The released files (`X.Y.Z/` from `X.Y.Z_snapshot/`) carry the version in places only the
   renderer knows (AsyncAPI `info.version`, example identities, generated code). A pipeline never strips the suffix itself, matching
   Event Schema Central, whose `promote` already refuses Super Schema-authored snapshots.

## Environments and branches

Each environment maps to one branch: the GitOps stage branch, else the environment's configured branch, else a branch named after
the environment (`Pre Prod` → `pre-prod`). The order is the tenant's environment list (or the GitOps stages). Pipelines read the
mapping from Super Schema (planned: `GET /api/v1/environments`, returning `[{ name, branch, order, first }]`) rather than keeping a
copy.

Only these branches count. A PR into any other branch (a deployer's custom base branch) is a dead end: Super Schema never records
its merge as the environment, and a pipeline must not promote from it. Super Schema's own receipts mark such a PR with
`customBaseBranch`.

## What a version directory carries

Every delivered target has one manifest at `<version-dir>/.superschema/<format>.manifest.json`. Entities already write it;
events get `asyncapi.manifest.json` (new). The standard adds the identity block below; the existing fields (`entityId`,
`artifactVersion`, `files`, `references`, …) stay.

```json
{
  "standard": "superschema.promotion/1",
  "subject": { "kind": "event", "id": "cmabc123", "path": "acme/payments/checkout/AccountChanged" },
  "format": "asyncapi",
  "version": "1.1.0",
  "stage": "released",
  "files": [
    { "path": "AccountChanged.schema.avsc", "hash": "sha256:…" },
    { "path": "generated/asyncapi/AccountChanged.event.yaml", "hash": "sha256:…" }
  ],
  "snapshot": {
    "version": "1.1.0_snapshot",
    "contentHash": "sha256:…",
    "environment": "dev",
    "pr": "https://github.com/acme/contracts/pull/41",
    "mergeCommit": "9f1c…"
  }
}
```

| Field | Rule |
|---|---|
| `subject.id` | Super Schema's id: survives renames, so detection never depends on the path alone. |
| `subject.path` | `<tenant>/<domain>/<product>/<schema>` as on the [repository layout](repository-layout.md). |
| `version`, `stage` | The directory's own name and `snapshot` or `released`. Must match the directory. |
| `files` | Every file of the target, relative to the version directory, with `sha256:` of its bytes. The manifest is not listed. |
| `snapshot` | Released versions only: the snapshot the release was rendered from and the PR that put it on the first environment. Written once, by the first promotion. |

Nothing in the manifest names the environment it sits on, so it is byte-identical on every environment after the first.

## The two kinds of promotion PR

### First promotion: first environment → second (release)

- Opened by Super Schema, or requested by a pipeline from Super Schema (planned: `POST /api/v1/promotions` with subject, version
  and target environment, returning the PR). Either way Super Schema renders the released files.
- Base: the second environment's branch. Adds `<schema>/X.Y.Z/` with `stage: released` and the `snapshot` block.
- The first environment keeps `X.Y.Z_snapshot/`; it is not renamed there. The first environment shows the snapshot it tested.
- Super Schema marks the version released when the PR **merges**, not when it opens, so a closed PR leaves it a snapshot.

### Later promotion: environment N → N+1 (copy)

- Opened by Super Schema or by any pipeline.
- Base: environment N+1's branch. Copies the version directory from environment N's branch **byte for byte**. Every `files[].hash`
  must still match.
- Never modifies or deletes a version directory already on the target branch: environments accumulate.
- References: a referenced contract (`.superschema/<format>.reference.json`, `x-superschema-payload`) must already be on the target
  branch, or be copied in the same PR from environment N (it then counts as promoted too).
- Level configuration files (`<product>.product.yaml`, …) are copied when the target branch lacks them or differs.

### PR and commit trailers (both kinds)

In the PR body, and in the merge or squash commit message (configure GitHub to use the PR description for squash commits), as
Git trailers:

```
SuperSchema-Promotion: acme/payments/checkout/AccountChanged asyncapi 1.1.0
SuperSchema-From: dev
SuperSchema-To: staging
SuperSchema-Origin-PR: https://github.com/acme/contracts/pull/41
SuperSchema-Run: 3c0e…            (only when Super Schema opened the PR)
```

One `SuperSchema-Promotion` line per subject version in the PR. Recommended branch name: `promote/<schema>-<version>-<to-env>`.
Super Schema's own deliveries keep their existing commit marker (`SuperSchema-Delivery: <run> <content-hash>`).

## How Super Schema detects availability

1. **Its own PRs:** the worker polls PRs it opened (as today) and writes availability on merge.
2. **Every branch:** the worker reads each environment branch's tree on a schedule (and on a GitHub push webhook when configured),
   finds `.superschema/*.manifest.json`, and for each manifest:
   - resolves the subject by `subject.id` (falling back to `subject.path`), ignoring and reporting unknown ones;
   - verifies `version`/`stage` against the directory and every `files[].hash`;
   - writes an availability row (subject, environment, version) if missing, linked to the PR that introduced the directory: read
     from the trailers, else GitHub's "pull requests associated with a commit" for the commit that added it.
3. A version directory removed from a branch removes its availability row and shows a warning (a rollback done in Git).

Warnings Super Schema shows, never silently fixes:

| Finding | Shown as |
|---|---|
| Version on environment N but not on N-1 | "skipped <environment>" |
| A snapshot on an environment after the first | "snapshot outside <first environment>" |
| A `files[].hash` mismatch | "changed during promotion" |
| A released version without a `snapshot` block, or one Super Schema did not release | "released outside Super Schema" |

## Pipeline checklist

- Read the environment order and branches from Super Schema.
- First promotion: ask Super Schema to open it. Do not rename `_snapshot` directories.
- Later promotion: copy the version directory from the previous environment's branch unchanged; verify `files[].hash` before
  opening the PR; add the trailers; never touch existing version directories on the target branch.
- Do nothing else for Super Schema: merging the PR is what makes the version available.
