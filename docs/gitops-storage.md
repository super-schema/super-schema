# GitHub as the storage backend

Configure storage at **Admin → Tenant → Storage & onboarding** (`/admin/tenant/storage`). Each tenant independently selects **database** or **GitHub**. A Git tenant uses canonical YAML in its bound repository as its source of truth; a database tenant keeps direct authoring and its content is never overwritten by Git synchronization. The GitOps authoring workspace is at **Admin → Tenant → Workflows → GitOps** (`/admin/tenant/workflows/gitops`; `/gitops` redirects there). PGlite/PostgreSQL retains identity, configuration, private drafts, job state and a rebuildable read projection. Existing schema, version, lineage and generated-schema screens read that projection.

Authors use the GitOps workspace's canonical YAML editor. **Save private draft → Submit PR → GitHub review/merge → synchronization** is the content lifecycle. Saving an entry already in review updates the same PR. Existing direct database content writers are blocked in Git mode; the dashboard banner links to GitOps authoring.

## Local development without a GitHub App

Use the existing GitHub CLI login with an explicit development configuration. This mode requires
`NODE_ENV=development`, a loopback application URL, and exactly one configured GitHub.com account,
repository, tenant and enabled application operator. The operator must already have the normal RBAC
permissions. Source PRs use that person's credential. Other application users cannot borrow it.

Copy `gitops.config.example.yaml` to the gitignored `gitops.config.yaml`, then set:

```yaml
github:
  auth: development-token
  development:
    login: your-github-login
repository:
  url: https://github.com/your-owner/your-dev-repository
  installationId: "" # unused in this mode
scope:
  tenantId: your-existing-tenant-id
  operatorEmail: your-existing-app-login@example.com
  contentStorage: git
```

Keep the other example settings, including the source branch, root and ordered stage branches.
Every configured branch must already exist. Use a dedicated development repository or folder;
`apply` saves settings and changes the selected tenant's storage mode when requested. It does not
create a repository, branches, PRs or an initial import. Keep the existing secret encryption key.
Configure the same `GITOPS_WORKER_TOKEN` in the application and worker environment.

```bash
npm run gitops:dev -- validate # offline; opens no database
npm run gitops:dev -- check    # verifies the named GitHub.com account, without printing its token
# With the app stopped when using PGlite:
npm run gitops:dev -- apply
npm run gitops:dev            # starts the app on 127.0.0.1
# In another terminal:
npm run gitops:dev -- worker
```

The launcher asks `gh auth token --hostname github.com --user <configured-login>` for that
specific account. Ambient `GH_TOKEN`/`GITHUB_TOKEN` credentials do not select a different account.
The token stays in the launched process environment; it is not saved to YAML, the database or logs.
Use **Tenant → Storage → Create initial PRs**, review and merge in GitHub, then index the repository.
The worker polls for changes; GitHub App OAuth callbacks and signed App webhooks are not exercised.
Production continues to require the GitHub App flow below. A production process rejects this mode.

## Copyable configuration

Copy the organization-neutral template and edit its blank installation-specific fields:

```bash
cp gitops.config.example.yaml gitops.config.yaml
npm run gitops:config -- validate
```

`gitops.config.yaml` is gitignored. The application, database tools and GitOps worker read it on startup; use `GITOPS_CONFIG_FILE` for another path. Restart processes after changing runtime values. Existing environment variables, including values loaded from `.env.local`/`.env`, take precedence over the YAML runtime settings. With no file, existing behavior is unchanged. Set `GITOPS_CONFIG_FILE=""` to disable automatic discovery for an isolated process. Local YAML files and PEM keys are excluded from Docker build contexts; mount the configuration at runtime when using an image. `application.contentStorage` / `CONTENT_STORAGE` is only a one-time default for legacy tenants whose mode has not been initialized. New tenants default to database storage. Change the selected tenant using Settings or explicit `scope.contentStorage` in the apply command; restarting with a different environment value does not change an explicit tenant choice.

