# Configuration in Git

Status: implemented (2026-12-04). Plan: `docs/superpowers/plans/2026-12-03-gitops-config-in-git.md`. Where implementation
departed from the original text, the sections below were updated and the reasons are listed under
[Decisions made during implementation](#decisions-made-during-implementation). User guide: `docs/gitops-storage.md`
("Configuration in Git").

## Intent

A Git-mode tenant must be operable entirely from its repository. Every value a person enters — not only schema
content — lives in Git, changes through the same **private draft → PR → review/merge → synchronization** lifecycle as
content, and can be edited by hand and merged without the UI. The database keeps only what Git cannot hold or what is
not user input: the repository binding itself, secret values, runtime state, and the install-wide built-in defaults
that apply when the repository has no entry.

Why: today a Git tenant's content is in Git but its environments, connections, workflows, tiers, attributes and so on
live only in the database (`docs/gitops-storage.md:399`). "Rebuild projection from Git" restores content but not the
configuration that makes the content deployable, and configuration changes skip review.

A second, related fix: the Tenant/Domain/Product canonical documents ("hierarchy manifests") currently live at
`<level dir>/.superschema/<slug>.superschema.yaml`, a second file per level beside the level file
(`<slug>.<level>.yaml`). That split existed only so GitOps and deployment PRs never wrote the same file
(`2026-11-18-repository-layout-alignment-design.md:261`). `.superschema/` should hold Super Schema's own logical
artefacts only; a level's identity belongs in its level file.

## Goals

- All tenant- and product-level user-entered configuration for Git-mode tenants is stored in the repository and is the
  source of truth; the database rows become a rebuildable projection, exactly like content.
- UI edits to that configuration create or update a private change set and go through PR review. Direct database
  writes to those models are blocked in Git mode, as content writes already are (`src/lib/gitops/mode.ts`).
- Hand edits merged in GitHub are validated and projected by synchronization; invalid files surface as index errors
  while the last good projection stays readable (existing behaviour for content).
- One file per level carries identity and catalog keys; `.superschema/` no longer holds hierarchy manifests.
- Secrets never enter Git.

## Non-goals

- **Users, roles, invitations, access control.** Designed separately next. RBAC stays in the database unchanged.
- **Database-mode tenants.** Unchanged; their configuration stays in the database.
- **Install-wide settings** (built-in tiers, classification levels, emitters, global codegen settings, AI provider).
  They stay in the database as defaults that platform administrators edit as today.
- **Moving the repository binding into Git.** It is needed to find the repository.
- **Content-like tenant libraries** (standard libraries, business concepts). They are content, not configuration; a later
  content change can move them.
- **Backward compatibility.** Super Schema is in beta: no shims, no dual read of old paths, no migration notices, and no
  upgrade command. Existing Git-mode tenants switch back to database mode, or reset their repository and re-run the
  initial import (decided 2026-12-03). The old `.superschema/<slug>.superschema.yaml` hierarchy files and
  `<root>/environments/` are simply not read; synchronization reports them as index errors so they get cleaned up.

## Anti-goals

- A secret value (credential, webhook secret, PEM) appearing in any committed file, PR diff or index error.
- Two sources of truth for the same setting in a Git tenant (a value editable both in the DB and in Git).
- A config edit that takes effect before its PR merges.
- Event Schema Central mistaking a config file or folder for a domain, product or schema.

## Constraints

- Positional layout (`docs/repository-layout.md`): every directory below a product is a schema; dot-directories are
  never schemas or versions. Event Schema Central skips any dot-directory (`is_tool_directory`,
  `event_schema_central_action/model.py:96`) and discovers contracts by directory alone, so loose files at a level are
  ignored by it.
- Super Schema keys are primary; Event Schema Central adapts to read them.
- Draft conflict detection works per file (`ChangeSetItem.baseBlobSha`), so file granularity decides how often two
  editors collide.
- `ChangeSet.productId` is required today; tenant-level configuration has no product.

## Approaches considered

| | Approach | Trade-off | Outcome |
|---|---|---|---|
| A | All configuration inside the level file (`acme.tenant.yaml` with every section) | One place to look; large file, every config edit conflicts with every other, CODEOWNERS cannot separate owners within one file | Rejected |
| B | Owner-prefixed sibling files next to the level file (`acme.connections.yaml`, …) | Small files, per-concern review; level folders get crowded with many loose files | Superseded by B+C |
| C | Separate config tree (`<root>/.config/acme/…`) | Keeps catalog clean; one tenant split across two places in the repo | Rejected |
| **B+C** | **A `.config/` dot-directory inside each level folder, one file per concern** | Small files, per-concern conflicts and CODEOWNERS, invisible to schema discovery, level folder stays tidy | **Chosen** |

## Layout

```text
<root>/                                  # GitOps basePath (default "schemas")
  acme/
    acme.tenant.yaml                     # id, name, description
    .config/                             # user-entered tenant configuration; every file optional
      environments.yaml
      connections.yaml
      workflows.yaml
      governance.yaml
      attributes.yaml
      dictionary.yaml
      webhooks.yaml
    .superschema/<kinds>/…               # shared definitions (unchanged)
    payments/
      payments.domain.yaml               # id, name, description, policyTemplate (no .config/ at domain level yet)
      cards/
        cards.product.yaml               # id, name, description, owners, tier
        .config/
          workflow.yaml                  # stages, targets, workflow reference, overrides
        .superschema/
          environments/<environment>.json  # deployed state written by promotion PRs (moved)
        card/…                           # schemas (unchanged)
```

Rules:

- **Plain names inside `.config/`.** The folder identifies the owner; no `<slug>.` prefix.
- **Which files each level may hold** (call made in this design, kept deliberately narrow):

  | Level | Allowed `.config/` files |
  |---|---|
  | Tenant | `environments`, `connections`, `workflows`, `governance`, `attributes`, `dictionary`, `webhooks` |
  | Domain | none yet (its only setting, `policyTemplate`, stays in the level file) |
  | Product | `workflow` (stages, targets, workflow reference, product-scoped workflows, repository overrides) |

  A file in a level where it is not allowed is an index error. Adding a file to a level later is a feature change.
- **Override semantics.** Install defaults → tenant → product. Entries are keyed by name; a lower level's entry
  replaces the inherited entry of the same name whole (no deep merge). Ordered lists (environments, stages) are replaced
  whole. Removing an inherited entry below its level is not supported. Tiers and classification levels in
  `governance.yaml` override a built-in of the same name or add a new one.
- A level only gets a `.config/` when it sets something.
- **Created only when non-empty.** A file absent means "inherit". Deleting a file is a valid change (back to inherit).
- **Every config file has the canonical envelope** `apiVersion: superschema.io/v1` and a `kind` naming the file
  (`Environments`, `Connections`, `Workflows`, `Governance`, `Attributes`, `Dictionary`, `Webhooks`, `ProductWorkflow`).
  Keys are sorted on write like canonical documents. Its owner is its path; it carries no separate scope block.
- **Discovery:** only `<level dir>/.config/<known name>.yaml` is read as configuration. Unknown files under `.config/`
  are index errors, so a typo is not silently ignored.
- `<root>/environments/` is removed. The per-product deployed-state manifest moves to
  `<product dir>/.superschema/environments/<environment>.json`; it is written by promotion PRs, not by people, so it is
  Super Schema bookkeeping rather than configuration.

## File contents

What each file holds, and the database rows it projects to. The projection target is a builder decision where a model
needs reshaping; the source data is fixed here.

| File | Holds | Projects to (today's storage) |
|---|---|---|
| `environments.yaml` | ordered environment names and details | `Tenant.deploymentEnvironments`, `Tenant.deploymentEnvironmentDetails` |
| `connections.yaml` | per connection: name, method, config, `credentialRef` | `DeploymentConnection` (minus `credentials`, see Secrets) |
| `workflows.yaml` | deployment workflows (name, connection, environment, targets, settings), the tenant default, target methods, Git workflow defaults | `DeploymentWorkflow` (tenant- and product-scoped), `Tenant.deploymentTargetMethods`, `TenantGitBinding.workflowDefaults` |
| `governance.yaml` | tiers and classification levels added or overridden by the tenant, `schemaPolicy`, `eventAuthoring` | `ProductTier`, `ClassificationLevel` (tenant-scoped rows), `Tenant.schemaPolicy`, `Tenant.eventAuthoring` |
| `attributes.yaml` | metadata attribute definitions including their assigned `protobufOptionNumber` | `MetadataAttributeDefinition` |
| `dictionary.yaml` | field dictionary entries | `FieldDictionaryEntry` |
| `webhooks.yaml` | endpoint URL, events, active, `secretRef` | `WebhookEndpoint` (minus `secret`) |
| product `workflow.yaml` | ordered stages (environment, branch), artifact targets, workflow reference, repository overrides | `ProductGitSettings.stages/targets/workflowId`, today's `configuration` block in the Product canonical document |

**Row identity.** Projection upserts by `(tenant, kind, name)` (product-scoped workflows by `(product, name)`), so
existing row IDs referenced by runs, receipts and `ProductGitSettings.workflowId` survive re-projection. A rename is a
delete plus a create. A deleted entry whose row is referenced by runtime history is deactivated (`active = false`), not
deleted; an unreferenced row is deleted.

Level files (`acme.tenant.yaml`, `payments.domain.yaml`, `cards.product.yaml`) keep the keys listed in
`docs/repository-layout.md` ("Level configuration files") and gain `id`. Per-schema codegen package names already live in
`<schema>/<schema>.yaml` (`codegen.packages`); `CodegenPackageOverride` becomes a projection of that key.

Example:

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

## Hierarchy identity moves to the level file

- `<slug>.tenant.yaml`, `<slug>.domain.yaml`, `<slug>.product.yaml` become the canonical documents for Tenant, Domain and
  Product in Git mode. They gain a managed `id` key (stable across renames, as today).
- `<level dir>/.superschema/<slug>.superschema.yaml` is no longer written or read. `canonicalPath` and
  `isCanonicalPath` (`src/lib/gitops/canonical.ts:342-356`) and `levelLogicalPath`
  (`src/lib/repository-layout/paths.ts:113`) change accordingly.
- The hierarchy manifest's `spec.children` is dropped: children are the level's subdirectories (positional layout).
- The hierarchy manifest's `owners` (GitHub handles for CODEOWNERS) become the level file's `codeowners` key — the
  product level file's `owners` already means team / engineering lead / manager. Product level files also carry
  `teamEmails` and `compatibilityMode`; the tier is stored by name (`tier`) and resolved tenant-first. The product
  manifest's `configuration` block moves to `.config/workflow.yaml`.
- **One writer, one merge rule.** GitOps and deployment PRs now write the same level files. Both use
  `mergeLevelFile` (`src/lib/repository-layout/level-files.ts:100`): managed keys are replaced, unknown keys kept.
  `id` is managed by GitOps only; a deployment PR keeps an existing `id` and never invents one. GitOps writes are
  authoritative for managed keys: a key the document no longer sets (a cleared `codeowners` or `tier`) is removed.
- In Git mode the tenant level file is always created (it carries `id`), reversing today's "never created" rule for
  tenants.

## Secrets

- Config files carry only references: `credentialRef` on connections, `secretRef` on webhooks. Both are optional: a
  connection that needs no credential, or a webhook without a signing secret, has none.
- A config file is rejected if it holds a PEM private key anywhere, or a string under a secret-like key (`password`,
  `token`, `secret`, `apiKey`, `credential`, …) inside the free-form parts where a credential could be pasted
  (connection `config`, webhook bodies, workflow `settings`, `targetMethods`, `gitDefaults`, environment `details`).
  Entry names (e.g. a classification called `SECRET`) are user vocabulary and not checked. URLs with `user:pass@` are
  rejected.
- Values are entered in the UI under the tenant (**Admin → Tenant → Secrets**, new) and stored encrypted with the
  existing `SECRETS_ENCRYPTION_KEY` in a new tenant-scoped secret store (name → ciphertext). They are runtime data and
  never projected from Git.
- A secret's value is the same structured object today's encrypted `DeploymentConnection.credentials` /
  `WebhookEndpoint.secret` holds (a single string for webhooks), so the deployment code reads it unchanged. Names are
  unique per tenant and may be shared by several connections or webhooks.
- Secret names are derived from the connection's name (lowercase, other characters → `-`; a hash when nothing is left;
  `-2`, `-3` on collision with any existing secret) or `webhook-<name>`; a row that already has a reference keeps it.
- Bootstrap moves each existing connection's and webhook's encrypted value into the store under that derived name and
  writes it as the reference, so no deployment loses its credential. Unnamed webhooks get a unique name from their URL
  host.
- A reference with no stored value is allowed to merge (a reviewer may add the value after); synchronization reports it
  as a warning on the tenant status and a deployment using that connection fails with a clear "secret `<name>` is not
  set" error.
- Validation, index errors and PR descriptions never print a secret value.

## Database role after this change (Git-mode tenants)

| Stays authoritative in the database | Becomes a projection of Git |
|---|---|
| repository binding (`TenantGitBinding` URL, installation, branch, basePath, sync state) | everything in the File contents table |
| secret values | Tenant/Domain/Product identity and level keys (already projected) |
| users, roles, invitations, sessions | |
| install-wide defaults (built-in tiers, classification levels, emitters, `CodegenConfig`, `AiConfig`) | |
| runtime state: change sets, jobs, runs, attempts, receipts, notifications, governance requests, audit log | |

Resolution order for any configurable value: product `.config` → tenant `.config` → install default (domains have no
`.config/`).

Rows the application creates itself — the `GitOps repository <binding>` connection and the `GitOps · same repository`
workflow made by `ensureDefaultWorkflow` — carry `system = true`. They are derived from the binding, never written to
files, never changed or removed by the projection, and a file entry reusing their name is an index error.

## Editing flow

- Settings screens for the models above keep their forms. In a Git-mode tenant, **Save** writes a private change-set
  item for the corresponding config file instead of the row, and the screen shows the draft/PR state (as the GitOps
  workspace does). The saved value takes effect only after the PR merges and synchronization projects it.
- `ChangeSet` gains tenant scope: `productId` becomes optional and a change set is scoped to a tenant or a product.
  It follows the existing rules: one open draft per author per scope (`openKey`), items keyed by path, conflicts detected
  per file by blob SHA, so a tenant draft and a product draft touching the same file conflict and resolve exactly as two
  product drafts do today. Branch names and PR titles use the tenant slug where they now use the product.
- Only projection writes touch the config tables in a Git tenant. Enforcement is the PostgreSQL trigger
  `superschema_guard_tenant_content` (extended in migration `20261204100000_config_in_git` to the config tables and the
  tenant columns the files own; `system` rows and built-in tiers/classifications are exempt); projection writes pass
  through `projectionTransaction`. No other writer is exempt: API routes, `gitops:config apply` and seeds of tenant data
  go through the same services and therefore through change sets. Protobuf option numbers are picked when the draft is
  saved, not by a background writer. Runtime models (`EnvironmentDeployment`, runs, receipts) are not config and keep
  writing directly.
- Config saves need an indexed repository: in a Git tenant whose root binding has not been indexed yet, they are
  refused ("Complete the initial import first"); only the setup paths (`saveTenantGitProfile`,
  `applyGitOpsConfiguration`, `saveProductSettings`) write rows before the first index.
- A draft never silently overwrites a newer file: saving onto a pending item whose base blob no longer matches Git is
  refused (`OUT_OF_DATE`); **Refresh** three-way merges the draft onto the new file and keeps it only when the merge is
  clean.
- Refused in Git mode, each with a message pointing to a pull request: environment renames/reassignment (edit
  `environments.yaml` and the workflow files together), tenant slug changes (move the folder), enterprise import, and
  connections or workflows scoped to a single entity.
- `saveProductSettings` (`src/services/gitops/settings.ts:447`) already turns product workflow edits into a change set;
  it writes `.config/workflow.yaml` instead of the Product document's `configuration` block.
- Validation before merge (GitOps check / PR check) covers config files: schema of each kind, references resolve
  (a workflow's connection exists, product stages name tenant environments, a dictionary entry's classification
  exists), and **protobuf option numbers are unique within the tenant and never reused**. `attributes.yaml` carries a
  `reserved` list; deleting an attribute moves its number there. The check compares the PR's file against the base
  branch's file only (no history scan): a number may not appear twice across attributes and `reserved`, and no number
  present in the base may disappear from both. The second of two PRs that picked the same number fails and must re-pick.
  The UI picks the next free number (above every assigned and reserved number) when drafting.
  `MetadataAttributeCounter` is no longer used for Git tenants.
- Tier and classification existence needs the install's built-ins, which only the application knows: the app's PR
  submit and synchronization check them; the offline CI check (`npm run gitops:validate`) skips them.

## Bootstrap and rebuild

- The initial import PR (bootstrap) exports the tenant's current configuration into `.config/` files and level files,
  alongside content, and is tenant-scoped when it carries tenant files. Every product with settings gets a
  `.config/workflow.yaml`, and every non-system row is exported (without a reference when it has no stored value), so
  nothing is retired at merge. The export is validated with the same reader as synchronization before the PR opens.
  After it merges, the database rows for those models are owned by the projection.
- Until a binding has indexed any config file, synchronization leaves the tenant's configuration rows untouched and
  notes "Configuration has not been exported to Git yet"; from the first indexed config file on, a missing file means
  the default.
- **Rebuild projection from Git** re-projects configuration as well as content. After this change, restoring a Git tenant
  needs only: the binding, secret values, users/roles, and runtime history.
- `gitops.config.yaml` keeps its role (binding, App, worker settings). Its per-product owners, stages and targets become
  the content of the bootstrap's `.config/workflow.yaml` rather than DB-only settings.

## Docs to update

`docs/repository-layout.md` (layout, level files, GitOps storage table), `docs/gitops-storage.md` (layout block,
"How synchronization reads the repository", recovery section), and the Event Schema Central layout notes if they mention
`<root>/environments/`.

## Resolved by the builder

- YAML schema per config file: `src/lib/gitops/config-files.ts` (strict; field names follow the DB/JSON shapes).
- Tenant tiers/classification levels: nullable `tenantId` on `ProductTier`/`ClassificationLevel`, unique per
  `(tenantId, name)` plus a partial unique index on built-in names; readers return built-ins plus the tenant's rows,
  tenant winning by name.
- Projection: a parallel config projector (`src/lib/gitops/config-projection.ts`) run inside `rebuildProjection`'s
  transaction (tiers before documents); files are read by `readSourceFiles` (`src/lib/gitops/source-files.ts`) and stored
  in `GitConfigDocument`.
- UI: `ConfigDraftNotice` on every config screen; forms show their author's draft values.

## Decisions made during implementation

| Decision | Why |
|---|---|
| Git-mode enforcement extends the PostgreSQL trigger, not `CONTENT_MODELS` | the JS guard was never called; the trigger is the real enforcement point |
| `system` flag on app-made connections/workflows | an explicit owner marker instead of inferring ownership from `credentialRef` |
| Secret key-name check limited to free-form parts; PEM check everywhere | entry names are user vocabulary (`SECRET` is a common classification) |
| `credentialRef` / `secretRef` optional; export all non-system rows | skipping credential-less rows would retire them at merge |
| Product `workflow.yaml` without `workflow:` uses the system workflow; reset to tenant defaults only when the file existed before | keeps bootstrapped products deployable |
| Environment renames, tenant slug changes, enterprise import refused in Git mode | a draft has one scope; these span files or folders |
| Config saves refused before the first index; config left untouched until a config file is indexed | no orphan drafts, no wiped settings for tenants indexed before this feature |
| Stale drafts refused; refresh three-way merges | a draft must not revert a merged change |
| Offline CI skips tier/classification existence | built-ins live in the application database |
| Deployed-state manifest moved to `<product>/.superschema/environments/<env>.json`; stage `path` removed | the spec's layout; per-stage output paths no longer apply |
