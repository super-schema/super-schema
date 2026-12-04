# Product Access Roles Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Products carry a list of required IAM roles that reaches the repository as `<product>/.config/access.yaml`, and a bundled GitHub Action hands the organization's own PR check script a complete access context (touched products, base-branch roles, PR author, every commit author) so the script can call its internal API and pass or fail the PR.

**Architecture:** One pure module owns the file format (`product-access.ts`); one pure module computes the context from changed paths, base/head file reads and commit identities (`access-context.ts`); a thin CLI (`scripts/gitops-access-context.ts`) does the Git and GitHub I/O and is bundled into `.github/actions/gitops-access-context/`. The roles are stored on `Product.requiredRoles`; database-mode deployment PRs write the file like level files, Git-mode tenants author it through config-in-git drafts. Commits Super Schema writes gain `SuperSchema-Actor` trailers. Super Schema never resolves roles.

**Tech Stack:** TypeScript, Next.js app router, Prisma (PostgreSQL / PGlite), zod, `yaml`, esbuild (bundling), vitest.

**Spec:** `docs/superpowers/specs/2026-12-03-product-access-roles-design.md`

## Global Constraints

- Owner decisions: the organization's automation decides; **all roles** (all-of, union across touched products); **all commits** (every commit author plus the PR author).
- File: `<product dir>/.config/access.yaml`, envelope `apiVersion: superschema.io/v1`, `kind: ProductAccess`, key `requiredRoles`. Written only when non-empty; absent = unrestricted.
- Role string: trimmed, 1–256 characters, no control characters (`/[\x00-\x1f\x7f]/`), unique; serialized sorted.
- Context `version: 1`; field names exactly as in the spec's "Shape (version 1)" block.
- Roles come from the **base** `access.yaml` when the product directory exists in the base, else from the head.
- Touched product = changed path whose first three segments under the root are non-dot directories and which has at least one more segment.
- Changed paths: `git diff --name-only -z --no-renames <base>...<head>`.
- People = PR author + every commit author; committers reported, never listed as people.
- Actor trailers: `SuperSchema-Actor: <GitUserLink.login>` (omitted when unlinked) and `SuperSchema-Actor-Email: <User.email>`, appended after the existing marker line. Trusted only when commit `verified === true` and `author.login === app-bot-login`.
- The action fails (exit 1) only when it cannot build the context; it never decides access. It never executes code from the PR head.
- GitHub pull-commit listing caps at 250 commits: when the PR's `commits` count exceeds the listed count, `complete: false` with warning `GitHub listed <n> of <total> commits`.
- Beta, no compatibility work: no shims, no feature flags.
- No new npm dependencies. Migration folder: `prisma/migrations/20261204120000_product_required_roles/` (hand-written SQL is fine; PGlite applies it via `applyPgliteMigrations`).
- After changing anything `scripts/gitops-validate.ts` or `scripts/gitops-access-context.ts` imports, rebuild and commit the bundles (`npm run gitops:build-validator`, `npm run gitops:build-access-context`).
- CI is known broken (`docs/testing/ci-status.md`); verify with `npx vitest run <path>` and `npx tsc --noEmit`.

## Review Focus

