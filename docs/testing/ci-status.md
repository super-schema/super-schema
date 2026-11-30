# CI status

A snapshot of what the GitHub Actions workflows do and why they fail, recorded so the work can be picked up later. **As of 2026-11-30,
no run of either workflow has ever passed, and nothing gates a merge.** Revisit this file when CI is fixed, and delete it once CI is
green and required.

## What runs

| Workflow | Trigger | Jobs | What it does | Gates a merge |
| --- | --- | --- | --- | --- |
| `ci.yml` (`CI`) | push to `main`, every pull request | `test (pglite)`, `test (postgresql)` | `npm ci`, `npx prisma generate`, `npm run db:deploy`, `npm test` (vitest: `tests/unit` and `tests/integration`) | no (no branch protection) |
| `e2e.yml` (`e2e`) | pull request | `e2e-smoke` | the smoke tier on Chromium, Firefox and WebKit | meant to ([e2e.md](e2e.md#making-smoke-gate-merges-branch-protection)), but not required |
| `e2e.yml` | nightly 02:23 UTC, tag `v*` | `e2e-regression (1..4/4)`, `e2e-nightly-extra (slow-chromium, slow-serial, cross-browser)`, `e2e-visual` | the regression tier in four shards, the slow/external/cross-browser rest, the screenshots | no, it reports |
| `e2e.yml` | `workflow_dispatch` | by the `tier` input | as above | no |

`.github/actions/gitops-validate` is a composite action for repositories that store Super Schema content in git; no workflow of this
repository calls it.

### What CI does not check

- **No lint, no type check, no build.** `ci.yml` runs only `npm test`. Locally on 2026-11-28: `tsc --noEmit` passes; `eslint .` reports 183
  errors and 681 warnings, of which 129 errors are in bundled output (`worker-dist/asyncapi-parser-worker.cjs`,
  `.github/actions/gitops-validate/validate.cjs`) that `eslint.config.mjs` does not ignore. The ~54 real errors are mostly
  `react-hooks/set-state-in-effect` (29). `next build` is never run in CI.
- **The merge gate never runs.** `e2e-smoke` runs only on pull requests, and every commit so far was pushed straight to `main` (0 pull
  requests). `main` has no branch protection, so a red `CI` blocks nothing.

## Current results

| Run | Result |
| --- | --- |
| `CI` [46099064787](https://github.com/super-schema/super-schema/actions/runs/46099064787) (2026-11-28) | both legs: 85 of 1,185 test files and 451 tests fail |
| `CI`, all runs since 2026-10-31 | 14 of 14 failed |
| `e2e` nightly [46412269138](https://github.com/super-schema/super-schema/actions/runs/46412269138) (2026-11-30) | every job fails: regression 9 + 16 + 29 + 18 failed (10 did not run), nightly-extra 16 + 1 + 7 failed, visual 7 failed |
| `e2e` nightly, every run since 2026-11-20 | failed |

## Why `ci.yml` fails

The failures are in the workflow's setup, not (as far as checked) in the product. In order of size:

1. **No user in the database (~430 tests, `test (postgresql)`).** The integration helpers take an existing user:
   `testContext` in `tests/integration/services/events/helpers.ts` calls `prisma.user.findFirstOrThrow()`. The workflow migrates the
   database but never seeds it, so these fail with `No record was found for a query`. Fix: add `npm run db:seed` after `db:deploy`, or
   make the helpers create the user they need.
2. **The PGlite leg tests an empty PostgreSQL (`test (pglite)`).** With `DB_PROVIDER=pglite`, `npm run db:deploy` migrates the embedded
   database (`./data/pglite`) and ignores `DATABASE_URL`. The integration tests connect with `new PrismaPg({ connectionString:
   process.env.DATABASE_URL })` to the job's PostgreSQL service, which was never migrated: `The table public.users does not exist in the
   current database`. So the PGlite leg does not test PGlite, contrary to [database.md](../database.md#production-notes). Fix: decide what the
   leg is for. Either the integration tests open the provider-selected database (`createDbAdapter()`), or the leg migrates and seeds the
   PostgreSQL service too and is renamed for what it tests.
3. **The sibling `typespec` emitters are missing.** `@typespec/avro`, `@typespec/bigquery`, `@typespec/java-pojo`, `@typespec/postgres`
   and `@typespec/spanner` are `file:../typespec/packages/<name>` dependencies. The runner has no `../typespec`. `npm ci` still succeeds
   (contrary to what [e2e.md](e2e.md#ci-prerequisites-what-npm-ci-needs-on-a-runner) expected), but at runtime: `Emitter "@typespec/avro"
   not found` (the same for `java-pojo`). Fix: check out and build the sibling repository before `npm ci` (the untested job in e2e.md), or
   publish those packages to a registry.
4. **One suite cannot load `next/server`.** `Cannot find module 'node_modules/next/server' imported from node_modules/next-auth/lib/env.js`.
   Not investigated.
5. **The rest are assertions.** 87 × `expected [ Array(N) ] to deeply equal []`, `expected 'INVALID' to be 'VALID'`, `expected
   'degraded' to be 'healthy'` and similar. Most look like consequences of 3 (diagnostics from a missing emitter). Re-triage after 1–3 are
   fixed.

## Why `e2e.yml` fails

Not triaged. The most common errors in run 46412269138: `locator.click: Timeout 30000ms exceeded` (39), `expect(locator).toHaveText`
(38), `getByTestId('schemas-tab')` never visible (38), `element(s) not found` (32), `toHaveScreenshot` mismatches (14), `/deployments: the
heading "Deployment Tracking" is not on the page` (4), and one `entity_versions_released_check` constraint violation. Some may come from the
missing emitters (3 above); some look like the UI has moved under the tests (the deployments heading, the schemas tab). Fix the emitters first,
then read a fresh run.

## Running the same suites locally

`tests/integration` needs a migrated PostgreSQL in `DATABASE_URL`. On the default local setup (PGlite, no `DATABASE_URL`) a full
`npx vitest run` reports about 208 failures, all under `tests/integration` (`Error: DATABASE_URL not set`, then Prisma request errors);
19,759 tests pass. To run them: start PostgreSQL (`docker compose -f .docker/docker-compose.yml up db`), set `DATABASE_URL`, then
`npm run db:deploy && npm run db:seed && npx vitest run tests/integration`.

## To do, in order

- [ ] Seed the database in `ci.yml` (or make the integration helpers create their own user). Cause 1.
- [ ] Decide what the PGlite leg tests, and make its tests open that database. Cause 2.
- [ ] Provide the sibling `typespec` emitters on the runner (checkout and build, or a registry). Cause 3. Also needed by `e2e.yml`.
- [ ] Re-run `CI`, triage what is left (causes 4 and 5).
- [ ] Ignore `worker-dist/**` and `.github/actions/gitops-validate/validate.cjs` in `eslint.config.mjs`, fix the remaining lint errors,
      then add `npm run lint`, `npx tsc --noEmit` and `npm run build` steps to `ci.yml`.
- [ ] Triage the nightly `e2e` failures on a fresh run.
- [ ] Merge through pull requests, and once `CI` and `e2e-smoke` have each run green once, require them in the branch protection of
      `main` ([e2e.md](e2e.md#making-smoke-gate-merges-branch-protection)).
- [ ] Optional: make `tests/integration` skip with a clear "needs PostgreSQL" message when `DATABASE_URL` is unset, instead of failing.