The file controls the application origin and legacy storage default, per-tenant storage selection, database provider/location, GitHub host/App references, repository/root/source branch, tenant/product selection, owners, ordered environment mappings, artifact targets, product overrides and worker intervals/batch size. `github.app.name` is a registration suggestion; App creation, installation and human authorization still happen on GitHub. Callback and worker URLs derive from the effective application origin; an explicit worker URL can override that default.

Required before applying: `repository.url`, `repository.installationId`, `scope.tenantId` and `scope.operatorEmail` (an existing enabled application account). `scope.productIds: []` selects existing products in that tenant; list IDs to limit the product workflows receiving the shared defaults. The tenant binding also makes the default workflow available to its other products. Product-specific owners, stages, targets and repository overrides can be set in `products`. Existing product source bindings are preserved when no source override is provided.

Set `scope.contentStorage: git` to activate Git for that tenant before creating its initial import PR, or use `database` for private content. Omitting this field preserves the current tenant choice. This field is applied explicitly through the same tenant-administrator guard as Settings. Initial workflow configuration is editable before bootstrap; once an import is in progress, merge or discard it before changing that configuration. Newly bootstrapped products inherit the saved tenant workflow defaults.

An App must already be configured in the UI, or supply both App IDs and the referenced secret environment variables. `github.app.privateKeyFile` accepts a PEM file relative to the YAML file; otherwise `github.app.privateKeyEnv` names the environment variable containing the PEM. Client/webhook secrets and the worker token are also environment references; secret values are not stored in YAML or printed by validation. Keep an existing encryption key unchanged when credentials already exist.

Validation is offline and opens no database. Applying is explicit:

```bash
# Migrate first. For PGlite, stop the web application before either maintenance command.
npm run db:deploy
npm run gitops:config -- apply
# For another configuration path:
npm run gitops:config -- validate --config ./deployment/gitops.yaml
GITOPS_CONFIG_FILE=./deployment/gitops.yaml npm run gitops:config -- apply
```

`apply` loads the configured operator's actual RBAC assignments and verifies branches/destinations before saving settings through the existing services. It creates no repositories, branches, bootstrap PRs or content exports. In Git mode, product workflow edits become private change sets requiring the normal PR review/merge. Indexed repository/root/source-branch changes continue to require an explicit migration. The file's binding, App and workflow settings are applied by this command; editing those fields alone does not overwrite the stored settings on startup. UI changes remain effective until another explicit apply.

## Activate

Use the supported Node version (`>=22.22.2 <25`) and the normal TypeSpec sibling-package build prerequisites in [developer-guide.md](developer-guide.md).