1. A PR that deletes `access.yaml` (or empties `requiredRoles`) → context still reports the base roles with `rolesFrom: "base"`; the PR does not get past a correct script. Test in Task 2.
2. A PR that moves a schema from restricted product A to unrestricted product B → both products appear (both sides of the move); `requiredRoles` includes A's roles. Test in Task 2.
3. Base `access.yaml` is malformed (hand edit merged earlier) → action exits 1 with `<path>: <message>`, no context written; the check fails closed. Test in Task 3.
4. A Super Schema delivery commit authored by the App bot → people lists the trailer's login, not the bot; the same trailers typed into a person's own unverified commit → `actor.trusted: false` and the commit author stays in people. Test in Task 2.
5. Product with roles removed in the UI (database mode) → the next deployment PR deletes the file from the destination; an unchanged role list leaves the file out of the PR. Test in Task 5.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/lib/gitops/product-access.ts` (new) | Access file path, zod schema, parse, serialize, role normalization |
| `src/lib/gitops/access-context.ts` (new) | Pure context builder and its types |
| `scripts/gitops-access-context.ts` (new) | CLI: Git reads, event payload, optional GitHub API enrichment, writes JSON + `GITHUB_OUTPUT` |
| `.github/actions/gitops-access-context/action.yml`, `access-context.cjs` (built), `access-context.schema.json` (new) | Bundled action and published JSON Schema |
| `src/lib/gitops/actor-trailers.ts` (new) | `actorTrailers(actor)` text and `parseActorTrailers(message)` |
| `src/services/commit-actor.service.ts` (new) | `resolveCommitActor(db, userId)` |
| `src/app/(dashboard)/schemas/[domainSlug]/components/ProductAccessSection.tsx` (new) | Role list editor |
| `docs/access-roles.md` (new) | Script author's guide |
| Modified | `prisma/schema.prisma`, `product.service.ts`, product types/actions, `deployment-layout.service.ts`, `render.ts`, `adapters.ts`, `provider.ts`, `deployments/github.ts`, `delivery.ts`, `content-store.ts`, `scripts/gitops-validate.ts`, `package.json`, `docs/repository-layout.md`, `docs/gitops-storage.md`, config-in-git spec/plan |

---

### Task 1: Access file model (pure)

**Files:**
- Create: `src/lib/gitops/product-access.ts`
- Modify: `scripts/gitops-validate.ts` (select and validate access files)
- Test: `tests/unit/lib/gitops/product-access.test.ts`

**Interfaces:**
- Produces:
  - `ACCESS_FILE_NAME = "access.yaml"`; `ACCESS_KIND = "ProductAccess"`.
  - `type ProductPath = { tenant: string; domain: string; product: string }`.
  - `accessFilePath(root: string, p: ProductPath): string` → `<root>/<tenant>/<domain>/<product>/.config/access.yaml` (no leading slash when root is `""`).
  - `isAccessFilePath(root: string, path: string): ProductPath | null`.
  - `normalizeRoles(roles: readonly string[]): string[]` — trim, validate, dedupe, sort; throws `GitOpsError` with `Invalid role "<r>": <reason>`.
  - `parseProductAccess(text: string): string[]` — throws `GitOpsError`.
  - `serializeProductAccess(roles: readonly string[]): string | null` — `null` for an empty list.

- [ ] **Step 1: Write failing tests**
  - `path round trip` — `accessFilePath("schemas", {tenant:"acme",domain:"payments",product:"cards"})` = `schemas/acme/payments/cards/.config/access.yaml`; `isAccessFilePath` returns the same triple; `isAccessFilePath("schemas","schemas/acme/.config/access.yaml")` = `null`; root `""` yields `acme/payments/cards/.config/access.yaml`.
  - `serialize sorts, dedupes, trims` — `serializeProductAccess([" roles/b","roles/a","roles/b"])` = `"apiVersion: superschema.io/v1\nkind: ProductAccess\nrequiredRoles:\n  - roles/a\n  - roles/b\n"`; `serializeProductAccess([])` = `null`.
  - `parse rejects` — wrong `kind` → `access.yaml must have kind ProductAccess`; unknown top-level key `roles` → `Unknown key "roles"`; role `""` → `Invalid role "": empty`; 257-char role → `Invalid role "…": longer than 256 characters`; `"a\tb"` → `Invalid role "a\tb": control character`.
  - `parse accepts empty list` — `requiredRoles: []` → `[]`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/lib/gitops/product-access.test.ts` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement** per Interfaces with zod `.strict()` and `yaml`; reuse `GitOpsError` from `src/lib/gitops/contracts.ts`. In `scripts/gitops-validate.ts` extend `select` with `isAccessFilePath(root, path)` and push `{ path, message }` for each access file `parseProductAccess` rejects (access files are excluded from `canonicalOnly`).
