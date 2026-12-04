# Product access roles (PR author gate)

Date: 2026-12-03. Status: proposal, revised after owner review (2026-12-03).

## Intent

Teams already exist outside Super Schema: every employee on a team holds an IAM role that represents that team, and at
least one such role matches a product team closely. A product names the IAM roles a person must hold to change it, and
a pull request touching the product passes only if every person who authored it holds them.

**Super Schema does not decide access.** It stores the roles as product configuration, writes them into the repository
where a PR check can read them, and hands the check a ready-made description of the PR: which products it touches,
the roles each requires, and every person involved. The organization writes the check itself: a script in its own PR
automation that calls its internal identity/IAM API and answers allowed or not allowed. Super Schema documents exactly
how to write that script and what it receives.

The list is empty by default. Empty means no restriction.

## Decisions (owner, 2026-12-03)

1. **The organization's automation decides.** It identifies people by GitHub username, reads the roles configured for
   the product(s) the PR touches, calls its internal API, and passes or fails the check. Super Schema provides
   configuration, a context generator and documentation; it has no resolver, no internal API client and no check run.
2. **All roles.** A person must hold every listed role (all-of), across every product the PR touches.
3. **All commits.** Every commit author on the PR is checked, plus the PR author.

## How this relates to in-app access control

| | In-app RBAC (`2026-10-24-access-control-design.md`) | Product access roles (this proposal) |
|---|---|---|
| Question | What may this signed-in user do in Super Schema? | May these people change this product in Git? |
| Decided by | Super Schema (`user_roles`) | The organization's PR check script |
| Super Schema's part | Enforcement | Configuration, PR context, documentation |

Both apply. Neither implies the other.

## Goals

1. A product can list IAM roles; default empty (no restriction).
2. The roles are product configuration: in a Git-mode tenant they live in the repository and change by PR
   (`2026-12-03-gitops-config-in-git-design.md`); in a database-mode tenant they are a product setting that Super
   Schema writes into every deployment PR for that product.
3. A pinned, credential-free GitHub Action produces an **access context** JSON for a PR: touched products, required roles
   (from the base branch), PR author, every commit with its author identity. A script needs no knowledge of Super
   Schema's layout to use it.
4. Commits Super Schema makes on a person's behalf say who that person is, so "all commits" still means people, not bots.
5. A documentation page tells an engineer everything needed to write the check: workflow setup, context schema, rules,
   examples, security pitfalls, local testing.

## Non-goals

- Calling any identity or IAM service. Mapping GitHub usernames to employees.
- Creating or requiring a GitHub check run from the Super Schema server.
- Blocking PR creation inside Super Schema based on roles.
- Domain- or tenant-level role lists (follow-up).

## Configuration

### File

`<product dir>/.config/access.yaml`, added to the allowed product `.config/` files of the config-in-git design (which
today allows only `workflow`). Created only when the list is non-empty; absent means unrestricted; deleting it removes
the restriction.

```yaml
# schemas/acme/payments/cards/.config/access.yaml
apiVersion: superschema.io/v1
kind: ProductAccess
requiredRoles:
  - roles/payments-cards-engineering
  - roles/payments-pci
```

- `requiredRoles`: opaque strings (trimmed, non-empty, at most 256 characters, no control characters), unique, sorted on
  write. Super Schema never interprets them.
- A file of its own so CODEOWNERS can protect it separately and edits never conflict with workflow edits.

### Where the file comes from

| Tenant storage | Source of truth | How it reaches the repository |
|---|---|---|
| Git mode | `.config/access.yaml` in the bound repository | Edited by draft → PR (Settings screen) or by hand; synchronization projects it to the product row |
| Database mode | `Product.requiredRoles` | Every deployment PR for the product writes the file when non-empty and deletes it when emptied, exactly as level files are kept in sync |

UI: **Product → Settings → Access**, a list editor for role strings. Empty state: "No restriction. Add IAM roles to
require them on every pull request that changes this product. Your organization's PR check enforces them."

## Access context

### The action

`.github/actions/gitops-access-context` (bundled like `gitops-validate`: no install, no application credentials, never
executes code from the PR). Run in a PR workflow; writes the context file and sets outputs.

Inputs:

| Input | Default | Meaning |
|---|---|---|
| `root` | `''` | Storage root (same as `gitops-validate`) |
| `base-ref` | PR base SHA from the event | Commit whose `access.yaml` files apply |
| `head-ref` | PR head SHA from the event | Commit being judged; fetched from `refs/pull/<n>/head` when absent locally |
| `github-token` | `''` | Optional, needs `pull-requests: read`. Adds GitHub usernames and signature verification for each commit |
| `app-bot-login` | `''` | Login of the Super Schema GitHub App bot (for example `super-schema[bot]`); enables trusted actor trailers |
| `output` | `$RUNNER_TEMP/superschema-access.json` | Where the context is written |

Outputs: `context-path`, `restricted` (`true` when any touched product has roles), `complete` (`false` when identities
could not be fully determined).

The action never fails because of access: it does not decide. It fails only when it cannot build a trustworthy context
(base `access.yaml` unparseable, refs missing), so a broken configuration fails closed.

### Rules the context applies

- **Touched products:** every changed path (`git diff --no-renames base...head`, so both sides of a move count) whose
  first three segments under the root are non-dot directories: `<tenant>/<domain>/<product>/…`. Files directly in a
  tenant or domain folder belong to no product.