1. Back up the application database. For PGlite, stop processes using its directory before maintenance. Run `npm run db:generate` and `npm run db:deploy`. The additive tenant migration is `20261114000000_tenant_content_storage`, and `20261204100000_config_in_git` adds configuration-in-Git (secret store, config documents, the extended write guard); a build does not migrate the database.
2. Open **Admin → Tenant → Storage & onboarding**. A tenant administrator manages the active tenant; a platform administrator creates tenants with **＋ New tenant** at the end of the tenant tabs (Admin → Tenant). Set the server's public origin (`AUTH_URL` or `NEXTAUTH_URL`) and preserve its stable `SECRETS_ENCRYPTION_KEY`.
3. For a private database tenant, choose **PostgreSQL** (or **Embedded PostgreSQL**, according to `DB_PROVIDER`). A new tenant gets its own initial domain/product and creator administrator membership. No GitHub connection is required. `DB_PROVIDER` selects the deployment's physical database; tenants select which system owns their content.
4. For Git, configure the shared GitHub App (platform administrator). Register callback `{AUTH_URL}/api/gitops/callback` and webhook `{AUTH_URL}/api/gitops/webhook`. Enter App ID, PEM private key, client ID, client secret and webhook secret. Secrets are encrypted and not returned to the browser. This App is separate from application sign-in.
5. Give the App **Contents: write**, **Pull requests: write**, **Checks: read**, **Commit statuses: read**, and **Metadata: read**. Subscribe to push, pull request, review, check run/check suite, status and installation events. Install it on the chosen repository. Branch protection and the linked user's repository permissions remain authoritative.
6. Choose the repository URL, installation ID, existing source branch and repository root. Empty means the entire repository; a folder such as `contracts/catalog` confines managed files to that folder. Different tenants must reserve separate, non-overlapping roots. Edit owners and the environment order, branches, then **Verify & save repository**. Every configured branch must exist. Saving installs the **GitOps · same repository** default product workflow. Artifact overrides remain configurable in the GitOps workspace.
7. For an existing database tenant, choose **Use GitHub storage**. The application freezes direct content writes before export, preventing changes from being lost during cutover. Existing content remains readable. A new Git tenant starts in this setup state automatically.
8. **Connect GitHub**, then **Create initial PRs**. Review and merge each product's import PR in GitHub. The import includes full stored entity/event history, hierarchy and shared definitions. Repository verification and tenant creation do not silently publish contracts.
9. Run the worker below and choose **Index repository**. Refresh the status until **Git active** appears. Merged contracts are visible in the schema UI and GitOps workspace. Continue authoring using private drafts and PRs. Environment promotion follows the product's configured sequence.

Returning to database storage is allowed only before Git history, published source PRs or open drafts exist. After cutover it requires an explicit content migration; the settings UI blocks an unsafe switch. The application database remains required for identities, permissions, the repository binding, secret values, private drafts, job receipts, runtime history and the read projection. A Git tenant's configuration is not on that list: it lives in the repository (see [Configuration in Git](#configuration-in-git)).

```dotenv
GITOPS_WORKER_TOKEN=<server-only random secret of at least 32 characters>
GITOPS_WORKER_URL=http://localhost:3000/api/gitops/process
```

```bash
npm run gitops:worker
# One drain for a scheduler or an operational check:
npm run gitops:worker -- --once
```

Keep the worker running alongside the web application. Signed webhooks enqueue jobs; polling reconciles enabled Git-tenant bindings every five minutes. Manual synchronization also queues a job. Jobs have leases, retries and visible failure state. No GitHub calls occur while loading the workspace.

## Repository root and layout

An empty root owns the repository root. `contracts/catalog` owns only that folder. Every source, artifact, owner fragment and environment write is confined to the configured root. Application operations close PRs when discarded; they do not delete repositories or existing branches.

```text
<root>/<tenant>/<tenant>.tenant.yaml                              # id, name, description, codeowners
<root>/<tenant>/.config/<file>.yaml                               # tenant configuration (see Configuration in Git)
<root>/<tenant>/<domain>/<domain>.domain.yaml
<root>/<tenant>/<domain>/<product>/<product>.product.yaml         # id, owners, tier, codeowners, teamEmails, compatibilityMode
<root>/<tenant>/<domain>/<product>/.config/workflow.yaml          # the product's workflow
<root>/<tenant>/<domain>/<product>/.superschema/environments/<environment>.json   # deployed state, written by promotion PRs
<root>/<tenant>/<domain>/<product>/<entity>/1.0.0_snapshot/.superschema/<entity>.superschema.yaml
<root>/<tenant>/<domain>/<product>/<event>/1.0.0_snapshot/.superschema/<event>.superschema.yaml
<root>/<tenant>/<domain>/<product>/.superschema/<kinds>/<slug>/<version>/<slug>.superschema.yaml
<root>/<tenant>/<domain>/<product>/<object>/<version>/…           # artifact targets
```

The full layout, including level configuration files and deployment PRs, is described in [repository-layout.md](repository-layout.md).