- [ ] **Step 4: Run** Step 2 command and `npx tsc --noEmit` — Expected: PASS.
- [ ] **Step 5:** `npm run gitops:build-validator`; **Commit** `feat(access): product access file model`.

---

### Task 2: Access context builder (pure)

**Files:**
- Create: `src/lib/gitops/access-context.ts`
- Test: `tests/unit/lib/gitops/access-context.test.ts`

**Interfaces:**
- Consumes: Task 1 `isAccessFilePath`, `accessFilePath`, `parseProductAccess`; Task 4 `parseActorTrailers(message: string): { login?: string; email?: string } | null` (write Task 4's pure helper first if executing out of order — it has no dependencies).
- Produces:
  - Types `Identity = { name: string | null; email: string | null; login: string | null }`, `CommitInput = { sha: string; message: string; author: Identity; committer: Identity; verified: boolean | null }`, `AccessContext` (spec shape, `version: 1`).
  - `buildAccessContext(input: { repository: string; root: string; pullRequest: { number: number; baseSha: string; headSha: string; author: { login: string; id: number; type: string } }; changedPaths: string[]; productExistsInBase: (p: ProductPath) => boolean; readAccess: (side: "base" | "head", path: string) => string | undefined; commits: CommitInput[]; appBotLogin?: string; complete: boolean; warnings: string[] }): AccessContext` — throws `GitOpsError("<path>: <message>")` when a used access file fails to parse.

- [ ] **Step 1: Write failing tests** (fixture: root `schemas`, product `acme/payments/cards` with base roles `["roles/x","roles/y"]`)
  - `unrestricted PR` — only `schemas/acme/acme.tenant.yaml` and `schemas/acme/.superschema/kinds/a.yaml` changed → `products: []`, `restricted: false`, `requiredRoles: []`.
  - `base roles apply` — change under `cards/` → one product, `rolesFrom: "base"`, `requiredRoles: ["roles/x","roles/y"]`, `changedPaths` lists the file.
  - `deleting access.yaml is judged by base` — changed path is the access file, `readAccess("head", …)` returns `undefined` → `rolesFrom: "base"`, roles unchanged, `restricted: true`.
  - `new product uses head` — `productExistsInBase` false, head file `["roles/z"]` → `rolesFrom: "head"`, `["roles/z"]`.
  - `no file` — product exists, no base file → `rolesFrom: "none"`, `requiredRoles: []`.
  - `move across products` — changed paths in `cards/` and `loans/` (unrestricted) → two products sorted by `path`; top-level `requiredRoles` = union sorted.
  - `people dedupe` — PR author `jdoe`; commits by `jdoe` and `asmith`; committer `web-flow` → people `[{login:"asmith",…},{login:"jdoe",sources:["pr-author","commit:<sha>"]}]` sorted by login then email; no `web-flow`.
  - `trusted actor` — commit author login `super-schema[bot]`, `verified: true`, message with trailers `SuperSchema-Actor: jdoe`, `appBotLogin: "super-schema[bot]"` → `actor: {login:"jdoe",email:…,trusted:true}`, people contains `jdoe`, not the bot.
  - `untrusted actor` — same trailers, author `mallory`, `verified: false` → `actor.trusted: false`, people contains `mallory` only.
  - `bot without appBotLogin` — bot-authored commit, `appBotLogin` undefined → `actor.trusted: false`, people contains `super-schema[bot]`.
  - `null login kept` — commit author with `login: null`, email `x@acme.com` → person `{login:null,email:"x@acme.com"}`.
  - `bad base file throws` — base file `kind: Nope` → throws `schemas/acme/payments/cards/.config/access.yaml: access.yaml must have kind ProductAccess`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/lib/gitops/access-context.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `buildAccessContext`. Product detection: strip `root/`, split, require ≥4 segments with segments 0–2 not starting with `.`. People key: `login ?? "email:" + email`.
- [ ] **Step 4: Run** Step 2 command and `npx tsc --noEmit` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(access): access context builder`.

---

### Task 3: Access context action

**Files:**
- Create: `scripts/gitops-access-context.ts`, `.github/actions/gitops-access-context/action.yml`, `.github/actions/gitops-access-context/access-context.schema.json`
- Generate: `.github/actions/gitops-access-context/access-context.cjs`
- Modify: `package.json` (scripts `gitops:build-access-context`, `gitops:access-context`)
- Test: `tests/integration/gitops/access-context-cli.test.ts`, `tests/unit/lib/gitops/access-context-schema.test.ts`

**Interfaces:**
- Consumes: Task 2 `buildAccessContext`, `CommitInput`.
- Produces: CLI flags `--repo --root --base-ref --head-ref --output --github-token --app-bot-login`; env fallbacks `GITHUB_WORKSPACE`, `INPUT_*` (as in `gitops-validate.ts`), `GITHUB_EVENT_PATH`, `GITHUB_REPOSITORY`, `GITHUB_API_URL` (default `https://api.github.com`), `GITHUB_OUTPUT`, `RUNNER_TEMP`. Outputs `context-path`, `restricted`, `complete`.
  - `package.json`: `"gitops:build-access-context": "esbuild scripts/gitops-access-context.ts --bundle --platform=node --format=cjs --outfile=.github/actions/gitops-access-context/access-context.cjs --log-level=warning"`, `"gitops:access-context": "node .github/actions/gitops-access-context/access-context.cjs"`.

- [ ] **Step 1: Write failing tests**
  - CLI test builds a temp Git repo (`git init`, commits on `main`, branch `pr` with two commits by different `GIT_AUTHOR_EMAIL`s, one touching `schemas/acme/payments/cards/card/card.yaml` and one deleting `cards/.config/access.yaml`), runs `node scripts/…` via `tsx` with `--base-ref main --head-ref pr --root schemas --output <tmp>` and a fake event file (`pull_request.number`, `user.login`, `base.sha`, `head.sha`, `commits: 2`) → JSON `restricted: true`, `products[0].rolesFrom: "base"`, two commits with `login: null`, `verified: null`, `complete: false`, `warnings` contains `No github-token: commit logins and signatures unavailable`; `GITHUB_OUTPUT` file contains `restricted=true`.
  - `malformed base fails closed` — base access file `kind: Nope` → exit code 1, stderr `schemas/acme/payments/cards/.config/access.yaml: access.yaml must have kind ProductAccess`, output file absent.
  - `pagination and truncation` — inject a fake fetch (export `run(argv, deps: { fetch })` from the script for testing) returning 250 commits for a PR whose event says `commits: 300` → `complete: false`, warning `GitHub listed 250 of 300 commits`; logins and `verified` taken from `author.login`, `committer.login`, `commit.verification.verified`.
  - Schema test: the CLI test's output validates against `access-context.schema.json` using a minimal in-test JSON Schema check (required keys and `version: 1`; no new dependency).
- [ ] **Step 2: Run** `npx vitest run tests/integration/gitops/access-context-cli.test.ts tests/unit/lib/gitops/access-context-schema.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `scripts/gitops-access-context.ts` exporting `run(argv: string[], deps?: { fetch?: typeof fetch }): Promise<number>`, with a `require.main === module` entry. Git reads mirror `gitops-validate.ts` (`execFileSync("git", …)`, `git show <sha>:<path>`, `git ls-tree -d` for `productExistsInBase`). When `head-ref` is not a local commit, run `git fetch --no-tags origin +refs/pull/<n>/head:refs/superschema/pr-head` once. Commits: `git log --format=%H%x00%an%x00%ae%x00%cn%x00%ce%x00%B%x1e <base>..<head>`. With a token: `GET /repos/{repo}/pulls/{n}/commits?per_page=100&page=k` until empty, merge by SHA. Write JSON with 2-space indent and trailing newline. `action.yml` mirrors `gitops-validate/action.yml` (composite, `node "$ACTION_PATH/access-context.cjs"`, inputs → `INPUT_*`) and declares the three outputs from `steps.<id>.outputs`.
- [ ] **Step 4: Run** Step 2 command, `npm run gitops:build-access-context`, then rerun the CLI test against the built `.cjs` (test parameter `ACCESS_CONTEXT_BIN`) — Expected: PASS.
- [ ] **Step 5: Commit** `feat(access): bundled access context action` (include the built `.cjs` and schema).

---

### Task 4: Actor trailers on Super Schema commits

**Files:**
- Create: `src/lib/gitops/actor-trailers.ts`, `src/services/commit-actor.service.ts`
- Modify: `src/lib/gitops/provider.ts:36-45,278-282`, `src/lib/deployments/github.ts:123,137,148,179`, `src/lib/deployments/adapters.ts:189-193`, `src/services/gitops/delivery.ts:210,306,449`, `src/services/gitops/content-store.ts:515`
- Test: `tests/unit/lib/gitops/actor-trailers.test.ts`, extend `tests/unit/deployments/github.test.ts` and `tests/unit/lib/gitops/canonical.test.ts` (GitOps provider cases)

**Interfaces:**
- Produces:
  - `type CommitActor = { login?: string; email?: string }`.
  - `actorTrailers(actor: CommitActor | null | undefined): string` — `""` or `"\nSuperSchema-Actor: <login>\nSuperSchema-Actor-Email: <email>"` (each line only when set; values stripped of `\r\n`).
  - `parseActorTrailers(message: string): CommitActor | null` — last occurrence of each trailer wins.
  - `resolveCommitActor(db: PrismaClient | Prisma.TransactionClient, userId: string | null | undefined): Promise<CommitActor | null>` — `GitUserLink.login`, `User.email`; `null` when the user is missing.
  - Commit inputs gain `trailers?: string` (provider `CommitInput`, `GitHubClient.deliver`, `appendToPullRequest`); commit message becomes `` `${title}\n\n${marker}${trailers ?? ""}` ``. Marker matching (`includes(marker)`) is unchanged.

- [ ] **Step 1: Write failing tests**
  - `actorTrailers({login:"jdoe",email:"jdoe@acme.com"})` = `"\nSuperSchema-Actor: jdoe\nSuperSchema-Actor-Email: jdoe@acme.com"`; `actorTrailers({email:"a@b.c"})` has no `SuperSchema-Actor:` line; `actorTrailers(null)` = `""`; `actorTrailers({login:"x\nSuperSchema-Actor: evil"})` contains no second `SuperSchema-Actor` line.
  - `parseActorTrailers` round-trips the first case; returns `null` for a message without trailers.
  - GitHub client: a `deliver` call with `trailers` posts `/git/commits` with message ending in the trailers; a later `appendToPullRequest` with a different actor still recognizes the PR head by marker.
- [ ] **Step 2: Run** `npx vitest run tests/unit/lib/gitops/actor-trailers.test.ts tests/unit/deployments/github.test.ts tests/unit/lib/gitops/canonical.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** Callers pass `trailers: actorTrailers(await resolveCommitActor(db, <user>))` where the user is: deployment runs → `DeploymentRun.createdBy`; GitOps change-set submit → `ChangeSet.authorId`; GitOps deliveries → the source change set's `authorId` when the row links one, else no trailers; owners PR and environment promotions → the requesting user passed to those services (no trailers for worker-initiated runs without a user).
- [ ] **Step 4: Run** Step 2 command plus `npx vitest run tests/unit/deployments tests/unit/lib/gitops tests/integration/db/event-publish-deploy-pglite.test.ts` and `npx tsc --noEmit` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(access): commits name the person they were made for`.

---

### Task 5: Product roles setting and deployment PR file (database mode)

**Files:**
- Modify: `prisma/schema.prisma` (`Product.requiredRoles String[] @default([])`), create `prisma/migrations/20261204120000_product_required_roles/migration.sql` (`ALTER TABLE "products" ADD COLUMN "requiredRoles" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];`)
- Modify: `src/services/product.service.ts:185` (`updateProduct` accepts `requiredRoles`, normalized), the `UpdateProductInput` zod schema, `src/app/(dashboard)/schemas/[domainSlug]/product-actions.ts:96`
- Modify: `src/services/deployment-layout.service.ts:20`, `src/lib/repository-layout/render.ts:23,166-175`, `src/lib/deployments/adapters.ts:127-141`
- Create: `src/app/(dashboard)/schemas/[domainSlug]/components/ProductAccessSection.tsx`; mount it in the product settings area next to `ProductContacts`
- Test: `tests/unit/services/product-required-roles.test.ts`, `tests/unit/lib/repository-layout/access-file-render.test.ts`, extend `tests/integration/db/event-publish-deploy-pglite.test.ts`, `tests/unit/components/product-access-section.test.tsx`

**Interfaces:**
- Consumes: Task 1 `normalizeRoles`, `serializeProductAccess`, `accessFilePath`.
- Produces: layout input `levels.product.requiredRoles?: string[]`; `renderSchemaLayout` result gains `accessFile: { path: string; content: string | null }` (`null` = should not exist).

- [ ] **Step 1: Write failing tests**
  - Service: `updateProduct(id, { requiredRoles: [" roles/b", "roles/a"] })` stores `["roles/a","roles/b"]`; invalid role → `err({ code: "VALIDATION_ERROR", message: 'Invalid role "": empty' })`; Git-mode tenant → refused by the existing Git-mode write guard (assert current guard error).
  - Render: roles `["roles/a"]` → `files` contains `schemas/acme/payments/cards/.config/access.yaml` with Task 1's serialized text; roles `[]` → no such file, `accessFile.content: null`.
  - Adapter (PGlite deploy test): destination already has identical file → file absent from the PR; roles emptied and destination has the file → path in the commit's deletions; destination lacks the file and roles empty → nothing.
  - Component: empty state copy exactly `No restriction. Add IAM roles to require them on every pull request that changes this product. Your organization's PR check enforces them.`; adding `roles/a` and saving calls `updateProductAction` with `requiredRoles: ["roles/a"]`; duplicate entry shows `Already listed`.