- **Roles from the base branch.** A product that exists in the base uses the base's `access.yaml`; a product created by
  the PR uses the head's. A PR that loosens or deletes `access.yaml` is therefore judged by the rule it changes.
- **People:** the PR author, plus the author of every commit in `base..head`. Committers are reported but not listed as
  people (GitHub's `web-flow` commits UI edits and merges).
- **Commits made by Super Schema** carry trailers naming the person (below). When `app-bot-login` is set and such a
  commit is authored by that bot and verified by GitHub, the context lists the named person instead of the bot.
- **Required roles for the PR:** the union of every touched product's roles. Every person must hold all of them.

### Shape (version 1)

```json
{
  "version": 1,
  "repository": "acme/contracts",
  "root": "schemas",
  "pullRequest": {
    "number": 42,
    "baseSha": "1f…",
    "headSha": "9c…",
    "author": { "login": "jdoe", "id": 1234, "type": "User" }
  },
  "restricted": true,
  "requiredRoles": ["roles/payments-cards-engineering", "roles/payments-pci"],
  "products": [
    {
      "path": "schemas/acme/payments/cards",
      "tenant": "acme", "domain": "payments", "product": "cards",
      "accessFile": "schemas/acme/payments/cards/.config/access.yaml",
      "rolesFrom": "base",
      "requiredRoles": ["roles/payments-cards-engineering", "roles/payments-pci"],
      "changedPaths": ["schemas/acme/payments/cards/card/card.yaml"]
    }
  ],
  "people": [
    { "login": "jdoe", "email": "jdoe@acme.com", "sources": ["pr-author", "commit:9c…"] }
  ],
  "commits": [
    {
      "sha": "9c…",
      "author": { "name": "J Doe", "email": "jdoe@acme.com", "login": "jdoe" },
      "committer": { "name": "GitHub", "email": "noreply@github.com", "login": "web-flow" },
      "verified": true,
      "actor": null
    }
  ],
  "complete": true,
  "warnings": []
}
```

- `rolesFrom`: `base`, `head` (new product) or `none` (no file: unrestricted, `requiredRoles` empty).
- `login` is `null` when unknown (no token, or the commit e-mail is not linked to a GitHub account). Scripts must treat a
  person without a login as not allowed unless they resolve e-mail themselves.
- `verified`: GitHub's signature verification; `null` without a token.
- `actor`: `{ "login", "email", "trusted" }` from Super Schema trailers, or `null`.
- `complete: false` when the token was absent or GitHub truncated the commit list (more than 250 commits); `warnings`
  says why.
- A JSON Schema ships next to the action (`access-context.schema.json`).

## Commits on a person's behalf

Every commit Super Schema writes (GitOps change sets, deliveries, promotions, deployment PRs) appends trailers after its
existing marker when the acting user is known:

```text
SuperSchema-Actor: jdoe
SuperSchema-Actor-Email: jdoe@acme.com
```

`SuperSchema-Actor` is the user's linked GitHub login (`GitUserLink.login`) and is omitted when the user has not linked
GitHub. Commits made with the user's own token are already authored by them; the trailers are added anyway for
uniformity. Trailers are only trusted by the context when the commit is GitHub-verified and authored by `app-bot-login`;
anyone can type a trailer into their own commit.

## What the check script must do (documented contract)

1. Read the context file. Pass immediately when `restricted` is `false`.
2. Fail when `complete` is `false` unless the organization accepts e-mail-only identities.
3. For each entry in `people`: fail when `login` is `null` (or resolve by e-mail), otherwise ask the internal API whether
   that person holds **every** role in `requiredRoles`.
4. Fail on any API error or timeout (fail closed). Print, per denied person, the roles they lack; never print tokens.
5. Exit 0 only when every person holds every role.

Bot authors other than the trusted Super Schema bot (for example dependency bots) appear in `people` with their bot login;
the script decides whether to allow them.

## Security requirements for the workflow (documented)

- **The PR must not be able to change its own check.** Use `pull_request_target` (the workflow comes from the base
  branch) or an organization-required workflow / ruleset. A plain `pull_request` workflow can be edited inside the PR.
- **Never execute code from the PR head** in that workflow: check out the base, let the action read the head through
  Git objects only, and keep the check script in the base branch (or another repository).
- Mark the check **required** in branch protection or a ruleset; otherwise it is advisory.
- Commit author identity is client-supplied. Organizations needing stronger guarantees should require signed commits and
  have the script reject `verified: false`.
- The internal API credential is a repository/organization secret, available to `pull_request_target`; runners must be
  able to reach the API (often self-hosted).

## Changes this implies

- `src/lib/gitops/product-access.ts`: access file model (parse, serialize, path).
- `Product.requiredRoles` column; product settings UI; deployment PRs write/delete the file.
- `src/lib/gitops/access-context.ts` + `scripts/gitops-access-context.ts` + the bundled action and JSON Schema.
- `gitops-validate` validates `access.yaml` syntax.
- Actor trailers in both commit writers.
- Git mode: config-in-git registers `ProductAccess`; projection and draft saving use its mechanisms.
- Docs: new `docs/access-roles.md` (the script author's guide), `docs/repository-layout.md`, `docs/gitops-storage.md`.

## Follow-ups (out of scope)

- Domain/tenant default role lists.
- Separate role lists per action (author content vs promote to production).
- Including `Co-authored-by` trailers as people.