Shared definitions (traits, enums, scalars, …) live under their owning level's `.superschema/<kinds>/` directory. The Tenant, Domain and Product *level files* (`<slug>.tenant.yaml`, `<slug>.domain.yaml`, `<slug>.product.yaml`) are the hierarchy manifests (the term index errors use): each carries the level's stable `id` and `codeowners`, a product file also `teamEmails` and `compatibilityMode`. Domain and Product ids come from their own file; a child's parent is the level file one directory up. IDs survive renames. The retired `.superschema/<level>.superschema.yaml` hierarchy documents and `<root>/environments/` are index errors; remove them. Released files are byte immutable; a rename moves their bytes unchanged. `1.0.0_snapshot` becomes `1.0.0` through a promotion PR. New snapshots must exceed the last release and meet the semantic change classification.

The canonical schema supports entities, events, traits, enums, scalars, unions, services, interfaces, models and decorators. Frozen version rows and reference pins travel with the source; generated schema caches do not. Hand-edited YAML is validated before the read projection changes. Invalid files appear as index errors while the last successful projection remains readable.

## Configuration in Git

A Git tenant's configuration lives in the repository next to its content. Code: `src/lib/gitops/{level-documents,config-files,config-validate,config-projection,source-files}.ts`. Design: [superpowers/specs/2026-12-03-gitops-config-in-git-design.md](superpowers/specs/2026-12-03-gitops-config-in-git-design.md).

| Where | Holds |
|---|---|
| `<tenant>/.config/` | `environments`, `connections`, `workflows`, `governance`, `attributes`, `dictionary`, `webhooks` (each `.yaml`, each optional) |
| `<product>/.config/workflow.yaml` | the product's stages, targets, workflow reference and product-scoped workflows |
| Domain | no `.config/`; its `policyTemplate` stays in `<domain>.domain.yaml` |

Each file has `apiVersion: superschema.io/v1`, a `kind` naming it and a body; an unknown file name under `.config/`, or a file at a level that may not hold it, is an index error. The database becomes a projection of these files, except for the items below.

| Stays in the database | Projected from Git |
|---|---|
| repository binding, sync state | every `.config/` file, level file keys |
| secret values (Admin → Tenant → Secrets) | |
| users, roles, sessions | |
| install-wide defaults; runtime state (change sets, jobs, runs, receipts, audit log) | |

**Secrets.** Files carry names only: `credentialRef` on a connection, `secretRef` on a webhook, both optional. Values are entered under **Admin → Tenant → Secrets** and stored encrypted (`src/services/tenant-secret.service.ts`); a secret's name is derived from its connection's name. Synchronization rejects a file that holds a PEM private key anywhere, or a string under a secret-like key (`password`, `token`, `secret`, `apiKey`, `credential`, ...) in the free-form parts only: connection `config`, webhook bodies, workflow `settings`, `targetMethods`, `gitDefaults` and environment `details`. Entry names such as a classification called `SECRET` are the user's and are not checked. Errors never echo the value.

**Editing.** In a Git tenant, saving a settings form creates a draft change set: tenant-scoped for tenant files, product-scoped for a product's `workflow.yaml`. The form shows its author the draft values and a notice (`ConfigDraftNotice`) until the PR merges and synchronization projects it. Saves are refused until the initial import has been indexed ("Complete the initial import first"). If the file changes in Git after you started a draft, saving again is refused as out of date; **Refresh** merges your draft onto the new file and keeps it when the two don't touch the same values. Refused in Git mode: environment renames and reassignment (edit in one PR), tenant slug changes (rename the folder in a PR), enterprise import, and connections or workflows scoped to a single entity.

**Enforcement.** A PostgreSQL trigger guard (migration `20261204100000_config_in_git`) covers the configuration tables and the tenant columns the files own, so only the projection writes them. Rows the application makes itself (the `system` connection and workflow) are exempt and never appear in files.

