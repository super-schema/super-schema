# Product access roles: writing the PR access check

A product can name the IAM roles a person must hold to change it. Super Schema stores the list and puts it in your
repository. **Your organization writes the pull request check that enforces it.** This page tells you everything you need to
write that check: the workflow, what the check script receives, the rules it must follow, two working examples, the
security pitfalls and how to test it locally.

Design: [superpowers/specs/2026-12-03-product-access-roles-design.md](superpowers/specs/2026-12-03-product-access-roles-design.md).

## What Super Schema provides

**A file per product.** `<product dir>/.config/access.yaml`, for example `schemas/acme/payments/cards/.config/access.yaml`:

```yaml
apiVersion: superschema.io/v1
kind: ProductAccess
requiredRoles:
  - roles/payments-cards-engineering
  - roles/payments-pci
```

`requiredRoles` holds opaque strings: trimmed, 1 to 256 characters, no control characters, unique, sorted when Super Schema
writes them. Super Schema never interprets them; they mean whatever your IAM API says they mean. The file exists only when
the list is not empty. No file means the product is unrestricted.

**Where the file comes from** depends on the tenant's storage mode:

| Tenant storage | Source of truth | How the file reaches the repository |
|---|---|---|
| Database mode | The product's required roles setting in Super Schema | Every deployment PR for the product writes the file when the list is not empty and deletes it when the list is emptied. Super Schema owns the file: it overwrites hand edits on the next deployment PR |
| Git mode | `.config/access.yaml` in the bound repository | You edit it by hand in the repository, by pull request. Super Schema does not read or show it for Git-mode tenants yet, and its deployment PRs never write or delete it |