- [ ] **Step 2: Run** the four test files — Expected: FAIL.
- [ ] **Step 3: Implement.** Apply the migration (`npm run db:deploy` on PostgreSQL if available; PGlite applies on start). In `adapters.ts`, treat the access file like a level file for "unchanged → omit", and add its path to `fileChanges` as `deleted` when `content` is `null` and the destination has it. UI: list of role chips + text input + Save, disabled for Git-mode tenants with the note `In a Git-mode tenant, edit .config/access.yaml through a change set.` (replaced in Task 6).
- [ ] **Step 4: Run** Step 2 tests, `npx vitest run tests/unit/lib/repository-layout tests/unit/deployments`, `npx tsc --noEmit` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(access): product required roles setting, written to deployment PRs`.

---

### Task 6: Git-mode tenants (after config-in-git Tasks 3, 7, 8)

Prerequisite: `docs/superpowers/plans/2026-12-03-gitops-config-in-git.md` Tasks 3 (config file model), 7 (projection) and 8 (config drafts) are merged. Until then, skip this task; Task 5's disabled-in-Git-mode note stands.

**Files:**
- Modify: `src/lib/gitops/config-files.ts` (register kind `ProductAccess`, file `access.yaml`, product-level; body schema delegates to Task 1), `src/lib/gitops/config-projection.ts` (project to `Product.requiredRoles`; file absent → `[]`), `ProductAccessSection.tsx` (Save → `saveConfigDraft`), config-in-git spec and plan (allowed product files `workflow`, `access`)
- Test: extend `tests/unit/lib/gitops/config-files.test.ts`, the config projection PGlite test, and the component test

**Interfaces:**
- Consumes: config-in-git `ConfigKind`, `LEVEL_CONFIG_KINDS`, `parseConfigFile`, `projectConfiguration`, `saveConfigDraft`; Task 1 `parseProductAccess`, `serializeProductAccess`.

- [ ] **Step 1: Write failing tests** — `parseConfigFile` of a product `access.yaml` yields `{ kind: "ProductAccess", body: { requiredRoles: [...] } }`; a tenant-level `.config/access.yaml` → `access.yaml is not allowed at tenant level`; sync with the file projects `Product.requiredRoles`; deleting it projects `[]`; component in Git mode: Save creates a draft whose item path is `…/cards/.config/access.yaml` and an emptied list produces a delete item.
- [ ] **Step 2: Run** those tests — Expected: FAIL.
- [ ] **Step 3: Implement** per Interfaces; the Task 1 validator check in `gitops-validate.ts` is replaced by the config-file validation path (remove the duplicate).
- [ ] **Step 4: Run** `npx vitest run tests/unit/lib/gitops tests/integration/db/gitops-storage-pglite.test.ts`, `npx tsc --noEmit`, `npm run gitops:build-validator` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(access): access roles in Git-mode configuration`.