**Projection.** Rows are upserted by name, so ids that runs and receipts reference survive. A row dropped from a file but still referenced is deactivated, otherwise deleted. A product owned by its own product binding is projected by that binding, not the tenant's. A product whose `workflow.yaml` existed and is removed returns to the tenant defaults; a product with no `workflow:` reference uses its system workflow. A product level file's `codeowners` become the product's owners. Tiers in `governance.yaml` are projected before products, so one PR can add a tier and use it. Until a binding has indexed any `.config/` file, synchronization leaves the tenant's configuration rows alone and notes "Configuration has not been exported to Git yet".

**Bootstrap** exports the tenant's configuration and every product's `workflow.yaml` into the first change set and moves stored credentials into the secret store, so no connection loses its credential.

## How synchronization reads the repository

There is no product manifest JSON, index file or catalog listing what the repository contains, and synchronization does
not infer tenants, domains, products or schemas from directory names. **Every canonical document describes itself**: its
`kind`, its stable `id`, its `scope` (tenant, domain and product, each as an id and a slug), its version and its references.
The directory layout is derived from those fields and only *checked* against the file's real location; it is never the
source of truth.

### Worked example

Binding `basePath: schemas`, tenant `acme`, domain `payments`, product `cards`, an entity `card` with a release and a
snapshot, an event `CardIssued`, and an enum `CardStatus` shared by the whole `payments` domain. Files synchronization reads
are marked **◆**; everything else is ignored by it.

```text
schemas/                                                    # binding basePath; nothing outside it is read
  acme/
    acme.tenant.yaml                                        # ◆ Tenant   id t_acme
    .config/
      connections.yaml                                      # ◆ tenant configuration (Connections)
    payments/
      payments.domain.yaml                                  # ◆ Domain   id d_payments
      .superschema/
        enums/CardStatus/1.0.0/CardStatus.superschema.yaml  # ◆ Enum     domain-shared, released
      cards/
        cards.product.yaml                                  # ◆ Product  id p_cards (owners, codeowners)
        .config/
          workflow.yaml                                     # ◆ product configuration (ProductWorkflow)
        .superschema/
          environments/production.json                      #   deployed state written by promotion PRs
        card/
          card.yaml                                         #   schema configuration (kind: Entity)
          1.0.0/
            card.schema.avsc                                #   delivered payload
            .superschema/
              card.superschema.yaml                         # ◆ Entity   en_card 1.0.0 (RELEASED)
              card.tsp                                      #   logical TypeSpec
              avro.manifest.json                            #   delivery bookkeeping, not a content index
          1.1.0_snapshot/
            .superschema/
              card.superschema.yaml                         # ◆ Entity   en_card 1.1.0_snapshot (SNAPSHOT)
        CardIssued/
          1.0.0/
            CardIssued.schema.avsc                          #   event inputs
            generated/asyncapi/CardIssued.event.yaml        #   generated AsyncAPI
            .superschema/
              CardIssued.superschema.yaml                   # ◆ Event    CardIssued 1.0.0
```

The hierarchy lives in the level files (shown as written; the slugs come from the directories):

```yaml
# schemas/acme/acme.tenant.yaml
id: t_acme
name: Acme
```

```yaml
# schemas/acme/payments/payments.domain.yaml
id: d_payments
name: Payments
```

```yaml
# schemas/acme/payments/cards/cards.product.yaml
id: p_cards
name: Cards
codeowners:
  - "@acme/cards-team"
```

A tenant configuration file:

```yaml
# schemas/acme/.config/connections.yaml
apiVersion: superschema.io/v1
connections:
  kafka-prod:
    config:
      bootstrap: broker.prod:9092
    credentialRef: kafka-prod
    method: kafka
kind: Connections
```

An entity snapshot that uses the domain-shared enum:

```yaml
# schemas/acme/payments/cards/card/1.1.0_snapshot/.superschema/card.superschema.yaml
apiVersion: superschema.io/v1
id: en_card
kind: Entity
owners: []
references:
  - id: e_card_status
    kind: Enum
    role: FIELD
    version: 1.0.0
scope:
  domainId: d_payments
  domainSlug: payments
  productId: p_cards
  productSlug: cards
  tenantId: t_acme
  tenantSlug: acme
spec:
  children:
    fields:
      - entityId: en_card
        id: f_card_id
        name: id
        nullable: false
        type: uuid
      - entityId: en_card
        id: f_card_status
        name: status
        nullable: false
        type: CardStatus
  record:
    id: en_card
    name: Card
    productId: p_cards
    slug: card
  versionRecord:
    id: env_card_110
stage: SNAPSHOT
version: 1.1.0_snapshot
```

### Where each document must live

The expected path comes from the document's `kind`, `scope` slugs, file-name slug (`spec.record.slug`, else
`spec.record.name` as written) and `version`:

| Kind | Path under `basePath` |
|---|---|
| Tenant (level file) | `<tenantSlug>/<tenantSlug>.tenant.yaml` |
| Domain (level file) | `<tenantSlug>/<domainSlug>/<domainSlug>.domain.yaml` |
| Product (level file) | `<tenantSlug>/<domainSlug>/<productSlug>/<productSlug>.product.yaml` |
| Entity, Event with a product | `<product dir>/<slug>/<version>/.superschema/<slug>.superschema.yaml` |
| Trait, Enum, Scalar, Union, Service, Interface, Model, Decorator; entities and events without a product | `<owner dir>/.superschema/<kinds>/<slug>/<version>/<slug>.superschema.yaml` |

The three level files are not canonical documents: synchronization builds each level's Tenant, Domain or Product record from its `id`, name and settings, with the slugs taken from the directories. `<owner dir>` is the deepest level the scope names: the product directory when it has a product, the domain directory when
it has only a domain, otherwise the tenant directory. `<kinds>` is `traits`, `enums`, `scalars`, `unions`, `services`,
`interfaces`, `models`, `decorators`, `entities` or `events`.

### Synchronization, step by step

Code: `src/services/gitops/sync.ts` and `validateRepository` in `src/lib/gitops/canonical.ts`.

1. **Select files.** Read the full Git tree at the commit and keep only paths under `basePath` that match
   `.superschema/**/<slug>.superschema.yaml`, a level file (`<slug>.<level>.yaml`), a schema file (`<schema>/<schema>.yaml`) or `<level dir>/.config/*.yaml`. Payloads, `generated/`, `.tsp` files, `*.manifest.json`,
   `*.reference.json`, `*.provenance.json` and environment manifests are never read; the retired `.superschema/<level>.superschema.yaml` files and `<root>/environments/` are reported as index errors. When nothing matches, the binding is
   marked **bootstrap required**: initialize or export it, then merge the bootstrap PR.
2. **Validate each document** (level files need an `id`; configuration files are validated by kind, secrets are rejected and cross-references checked, then projected after the content) against the `superschema.io/v1` schema (allowed record properties per kind, paired scope ids
   and slugs, record `tenantId`/`domainId`/`productId` equal to the scope).
3. **Check its location.** Compute the expected path from the document and compare it with the real one. Any difference is
   an error. The only exception is a released Entity or Event laid out the same way under its previous slug (a renamed
   released object keeps its bytes).
4. **Check uniqueness.** One document per `kind:id:version`, and at most one snapshot per object.
5. **Resolve the hierarchy by id.** A Tenant level file with the scope's `tenantId` must exist; a `domainId` needs the Domain
   level file with that `id`, a `productId` the Product level file with that `id`. Parents are found by id, never by directory.
   A parent in another tenant, or a product in another domain, is refused. Documents of the tenant's other bindings count
   when resolving parents and references.