**An action that describes the PR.** The bundled action `.github/actions/gitops-access-context` reads Git objects (and,
with a token, the list of the PR's commits from GitHub) and writes a JSON **access context**: which products the PR touches,
the roles each requires, and every person involved. It needs no install, holds no Super Schema credentials and never runs
code from the PR.

**Super Schema never decides.** It does not call an identity service, does not know your employees and creates no check
run. The action fails only when it cannot build a trustworthy context. The decision is made by your script.

The rules are fixed:

- **All roles.** Each person must hold every role in the context's top-level `requiredRoles`, which is the union of the
  roles of every product the PR touches.
- **All commits.** Every commit author is checked, plus the PR author.

## Set up the workflow

Install a workflow like this in the contract repository. Pin the action to an approved revision (or vendor it).

```yaml
name: Access check
on:
  pull_request_target:
    types: [opened, synchronize, reopened, edited, ready_for_review]

permissions:
  contents: read
  pull-requests: read

jobs:
  access:
    runs-on: ubuntu-latest # use a runner that can reach your internal API, often self-hosted
    steps:
      # The base branch only. Never check out the PR head in this workflow.
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - id: access
        uses: super-schema/super-schema/.github/actions/gitops-access-context@<approved-revision>
        with:
          root: schemas # use '' for repository-root mode
          github-token: ${{ github.token }}
          app-bot-login: super-schema[bot] # the login of your Super Schema GitHub App bot

      # Your script lives in the base branch (or another repository).
      - name: Check access
        run: ./.github/scripts/check-access.sh "${{ steps.access.outputs.context-path }}"
        env:
          INTERNAL_API_URL: https://iam.internal.example.com
          INTERNAL_API_TOKEN: ${{ secrets.INTERNAL_API_TOKEN }}
```

Action inputs (all optional):

| Input | Default | Meaning |
|---|---|---|
| `root` | `''` | Storage root, as for `gitops-validate`. Empty means the whole repository |
| `base-ref` | PR base SHA from the event | Commit whose `access.yaml` files apply |
| `head-ref` | PR head SHA from the event | Commit being judged. When it is not present locally (fork PRs), the action fetches `refs/pull/<n>/head` |
| `github-token` | `''` | Needs `pull-requests: read`. Lists the PR's commits to add GitHub logins and signature verification. Without it the context is incomplete |
| `app-bot-login` | `''` | Login of the Super Schema GitHub App bot. Turns on trusted actor trailers (see below) |
| `output` | `superschema-access.json` in the runner temp directory | Where the JSON is written |

Outputs: `context-path` (the file), `restricted` (`true` or `false`) and `complete` (`true` or `false`), the same as the two
fields of the JSON.

Then **mark the job required** in branch protection or a repository ruleset. Until you do, the check is advisory. See the
security checklist below for why the trigger is `pull_request_target`.

## What the script receives

The action writes one JSON file, version 1. A JSON Schema is shipped next to the action:
[`.github/actions/gitops-access-context/access-context.schema.json`](../.github/actions/gitops-access-context/access-context.schema.json).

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

Fields:

| Field | Meaning |
|---|---|
| `version` | Always `1` |
| `repository`, `root` | `owner/name` from the workflow environment (empty when it is not set) and the storage root as given |
| `pullRequest.number`, `baseSha`, `headSha` | The PR and the commits that were compared. SHAs are resolved, never branch names |
| `pullRequest.author` | `{ login, id, type }`, or **`null`** when the run has no pull request event and no `--pr-author` (a local run); with `--pr-author` it is `{ login, id: 0, type: "User" }`. `type` is GitHub's account type, for example `User` or `Bot` |
| `restricted` | `true` when any touched product has at least one required role |
| `requiredRoles` | Union of the roles of every touched product, sorted. **Every person must hold all of them** |
| `products` | The products the PR touches. A product is touched by any changed path under `<root>/<tenant>/<domain>/<product>/…` where the three folder names do not start with a dot. Files directly in a tenant or domain folder belong to no product. Both sides of a move count |
| `products[].path`, `tenant`, `domain`, `product` | Where the product lives |
| `products[].accessFile` | Path of the product's `access.yaml` |
| `products[].rolesFrom` | `base` (the product exists in the base branch: its file applies), `head` (the PR creates the product: the PR's file applies) or `none` (no file: unrestricted, `requiredRoles` empty) |
| `products[].requiredRoles` | The roles from that file |
| `products[].changedPaths` | Changed paths inside the product, sorted |
| `people` | Everyone to check: the PR author plus the author of every commit in `base..head`, deduplicated by login (by e-mail when there is no login; a person with neither stays listed once per commit). The Super Schema bot is left out when it opened the PR for people (see below). Sorted by login; people without a login come last, sorted by e-mail |
| `people[].login` | GitHub username, or `null` when unknown: no token, or the commit e-mail is not linked to a GitHub account |
| `people[].email` | Commit e-mail; `null` for the PR author unless a commit also names them |
| `people[].sources` | `pr-author` and/or `commit:<sha>` entries |
| `commits` | Every commit in `base..head`, oldest first |
| `commits[].author`, `committer` | `{ name, email, login }`; `login` is `null` without a token or an account link. Committers are reported but never listed in `people` (GitHub's `web-flow` commits UI edits and merges) |
| `commits[].verified` | GitHub's signature verification: `true` or `false`; `null` when there is no token or GitHub did not list the commit |
| `commits[].actor` | `{ login, email, trusted }` from Super Schema trailers (see below), or `null`. `login` and `email` are `null` when their trailer is missing |
| `complete` | `false` when identities could not be fully determined (see below) |
| `warnings` | Why `complete` is `false` |

**The roles come from the base branch.** A product that exists in the base is judged by its base `access.yaml`, so a PR that
loosens or deletes the file is judged by the rule it changes. A product the PR creates is judged by the file in the PR.

### When `complete` is `false`

`complete` is `false` with one of these warnings:

| Warning | Cause |
|---|---|
| `No github-token: commit logins and signatures unavailable` | The action ran without `github-token`. People can only be identified by commit e-mail |
| `GitHub listed <n> of <total> commits` | GitHub lists at most 250 commits of a PR; the PR has more |
| `GitHub did not list <n> commit(s) in the pull request` | Commits in `base..head` that the GitHub listing did not include, so their logins and signatures are unknown |
| `No pull request event: PR author unknown` | A run without a pull request event and without `--pr-author` (`pullRequest.author` is `null`) |

### Commits Super Schema makes for a person

Commits Super Schema writes for a signed-in user (GitOps change sets, deliveries, promotions, deployment PRs) are authored by
the Super Schema GitHub App bot. They end with these trailers:

```text
SuperSchema-Actor: jdoe
SuperSchema-Actor-Email: jdoe@acme.com
```

`SuperSchema-Actor` is the user's linked GitHub login and is left out when the user has not linked GitHub.
`SuperSchema-Actor-Email` is the user's e-mail address in Super Schema.

Anyone can type a trailer into their own commit, so the context trusts one only when the commit is **GitHub-verified**
(`verified` is `true`) **and authored by `app-bot-login`**. For a trusted commit, `people` lists the person named in the
trailers instead of the bot, and `commits[].actor.trusted` is `true`. An untrusted trailer still shows up in
`commits[].actor` with `trusted: false` and does not change `people`.

Only the final paragraph of a commit message counts as trailers, and only when every line of it is a `Key: value` line, so
text in a title or body cannot pass for one. Super Schema collapses line breaks in titles to spaces when it writes a commit.

**The bot as PR author.** Every PR Super Schema opens lists the bot as `pullRequest.author`. When `app-bot-login` is set,
the PR author is that bot, the PR has at least one commit and **every** commit has a trusted actor, the bot is not added to
`people` as `pr-author`: the people are the trusted actors. In every other case the bot stays in `people` and your script
decides. That includes PRs whose commits carry no trailers because no user acted (artifact deliveries after a source merge,
owners sync). Deny or allow the bot explicitly by login in your script; do not blanket-allow bots, and do not deny every PR
that Super Schema opens.

## What the script must do

1. Read the context file. Pass immediately when `restricted` is `false`.
2. Fail when `complete` is `false` unless your organization accepts e-mail-only identities.
3. For each entry in `people`: fail when `login` is `null` (or resolve it by e-mail yourself), otherwise ask your internal API
   whether that person holds **every** role in `requiredRoles`.
4. Fail on any API error or timeout (fail closed). Print, per denied person, the roles they lack; never print tokens.
5. Exit 0 only when every person holds every role.

If the action itself fails, the workflow step fails and so does the check, which is the safe result. The action exits 1
and writes no output file when:

- a base `access.yaml` cannot be parsed, or a Git command (`diff`, `show`, `rev-list`, `ls-tree`, `fetch` of the PR ref) fails;
- `base-ref` or `head-ref` cannot be resolved (`Cannot resolve base-ref: …`, `Cannot resolve head-ref: …`), or both are
  missing without a pull request event (`base-ref and head-ref are required (no pull request event)`);
- `root` is invalid, `--pr-number` is invalid, or the event file cannot be read;
- GitHub answers with a non-2xx status (`GitHub API <status> for <path>`), or GitHub cannot be reached;
- `github-token` is set but there is no pull request event and no `--pr-number`
  (`--pr-number is required with github-token when there is no pull request event`).

The list is not exhaustive: any failure to build the context exits 1.

Bot authors other than the trusted Super Schema bot, such as dependency bots, appear in `people` with their own bot login.
The script decides whether to allow them. The examples below do not special-case them, so they ask your API.

## Examples

Both examples call a placeholder `POST $INTERNAL_API_URL/check` with `{ "login": "...", "roles": [...] }` and expect
`{ "allowed": true|false, "missing": [...] }`. Replace the endpoint, authentication and answer format with your own. Both
fail closed on HTTP errors, timeouts and `complete: false`, and neither prints the token.

### Bash with `jq` and `curl`

Save as `.github/scripts/check-access.sh` in the base branch. It takes the context path as its first argument.

```bash access-check
#!/usr/bin/env bash
set -euo pipefail

ctx="${1:-${ACCESS_CONTEXT:-}}"
[ -n "$ctx" ] || { echo "pass the context path as the first argument or set ACCESS_CONTEXT" >&2; exit 1; }
: "${INTERNAL_API_URL:?}" "${INTERNAL_API_TOKEN:?}"

# Fail closed on anything unreadable or unexpected: a failed jq inside [ ] would otherwise look like "not restricted".
jq -e '
  (.restricted | type == "boolean") and (.complete | type == "boolean")
  and (.requiredRoles | type == "array") and (.warnings | type == "array")
  and (.people | type == "array")
  and all(.people[]; .login == null or (.login | type == "string"))
' "$ctx" >/dev/null 2>&1 || { echo "unreadable or unexpected access context" >&2; exit 1; }

# 1. Unrestricted (explicitly false): nothing to check.
if jq -e '.restricted == false' "$ctx" >/dev/null; then
  echo "No product touched by this PR requires roles."
  exit 0
fi

# 2. Fail when identities are incomplete.
if ! jq -e '.complete == true' "$ctx" >/dev/null; then
  echo "Access context is incomplete:"
  jq -r '.warnings[] | "  - " + .' "$ctx"
  exit 1
fi

# Restricted but nobody to verify, or no roles listed: something is wrong.
if ! jq -e '(.people | length > 0) and (.requiredRoles | length > 0)' "$ctx" >/dev/null; then
  echo "Restricted PR with no people or no required roles in the context"
  exit 1
fi

roles="$(jq -c '.requiredRoles' "$ctx")"
echo "Required roles: $(jq -r '.requiredRoles | join(", ")' "$ctx")"
failed=0

# 3. One call per person, 4. failing closed on every error.
# The credential goes to curl as a header file on a pipe, never on the command line.
while IFS= read -r person; do
  login="$(jq -r '.login // empty' <<<"$person")"
  if [ -z "$login" ]; then
    echo "DENIED  $(jq -r '.email // "unknown person"' <<<"$person"): no GitHub login"
    failed=1
    continue
  fi
  body="$(jq -nc --arg login "$login" --argjson roles "$roles" '{login: $login, roles: $roles}')"
  if ! answer="$(curl -sS --fail --max-time 10 -X POST \
        -H @<(printf 'Authorization: Bearer %s\n' "$INTERNAL_API_TOKEN") \
        -H "Content-Type: application/json" \
        -d "$body" "$INTERNAL_API_URL/check")"; then
    echo "DENIED  $login: the access API call failed"
    failed=1
    continue
  fi
  if jq -e '.allowed == true' <<<"$answer" >/dev/null 2>&1; then
    echo "OK      $login"
  else
    echo "DENIED  $login: missing $(jq -r '(.missing // []) | join(", ")' <<<"$answer" 2>/dev/null || echo "unknown roles")"
    failed=1
  fi
done < <(jq -c '.people[]' "$ctx")

# 5. Exit 0 only when everyone passed.
exit "$failed"
```

### Node

Plain Node 18 or later, no dependencies, an ES module (save it as `check-access.mjs`). It reads the context path from the first
argument or `ACCESS_CONTEXT`, the API from `INTERNAL_API_URL` and the credential from `INTERNAL_API_TOKEN`.
The test suite extracts and runs this exact block and the Bash one above (`tests/unit/docs/access-roles-example.test.ts`).

```js access-check
import { readFileSync } from "node:fs";

const path = process.argv[2] ?? process.env.ACCESS_CONTEXT;
const apiUrl = process.env.INTERNAL_API_URL;
const token = process.env.INTERNAL_API_TOKEN;
if (!path || !apiUrl || !token) {
  console.log("Usage: check-access.mjs <context.json>, with INTERNAL_API_URL and INTERNAL_API_TOKEN set");
  process.exit(1);
}

// Fail closed on anything unreadable or unexpected.
let ctx;
try {
  ctx = JSON.parse(readFileSync(path, "utf8"));
} catch {
  console.log("Unreadable access context");
  process.exit(1);
}
if (
  typeof ctx?.restricted !== "boolean" ||
  typeof ctx.complete !== "boolean" ||
  !Array.isArray(ctx.requiredRoles) ||
  !Array.isArray(ctx.warnings) ||
  !Array.isArray(ctx.people)
) {
  console.log("Unexpected access context");
  process.exit(1);
}

// 1. Unrestricted (explicitly false): nothing to check.
if (ctx.restricted === false) {
  console.log("No product touched by this PR requires roles.");
  process.exit(0);
}

// 2. Fail when identities are incomplete.
if (!ctx.complete) {
  console.log("Access context is incomplete:");
  for (const w of ctx.warnings) console.log(`  - ${w}`);
  process.exit(1);
}

// Restricted but nobody to verify, or no roles listed: something is wrong.
if (ctx.people.length === 0 || ctx.requiredRoles.length === 0) {
  console.log("Restricted PR with no people or no required roles in the context");
  process.exit(1);
}

console.log(`Required roles: ${ctx.requiredRoles.join(", ")}`);

// Replace with your own call. Throw on anything unexpected: the caller treats it as a denial.
async function check(login, roles) {
  const res = await fetch(`${apiUrl}/check`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ login, roles }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`access API answered ${res.status}`);
  const answer = await res.json();
  return { allowed: answer.allowed === true, missing: Array.isArray(answer.missing) ? answer.missing : [] };
}

let failed = false;
// 3. One call per person, 4. failing closed on every error.
for (const person of ctx.people) {
  if (!person.login) {
    console.log(`DENIED  ${person.email ?? "unknown person"}: no GitHub login`);
    failed = true;
    continue;
  }
  try {
    const { allowed, missing } = await check(person.login, ctx.requiredRoles);
    if (allowed) {
      console.log(`OK      ${person.login}`);
    } else {
      console.log(`DENIED  ${person.login}: missing ${missing.length ? missing.join(", ") : "unknown roles"}`);
      failed = true;
    }
  } catch (e) {
    console.log(`DENIED  ${person.login}: ${e instanceof Error ? e.message : "the access API call failed"}`);
    failed = true;
  }
}

// 5. Exit 0 only when everyone passed.
process.exit(failed ? 1 : 0);
```

Wire it in the workflow with `run: node ./.github/scripts/check-access.mjs "${{ steps.access.outputs.context-path }}"`.

## Security checklist

- **The PR must not be able to change its own check.** Use `pull_request_target` (the workflow file comes from the base
  branch) or an organization-required workflow or ruleset. A plain `pull_request` workflow can be edited inside the PR.
- **Never execute code from the PR head** in that workflow. Check out the base, let the action read the head through Git
  objects only, and keep the check script in the base branch or in another repository.
- **Mark the check required** in branch protection or a ruleset. Otherwise it is advisory.
- **Commit author identity is client-supplied.** If you need stronger guarantees, require signed commits and have the script
  reject any commit whose `verified` is not `true`.
- **The internal API credential is a repository or organization secret.** It is available to `pull_request_target`
  workflows, so never print it, and make sure the runner can reach the API (often a self-hosted runner).

Also protect `.config/access.yaml` with CODEOWNERS if you want a separate review for changes to the rule. Because the roles
come from the base branch, a PR cannot loosen its own requirement.

## Test locally

From a Super Schema checkout, build the bundle once and run the generator against a clone of your contract repository:

```bash
npm run gitops:build-access-context
npm run gitops:access-context -- --repo /path/to/contracts --root schemas \
  --base-ref <base-sha> --head-ref <head-sha> --output /tmp/ctx.json
```

Then run your script against the file:

```bash
INTERNAL_API_URL=https://iam.internal.example.com INTERNAL_API_TOKEN=… ./.github/scripts/check-access.sh /tmp/ctx.json
INTERNAL_API_URL=https://iam.internal.example.com INTERNAL_API_TOKEN=… node ./.github/scripts/check-access.mjs /tmp/ctx.json
```

Flags: `--repo` (default `GITHUB_WORKSPACE`, else `.`), `--root`, `--base-ref`, `--head-ref`, `--output`, `--github-token`,
`--app-bot-login`, and two for local runs without a pull request event: `--pr-author <login>` and `--pr-number <n>`. Each
falls back to the matching `INPUT_*` environment variable, except `--repo` (falls back to `GITHUB_WORKSPACE`, as above) and the last two (no fallback).

Without a pull request event and without `--pr-author`, `pullRequest.author` is `null`, `number` is `0` (unless you pass `--pr-number`) and the context is
incomplete. Without `--github-token` it is incomplete too, so your script's fail-closed branch triggers; pass
`--github-token` together with `--pr-number` to get logins and signatures. To exercise a restricted case, add a
`.config/access.yaml` to the base commit of a scratch repository.

## Troubleshooting

- **`login: null` in `people`.** The commit e-mail is not linked to a GitHub account, or the action ran without a token. Ask
  the author to add the e-mail to their GitHub account, or resolve people by `email` in your script.
- **`complete: false`.** Read `warnings` (table above). A missing token is fixed by passing `github-token` and giving the
  workflow `pull-requests: read`. A PR with more than 250 commits cannot be listed in full; squash or split it.
- **The action fails with an `access.yaml` error.** A base `access.yaml` is malformed: the message names the file. Fix it on
  the base branch. A malformed file in the PR head alone does not stop the action for products that exist in the base,
  because only the base file is read for them; `gitops-validate` reports it.
- **A bot appears in `people`.** A dependency bot, or a Super Schema commit with no acting user (an artifact delivery after a
  source merge, or an owners sync). Decide in the script whether to allow that login. A person's Super Schema commit is
  shown as the person only when it is GitHub-verified and authored by `app-bot-login`; check that the input matches the
  App's bot login exactly.
- **`Cannot resolve head-ref` on a fork PR.** The action fetches `refs/pull/<n>/head` itself; make sure the checkout
  leaves the `origin` remote in place and `fetch-depth: 0` is set.