---

### Task 7: Script author's guide and layout docs

**Files:**
- Create: `docs/access-roles.md`
- Modify: `docs/repository-layout.md` (`.config/access.yaml` in the layout block and level table notes), `docs/gitops-storage.md` (link from "Ownership and CI"), `docs/auth.md` (one paragraph: relation to in-app RBAC)
- Test: `tests/unit/docs/access-roles-example.test.ts`

`docs/access-roles.md` sections, in order:
1. **What Super Schema provides** — the file, where it comes from per storage mode, that Super Schema never decides.
2. **Set up the workflow** — complete YAML: `on: pull_request_target` (types `opened, synchronize, reopened, edited, ready_for_review`), `permissions: { contents: read, pull-requests: read }`, `actions/checkout@v4` of the base with `fetch-depth: 0`, `uses: super-schema/super-schema/.github/actions/gitops-access-context@<approved-revision>` with `root`, `github-token: ${{ github.token }}`, `app-bot-login`, then the organization's script step reading `${{ steps.access.outputs.context-path }}` with `INTERNAL_API_TOKEN: ${{ secrets.… }}`; marking the job required.
3. **What the script receives** — the full v1 shape, every field explained, link to `access-context.schema.json`.
4. **What the script must do** — the five-step contract from the spec, verbatim.
5. **Examples** — a Bash + `jq` + `curl` script and a Node script, both calling a placeholder `POST $INTERNAL_API_URL/check` with `{ "login": "...", "roles": [...] }` and expecting `{ "allowed": true|false, "missing": [...] }`, both failing closed on HTTP errors and on `complete: false`.
6. **Security checklist** — the spec's five bullets.
7. **Test locally** — `npm run gitops:access-context -- --repo <path> --root <root> --base-ref <sha> --head-ref <sha> --output /tmp/ctx.json`, then run the script against the file.
8. **Troubleshooting** — `login: null`, `complete: false`, malformed base file, bot authors.

- [ ] **Step 1: Write failing test** — extracts the Node example from `docs/access-roles.md` (fenced block tagged `js access-check`), runs it with a stub HTTP server and three fixture contexts: unrestricted → exit 0 without calling the server; two people, one missing a role → exit 1 and stdout names the person and missing role; server returns 500 → exit 1.
- [ ] **Step 2: Run** `npx vitest run tests/unit/docs/access-roles-example.test.ts` — Expected: FAIL (doc missing).
- [ ] **Step 3: Write the docs** per the section list.
- [ ] **Step 4: Run** Step 2 command — Expected: PASS.
- [ ] **Step 5: Commit** `docs(access): guide for writing the PR access check`.