6. **Resolve references and pins.** Every reference and every event pin must point at an existing, non-deleted version; a
   released document may only point at released versions.
7. **Check versions.** A snapshot must exceed every release of its object and meet the semantic bump its changes require.
   A released document indexed before must still be present with identical bytes.
8. **Check the binding.** Every document's tenant id and slug must be the binding's tenant; a product binding owns only its
   product. The tree must contain a Tenant level file.
9. **All or nothing.** Any error is recorded as an index error (shown in the GitOps workspace with its path) and the whole
   synchronization stops; the previous projection stays readable. Otherwise the read projection is rebuilt for the objects
   whose files changed.

### What this means in practice

| You do in Git | Result |
|---|---|
| Create `acme/payments/loans/` by hand | Nothing appears. A product exists only once `loans/loans.product.yaml` with an `id` exists. |
| Keep `cards/.superschema/cards.superschema.yaml` or `<root>/environments/` | `Retired layout file; remove it`. |
| Put a password under a connection's `config`, or a PEM key anywhere in a `.config/` file | `Config files must not contain secret values`; use `credentialRef` / `secretRef`. |
| Add `.config/conections.yaml`, or `connections.yaml` under a product | `Unknown configuration file conections.yaml` / `connections.yaml is not allowed at product level`. |
| Point a workflow at a connection or environment that isn't defined | `Workflow <w> uses unknown connection <c>` / `Unknown environment <e>`. |
| Remove an attribute without moving its protobuf number to `reserved` | `Protobuf option number <n> was released; move it to reserved`. |
| Use `https://user:pass@host` as a webhook or repository URL | Rejected; credentials never go in URLs. |
| Move `card/1.1.0_snapshot/.superschema/card.superschema.yaml` under `loans/` without editing it | `Canonical file path does not match its scope, kind, slug and version`. The scope inside still says `cards`. |
| Delete `cards/cards.product.yaml` but keep its entities | `Canonical hierarchy manifest is missing` on every document scoped to `p_cards`. |
| Edit or delete a released `1.0.0/.superschema/card.superschema.yaml` | `Released content is immutable; only byte-identical moves are allowed`. |
| Commit `cards/card/1.0.0/card.schema.avsc` by hand | Ignored by synchronization. Payloads are outputs of delivery; author the canonical document instead. |
| Add a product manifest JSON or other index file | Ignored. The set of canonical documents under `basePath` is the repository's content. |

Author through the GitOps workspace where possible: it writes documents with consistent ids, scope and paths. Hand-edited
documents follow the same rules; run `npm run gitops:validate` (below) before opening the PR.

## Review, release and environments

- Open an entry to inspect its source. Authors can save private drafts, create entries and submit a product change set. Draft content remains author-only in the application, including unsent edits to an existing PR; other readers see its GitHub link and status. GitHub PR links, checks, review state, conflicts and merge state are visible in the workspace.
- If the source or PR branch changes externally, use **Refresh draft**, inspect structured conflicts and save the resolved document before submitting again. A stale branch is never force pushed.
- **Promote version** prepares a separate release PR. Released dependencies must already exist before a dependent release can pass validation. A tombstone retires a snapshot; released history cannot be removed.
- After source merges, the worker renders real TypeSpec/AsyncAPI artifacts from the frozen canonical commit, opens target PRs and fills the existing Schemas UI caches. Snapshot deliveries update a rolling PR; release deliveries use version-specific PRs. Additional target bindings can select another approved repository and installation.
- **Promote to staging/QA/production** follows the product's configured order on the same repository. Each PR copies the product and shared canonical tree and records the exact canonical commit in an environment manifest. The previous environment must be merged for that exact source commit. Snapshot folders are removed when replaced by releases. Unrelated repository/artifact-only commits do not invalidate the product's readiness. *Target (2026-11-30, not built yet):* the first stage promotion performs the release itself (no separate **Promote version** step), later stages copy it unchanged, and merged stage PRs fill the schema UI's per-environment versions; see the [environment lifecycle](deployment-workflows.md#environment-lifecycle).
- Environment promotion records schema readiness. Runtime deployment and registry publication remain the repository's own automation. GitHub branch protection is the authority for required approvals/checks; the UI's review status is a summary.

Changing indexed source URL, root or source branch requires an explicit repository migration. Configure product repository overrides before bootstrapping. Workflow settings edited after cutover become changes to `product.yaml` and take effect after their PR merges.

## Ownership and CI

Repository-root mode opens a PR updating the managed block in `.github/CODEOWNERS`, preserving unrelated entries. Folder mode opens a PR for `<root>/.superschema/CODEOWNERS.fragment`; a repository administrator integrates it into the repository's recognized CODEOWNERS file. GitHub only enforces owners when the repository's rules require them.

The bundled validation action needs no application credentials or dependency install. Reference this implementation by an approved immutable revision, or vendor the action into the contract repository. A repository administrator installs the workflow outside the storage root when folder ownership is used.

```yaml
name: Validate schema contracts
on: [pull_request]
jobs:
  validate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: super-schema/super-schema/.github/actions/gitops-validate@<approved-revision>
        with:
          root: contracts/catalog # use '' for repository-root mode
          base-ref: ${{ github.event.pull_request.base.sha }}
```

Local equivalent from this application checkout:

```bash
npm run gitops:build-validator
npm run gitops:validate -- --repo /path/to/contracts --root contracts/catalog --base-ref <base-commit>
```

The action also derives the base SHA from the pull-request event if `base-ref` is omitted. Local invocations without a base ref validate the current tree but cannot compare prior released bytes.

The same run validates level files and `.config/` files: each file's schema, the secret-value rules, references across files (connections, environments, workflows) and protobuf option numbers against the base branch. It has no database, so it does not check that a tier or classification name exists; the application's PR submit and synchronization do.

The same run checks every event version directory written with input files (the messages of its `generated/asyncapi/<event>.event.yaml` name their inputs in `x-superschema-input`):
the payload inputs match the payloads embedded in `generated/asyncapi/<event>.event.yaml`, each input belongs to exactly one message, `<event>.metadata.yaml` matches the message traits' headers (with a message map when there are several messages), at most one channel and one protocol, one payload format, no `ce_`-prefixed application headers, and examples carry their required extensions with allowed values. Across the versions of one event, messages are matched by key (`x-superschema-key`, else the message name): removing one needs a new major version, adding one at least a new minor version. Example payloads are not validated against their schema here; Event Schema Central validates them. Versions delivered before the input-file layout are skipped. Rules: `docs/superpowers/specs/2026-11-18-event-version-inputs-design.md`.

A product can also list the IAM roles a person needs to change it (`<product>/.config/access.yaml`). Super Schema does not enforce them; a second bundled action, `gitops-access-context`, describes the PR for a check script your organization writes. See [access-roles.md](access-roles.md).

## Recovery and operations

Use **Rebuild projection from Git** to reapply validated canonical content without creating duplicate versions or changing stable version IDs. It also re-projects the `.config/` files. The database is still required for users, bindings, secret values, private drafts, runtime history and delivery/job receipts; back it up. Restoring a Git tenant needs the binding, secret values, users and roles, and runtime history; its configuration comes back from Git. Rebuilding is not a substitute for restoring those operational records.

Use the freshness/error banner and failed-job retry controls to recover from invalid YAML, revoked installation access, expired user authorization or transient GitHub failures. App credential changes require authors to reconnect. Never share a live PGlite directory between web and maintenance processes; the worker calls the web endpoint and does not open that directory itself.

See [the verification record](testing/gitops-storage-verification.md) for executed tests and the hosted proof. Live GitHub App installation, callback and webhook ingress require operator credentials and a reachable deployment; they were not exercised by the token-backed hosted proof.
