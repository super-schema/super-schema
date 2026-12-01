# Schema publication and deployment workflows

Implemented 2026-11-07; shared deployment configuration and target-driven methods added 2026-11-10. This is the operating guide for the schema deployment workflow. The earlier [tab plan](plans/2026-11-07-schema-versioning-and-deployment-workflows.md) and [Git assessment](plans/2026-11-07-git-deployment-repository-profiles.md) explain the original gaps.

## Publish is deploy (events, 2026-11-27)

Spec: [publish is deploy](superpowers/specs/2026-11-26-publish-is-deploy-design.md). A version is **published** when producers and
consumers can use it: when it is on the **first environment** of the default workflow. Plan 1 (this) covers events; entities and the
pin rule follow in Plan 2.

- **Default workflow.** The product's default workflow (**Product → Workflows**, "Default workflow"), else the tenant's (**Admin →
  Tenant → Workflows → Default workflow**, `/admin/tenant/workflows/default`). Its environment is the first environment. Without one the event's
  Publish button reads **Set up deployment** and links there. The tenant default is the usual setup; a product default is an
  optional override. A product default that cannot deliver events (no AsyncAPI target) is skipped for events, and the Publish menu
  says the tenant default is used instead; nothing is refused.
- **Production use.** Only confirmed deliveries count as being on an environment (`environment_deployments`): a registry or API
  delivery that succeeded, or a Git PR that **merged** into the environment's branch. An open, abandoned or closed PR is a proposal,
  so it never makes a version "in production" (for example when deciding whether an entity can be retired).
- **Publish.** The event header's **Publish {version}** versions the saved draft (a snapshot, as before) and queues delivery to the
  default workflow in one action. The dialog says where it goes and offers the PR title under "Delivery settings". A refused delivery
  keeps the version; the next Publish delivers it again without a new one. A second Publish while a delivery is queued, running or
  waiting for its PR is refused (`PUBLISH_PENDING`). A Git delivery from Publish generates code with the enabled (platform settings), installed Java
  generators (the default the deploy panel preselects); when none is, the PR's validation notes say so. Tenant, domain, product and
  `<event>.yaml` files are written only when they carry configuration ([repository layout](repository-layout.md#level-configuration-files)).
- **When it counts.** A registry or API delivery counts when its run succeeds. A Git delivery counts when its PR **merges**: the worker
  (`npm run deployments:worker`) checks open PRs on every pass, and the event page checks its own on load, so a merge shows even without
  the worker. A PR closed unmerged leaves the version off the first environment. **Stop waiting** (in the button's menu) lets you
  publish again without waiting for a PR (close it on GitHub yourself if it will never merge; if it merges later, the merge is still
  recorded unless a newer delivery reached the environment first), and cancels a delivery still queued. While a delivery is pending
  the header follows it.
- **Where versions are.** Each confirmed delivery writes a row in `environment_deployments`. Nobody records an environment by hand:
  the environment-to-branch mapping decides. The caret of the Publish button lists every environment of the default workflow with
  its version.
- **Promotion.** A version moves one environment up from **Deployments**; see the lifecycle below.

### Environment lifecycle

Decided 2026-11-30 ([spec](superpowers/specs/2026-11-26-publish-is-deploy-design.md#environment-lifecycle-2026-11-30)).

1. Environments are an ordered pipeline (tenant environments, or GitOps stages), each mapped to one Git branch (see
   [Environments and base branches](#environments-and-base-branches)). The default workflow's environment is the first.
2. New content enters only the first environment, only through **Publish**, as a snapshot (`1.1.0_snapshot`), and is tested there.
   Until it is promoted, republishing updates that snapshot in place.
3. A version is available on an environment once its PR merges into that environment's branch (registry or API: once the delivery
   succeeds). This is automatic; there is no manual record.
4. Promotion carries a version, unchanged, to the next environment. The **first promotion** (first environment → second) releases
   the snapshot (`1.1.0_snapshot` → `1.1.0`); this is the only time a version's name changes. Later promotions carry the same release.
5. Environments accumulate: a promoted version is available in addition to the versions already on that environment.
6. Above the first environment nothing is edited. A change is a new Publish and a new promotion chain.
7. The first environment keeps showing the snapshot it tested (`1.1.0_snapshot`); the release shows from the second environment up.
   A pipeline with a single environment never promotes, so its Versions tab keeps **Release**.
8. Only the environment's own branch counts. A PR into another base branch (the deployer's own, created from the environment's
   branch if missing) is a dead end: its merge does not put the version on the environment, and nothing is promoted from it.
9. Super Schema and the repository's own pipeline can both open promotion PRs. Both follow the
   [promotion standard](promotion-standard.md): the environment branch's content decides availability, PR trailers link a promotion
   to its origin, and the release files of a first promotion are always rendered by Super Schema.

**Built for events** (2026-11-30, the [event Deployments page](event-deployments.md)): no manual records; snapshots stay on the
first environment; a later environment takes only a version on the environment before it; a snapshot is released on its first
promotion; promotions reuse the previous delivery's generators; the first environment keeps showing the snapshot after the release.
**Not built yet** ([remaining work](superpowers/specs/2026-11-26-publish-is-deploy-design.md#remaining-work-2026-11-30)): entities
(their page still has manual records and a free version × environment choice), environments keeping every version (one row per
environment today), the one-step promote, and the [promotion standard](promotion-standard.md).

## Use the two tabs (schemas)

This section and the next describe a schema's (entity's) Deployments tab. An event has its own environment-first page: see
[event deployment](event-deployments.md).

**Schemas** generates and inspects artifacts. Its horizontal version tabs put drafts first, then published versions newest first. The sidebar summarizes the latest published version, falling back to the latest draft. Older versions are historical; their order does not establish retirement. **Publish schema** freezes an artifact for delivery. Regenerating an existing draft updates that draft; regenerating after publication creates a new artifact version.

Select a published version and click **Deploy…** to open **Deployments** with that exact format and version. This only navigates, using `tab=deployments&schemaFormat=<format>&schemaVersion=<number>`. Draft delivery is blocked on the server. An unavailable explicit selection is never silently replaced by the latest version.

**Deployments** has independent **Git PR**, **API endpoint**, and **Schema registry** flows. Configure shared connections and environment names at **Settings → Deployment environments and connections** (`/admin/settings/deployments`). Tenant administrators manage both. Environment inputs are selections from that tenant's configured list; active workflows must be updated or disabled before their environment can be removed.

Define reusable workflows from the rightmost **Product → Workflows** tab (`/schemas/<domain>/<product>?tab=workflows`). Existing `/workflows` links redirect to that tab. The list shows each saved workflow, delivery method/destination, supported targets, environment and enabled state; **Edit** opens its saved values. Product stewards can define a workflow with multiple supported datastores/formats, a default environment, a tenant connection, packaging behavior and default variables. Every selected target must support that delivery method in tenant settings. Existing schema-owned workflows remain available only to their original schema and can be edited or disabled from their product workflow page; the migration does not promote schema-specific subjects or metadata into product-wide defaults.

From a schema's **Deployments** tab, select a target, exact published version and saved workflow. Choose an environment, then supply only the workflow variables (for example PR title/contract version or registry subject). Git workflows inherit their repository and base branch; they are read-only on the deployment form and enforced on the server. API and registry flows can select another active tenant connection of the same method. **New workflow** opens the product Workflows tab. Connection credentials are edited only in tenant settings. The target selector sits above the workflow tabs. Avro, JSON Schema and Protobuf default to Git + schema registry; database and other targets default to Git + API. Tenant administrators can change the allowed methods per target and the fallback for other targets under **Target deployment methods** in deployment settings. Registry delivery remains limited to supported schema formats and the implemented Confluent-compatible protocol; native Pulsar admin/schema APIs require an adapter. Existing workflow methods are preserved as explicit mappings during migration. Active workflows must be updated or disabled before their method can be removed. Each available method shows its own variables, preview, execution action and history. Validate, review, then execute explicitly. Any selection or variable change clears the preview, as do method changes and Refresh. The preview expires after 30 minutes; changed connection/workflow revisions require a new preview.

The **Target versions** matrix (schemas only; an event shows each environment's version on its environment tab) compares recorded artifact versions across targets and environments. Artifact numbers are local to a target; the source entity version shown below a recorded artifact is the common identity for comparing generated outputs. An empty cell means nothing has reached that environment yet, not a failed delivery. Cells are filled by deliveries (a merged PR or a successful registry/API delivery), never by hand.

Artifact versions, source entity versions, destination contract SemVer, and registry subject versions are separate identities. Deployment never regenerates or rewrites the selected schema. A full file manifest and root file are frozen with a content hash. Partial/redacted bundles and references generated from unpublished entities cannot be delivered.

## Results and history

| Method | Successful receipt | Meaning |
| --- | --- | --- |
| Git PR | `pr-opened`, branch, commit SHA, PR number and URL | A real PR was submitted for review. Refresh PR status contacts GitHub. |
| API endpoint | `delivered` for other 2xx, `accepted` for 202, HTTP status | The receiving API accepted the handoff and owns subsequent work. |
| Schema registry | `registered`, subject, schema ID and subject version for each registered file | Schemas are available in that registry. |

Receipts do not assert that an application is running the schema. No method merges a PR, provisions infrastructure, or deploys application code. The global Deployments page shows recent receipts and separately lists recorded environments. Existing environment records remain manual assertions, with comparisons against the latest generated output. They are not live platform inspection. Recording a new assertion requires an exact published artifact version. Legacy scalar `deployed` markers appear as provenance with an unknown environment; no receipt or environment is invented for them.

## Install and run

The application uses `DeploymentConnection`, `DeploymentWorkflow`, `DeploymentRun`, and `DeploymentAttempt` tables. Migration `20261111000000_workflow_supported_targets` adds a supported-target array and backfills each existing workflow from its original format. The legacy primary format remains for compatibility; multi-target preview requests select one explicit format, and runs retain their exact format/version. Migration `20261110000000_shared_deployment_configuration` adds tenant environments and optional product ownership for workflow definitions, preserving existing schema workflows and recorded custom environments. Generate the client and apply migrations to the configured database before using the feature:

```bash
npm run db:generate
npm run db:deploy
```

PGlite applies the same migration SQL as PostgreSQL. Use the normal database startup/upgrade procedure in [database.md](database.md); do not open the same PGlite directory in a second process. These changes were verified on a freshly migrated in-memory PGlite database. Subsequent [local activation](deployment-activation.md) backed up and migrated the existing database, then started the app and worker.

Configure the existing secret encryption key (`SECRETS_ENCRYPTION_KEY`, with the application's existing authentication-secret fallback). Connection credentials are encrypted at rest, never returned to the browser, and omitted from audit state. Tenant administrators configure connections (`deploy.configure`); stewards and higher roles can save/run workflows within their resource scope (`deploy.run`). Viewers can inspect authorized history. Execution reloads the creator's current account and roles and checks access to every referenced artifact before delivery.

The request schedules an immediate attempt. Run an independent drain for restart recovery and retries:

```dotenv
DEPLOYMENT_WORKER_TOKEN=<a strong server-only random secret>
DEPLOYMENT_WORKER_URL=http://localhost:3000/api/deployments/process
```

```bash
npm run deployments:worker
# Drain once, for a scheduler:
npm run deployments:worker -- --once
```

The worker calls the application's exact `POST /api/deployments/process` endpoint with its bearer token. It never opens the database itself. Remote worker URLs require HTTPS; HTTP is limited to loopback. Each drain processes up to five jobs sequentially. Run this drain continuously or schedule it independently of browser traffic. On platforms that terminate request work early, the durable drain recovers abandoned leases.

Runs have `PREVIEWED`, `QUEUED`, `RUNNING`, `SUCCEEDED`, `FAILED`, or `UNKNOWN` status. Atomic claims and renewable leases prevent concurrent workers from owning the same job. Automatic retries use up to five attempts with backoff and supported rate-limit delays. Every attempt retains the same frozen plan and idempotency key. Git and registry unknown results can be reconciled from history. An uncertain API result is retried automatically only when the configured endpoint guarantees idempotency; otherwise it remains `UNKNOWN` for operator investigation. Do not create a new API intent until its previous outcome is understood.

## Git PR: one fixed hierarchy

Initial provider support is GitHub and explicitly allowed GitHub Enterprise hosts. Any owner/repository on those hosts can be configured; the code contains no Event Schema Central organization special case. GitLab and other hosting protocols require a future provider adapter.

Use an HTTPS repository URL (GitHub-style `git@host:owner/repo.git` URLs are normalized), the actual base branch, and either a GitHub token or GitHub App credentials. A token/App needs repository contents write and pull requests write permissions, plus access to the selected repository. An App connection supplies App ID, installation ID and PEM private key. **Verify connection** checks real remote repository write access.

```dotenv
# Default: github.com. Add GitHub Enterprise hosts explicitly when needed.
DEPLOYMENT_GIT_HOSTS=github.com,github.company.example
```

The generic artifact layout is opinionated:

```text
<repository-root>/<domain-slug>/<product-slug>/<schema-slug>/<contractVersion>/
  <original artifact files, e.g. <schema>.schema.avsc, <schema>.sql>
  .superschema/<format>.manifest.json        # entities; an event version is marked by generated/asyncapi/<event>.event.yaml
```

`<repository-root>` is the tenant-level **Repository root path** of the Git connection (or the GitOps binding's base path for GitOps-managed workflows); empty means the repository root. The tenant is implied by that root and the format by the file extension, so neither is a directory. Each target keeps its own manifest under `.superschema/`. Targets that share an extension (for example BigQuery and PostgreSQL DDL both write `<schema>.sql`) cannot both be delivered to one contract version: preview refuses a different file at the same path. Identity comes from saved Super Schema slugs. The entity must belong to a domain/product; tenant, domain and product segments must be lowercase kebab-case; an event's schema segment is its name as written. Choose destination SemVer explicitly, such as `1.0.0_snapshot`. Source artifact `v4` does not imply destination `4.0.0`. A target's files at a version are immutable in generic exports; different bytes require a new destination version. An event snapshot folder (`<version>_snapshot`) is replaced instead: the PR rewrites it and deletes files the snapshot no longer has, and a snapshot edited after its delivery is published again.

### Environments and base branches

Tenant deployment settings define environments as an ordered promotion pipeline (first stage → production), each with an optional description and Git branch. The order is the promotion path: an event moves from each environment only to the next one. Reorder by dragging or with the arrow buttons. Order lives in `Tenant.deploymentEnvironments`; descriptions and branches in `Tenant.deploymentEnvironmentDetails`.

Git connections have no base branch setting. Each environment maps to one base branch: the GitOps product stage branch for GitOps-managed workflows; otherwise the environment's configured branch, or a branch named after the environment (`Pre Prod` → `pre-prod`).

On a schema's deployment form, environments are a row of buttons (a dropdown above six environments); an event's page shows one tab per environment of the workflow, in this order, starting at the workflow's own environment. On a schema's form the base branch is shown under them as a branch label with where it comes from ("Configured branch for production", "Named after staging…", "GitOps stage branch for prod"); **Override** swaps in an input for this PR only, and **Reset** returns to the environment's branch. On an event's page the branch is on the environment's tab: the pencil edits it in place and ✕ returns to the environment's branch. Either way an override equal to the environment's branch is not sent; another branch is created from the environment's branch if the repository lacks it, and its PR is a dead end (its merge is not recorded as the environment, and nothing is promoted from it). GitOps stage branches cannot be changed: their promotion order is enforced.

The delivery branch is `<schema>-<contractVersion>-<YYYY-MM-DD>` (UTC), with `-2`, `-3`… when that day's name already exists.

The deployment form (and Publish) generates `<entity or event name>: <version> → <environment>`, the version being the one the PR carries (for example `AccountChanged: 1.2.0_snapshot → dev`). Users can edit the PR title or use **Reset to generated**. The reviewed title is the title submitted to GitHub.

Preview reads the actual base commit, validates the complete file set, rejects unsafe paths, collisions, symlinks and oversized/incomplete trees, and performs no Git writes. Its file browser lists every prepared path, including companion files/manifests, and classifies added, modified and unchanged files against that pinned base. **Content** shows the exact proposed file with read-only syntax highlighting; **Changes** shows added/deleted lines. Large diffs are explicitly bounded while Content/Copy retain the complete proposed file. A preview with no changed files cannot create a PR. The before-content, proposed files, title, branch and base commit are part of the frozen reviewed plan. Execution verifies the base is unchanged, creates a tree based on that commit, commits only the reviewed files, creates the reviewed delivery branch, then opens a real PR. Recovery checks the branch parent, complete unrelated base content, intended file bytes and delivery marker before reusing it. It never force-pushes. A moved base or conflicting branch requires a new preview.

Platform administrators can import an existing legacy token/App configuration through the **Git PR** connection tab in tenant deployment settings. It becomes a tenant connection. SSH credentials require a new token/App connection. Legacy bulk exports and fake status synchronization return `WORKFLOW_REQUIRED`; they cannot report fabricated commits or PRs.

## Event Schema Central contract bundles

Enable **Prepare an Event Schema Central contract bundle** on a Git workflow to use its companion-file contract at the same tenant/domain/product/schema hierarchy. This is a specialized preparation adapter, not a configurable organization/profile system. Existing tenant/domain/product policy must already be present in the destination. New parent onboarding is a separate repository change.

The target base must contain the modern `event_schema_central_action` tooling, prefixed hierarchy manifests and `.schema.avsc`/`.schema.json` payload convention. The inspected local Event Schema Central working tree has that contract; its locally cached `origin/main` did not. Land that migration or choose a matching base branch before delivery. The adapter checks the actual fetched base, not the user's local working tree.

Install an approved Event Schema Central toolchain with its `.venv`, Python requirements, Node dependencies, `git`, `make`, and Node available. Explicitly authorize repositories whose own validators may execute:

```dotenv
DEPLOYMENT_EVENT_REPOSITORIES=github.com/acme/event-schema-central
DEPLOYMENT_EVENT_TOOLKIT=/opt/event-schema-central-toolkit
```

The selected remote base is copied into a disposable directory. Dependencies come from the installed toolchain. The helper receives no publishing credential and a stripped environment. It runs as the application's OS user: deploy the application/toolchain with an appropriately isolated OS/container account and outbound policy. The allowlist is an explicit trust decision for repository-owned Python, Make and Node code. Workflow input cannot supply shell commands.

Choose **Event topic** or **Reusable entity**, then **Create contract**, **Add snapshot version**, or **Update snapshot**. Supply version metadata and a valid example. Topics require the repository's logical CloudEvent example; entities use a payload example. Optional shared topic configuration is changed only when supplied. Inherited payload format, naming, ownership and compatibility policy remain authoritative.

Only `_snapshot` targets are prepared. Released directories are immutable and promotion stays with the repository's release workflow. The selected payload bytes are preserved. The adapter adds the canonical payload filename, retains representable helper files, uses repository-owned AsyncAPI/SDK generation for topics, refreshes `product-manifest.json`, runs full `make check`, and checks evolution against the exact prospective tree. Failures stop PR creation. Only the selected contract and product manifest may be returned. A closure that needs independent reusable-entity mapping must be modeled explicitly in the destination; unsupported layouts fail rather than being flattened or rewritten.

Validation completed against disposable copies of `/Users/jsenjaliya/src/my/event-schema-central` for both the Avro `scm-case-created:2.0.0_snapshot` and Draft 2020-12 JSON Schema `user-link-tracked:1.0.0_snapshot` updates. Both passed the repository checks and evolution gate. The original checkout was preserved. Hosted PR creation still requires a configured destination connection and compatible remote base; no external PR was opened during implementation verification.

## API endpoint contract

Configure an HTTPS endpoint with no authentication, bearer authentication, or basic authentication. Optionally configure an HMAC signing secret. The transport pins DNS to public addresses, follows no redirects, and bounds request/response handling. The existing development-only `WEBHOOK_ALLOW_PRIVATE_TARGETS=true` permits a local HTTP test receiver; production retains the public HTTPS destination policy.

The JSON POST body is:

```json
{
  "payloadVersion": "1",
  "event": "schema.deployment.requested",
  "runId": "run-id",
  "idempotencyKey": "delivery-intent-uuid",
  "entity": { "id": "entity-id", "name": "Account", "tenant": "acme", "domain": "identity", "product": "accounts", "schema": "account" },
  "environment": "staging",
  "artifact": {
    "format": "avro", "version": 4, "sourceEntityVersion": 2,
    "contentHash": "sha256:...", "primaryFile": "Account.avsc",
    "files": [{ "path": "Account.avsc", "content": "exact published bytes" }]
  }
}
```

The request carries `Idempotency-Key`. With signing enabled, `X-Webhook-Signature` is `sha256=<hex HMAC-SHA256 of the exact body>`. Enable endpoint idempotency only if the receiver actually deduplicates this key. The receiver owns all subsequent actions. Arbitrary response bodies are not retained because they can echo credentials or sensitive data. No polling/callback protocol, custom response interpretation, or live deployment state is inferred.

## Confluent-compatible schema registry

Configure its HTTPS API base and bearer or basic credentials once in tenant deployment settings. Choose that registry when defining or running a product workflow. The adapter supports Avro, JSON Schema and Protobuf, discovers reachable dependencies, rejects missing references and cycles, and registers dependencies before the root. Self-contained schemas do not require a subject for every redundant helper file. Apicurio Registry serves the same protocol at `/apis/ccompat/v7`.

**Subject naming.** Each registry workflow has a **Subject naming** strategy that must match the producers' and consumers' `value.subject.name.strategy` / `key.subject.name.strategy`:

| Strategy | Subject | Kafka client class |
| --- | --- | --- |
| Topic name (default) | `<topic>-value`, `<topic>-key` | `TopicNameStrategy` |
| Record name | `<fully.qualified.Record>` | `RecordNameStrategy` |
| Topic and record name | `<topic>-<fully.qualified.Record>` | `TopicRecordNameStrategy` |

The record name is the Avro full name (`namespace.name`), the first Protobuf message's full name (`package.Message`), or the JSON Schema `title`. For a schema, the root subject is the **Registry subject** variable; under the record name strategy it may be left blank and is derived from the root schema. A dependency file without a mapped subject is registered under the name it is referenced by (Avro full name, Protobuf import path or JSON `$ref`), Confluent's default reference subject naming; the Protobuf metadata options file keeps `<subject>-metadata-options`.

**Events.** Allow **Schema registry** for **AsyncAPI (Events)** under **Target deployment methods** (it is off by default). An event's registry deployment registers the value schema of every message, and its Kafka key schema when it has one, from the published version, with internal metadata keys removed. Subjects come from the channel address (the topic) and the strategy; the preview lists them. The topic name strategies need a fixed channel address (no `{parameters}`). Under the topic name strategy a channel can carry only one value schema; use a record strategy for several message types per topic. One record shared by two channels is registered once; one subject with two different schemas is refused. Protobuf payloads must be self-contained.

Preview performs applicable compatibility checks. Execution checks each referenced schema with its resolved subject/version references, registers it or finds the identical existing schema, and records the registry's actual ID and subject version. Registration retries reconcile by schema lookup. A partial or lost response remains recoverable; already registered dependencies are reused. Registry registration does not create Kafka topics, promote Event Schema Central snapshots, or update producers and consumers.

## Schema compatibility at publish

Publishing an Avro, Protobuf or JSON Schema version checks the generated files against the earlier published versions of the same target with each format's own rules: Avro schema resolution (defaults, aliases, promotions, enum defaults), Protobuf wire rules (field numbers, wire types, labels, oneofs) and JSON Schema reader/writer rules (types, required, enums, bounds, content model, `$ref`, unions). Versions are compared only within the same entity MAJOR version, so a deliberate breaking change ships as a new MAJOR entity version.

The domain policy (**Admin › Domains**, policy template, **Schema Compatibility Mode**) sets the mode: `NONE`, `BACKWARD`, `BACKWARD_TRANSITIVE`, `FORWARD`, `FORWARD_TRANSITIVE`, `FULL` or `FULL_TRANSITIVE`, with Confluent semantics (transitive modes check every earlier version, the others the latest). Under a configured mode an incompatible version is refused (`INCOMPATIBLE_SCHEMA`) with the findings. Without one the check is advisory: BACKWARD against the latest version, recorded on the published version as `compatibility`, never refused. A version that cannot be parsed is recorded as unverifiable and never blocks.

JSON Schema follows Confluent's content-model rules: adding a property to an open content model (no `additionalProperties: false`) is not BACKWARD compatible, because earlier data may already carry that property with any value. The domain policy is written to the Git domain level file with the rest of `policyTemplate`.

## Verification and operating boundaries

See the [verification record](testing/deployment-workflows-verification.md) for completed checks and whole-repository failures, and the [activation record](deployment-activation.md) for running local services and remaining external setup.

The automated coverage includes byte/hash preservation, JSONB round trips, older-version selection, draft and closure access refusals, tenant isolation, credential sealing and audit redaction, revision/expiry checks, concurrent claims, lease recovery, retry behavior, GitHub REST tree/commit/PR reconciliation, HMAC/HTTP handoff with a real local receiver, registry references/compatibility/lookup protocol, and worker token authentication. Database tests apply the actual migration SQL. Chromium checks cover the real components at 1512, 760 and 390 pixels in light and dark themes.

Live credentials, a compatible remote contract base, the independent worker, and a real registry endpoint are operator configuration. Hosted GitHub PR and live registry acceptance are not claimed by the controlled protocol tests. The rollout retains all old manual environment history; it does not backfill invented external results.

### Shared deployment settings verification (2026-11-10)

- 62 focused tests passed across nine files, covering target method defaults/overrides, product and legacy workflow scope, tenant authorization, preview invalidation, credential handling, exact-version recording and migration preservation.
- TypeScript, scoped ESLint and `git diff --check` passed. The webpack production build used Node 22.22.2 with an isolated PostgreSQL configuration so build workers never opened local PGlite data.
- Chromium checked isolated renders of the real components with mocked server actions at 1512×861 and 390×844, including light/dark themes, target-driven tabs, registry selection, variable changes, tenant settings and product workflow creation. The checks reported no page errors or document overflow. These checks do not exercise authenticated server actions or external destinations.
- The local migration was validated on a stopped-database copy before applying it. Counts remained 90 entities, one connection, zero workflows, zero runs and zero recorded environments. The untouched backup is `data/backups/pglite-before-shared-deployment-settings-20261110T210407Z/original/`.
- The app was restarted at `http://127.0.0.1:3000`; its health endpoint confirmed the database, compiler and all eight emitter packages healthy. Current app launch metadata/logs are in `data/deployment-activation/shared-settings-app.json` and `shared-settings-app.log`.

### Workflow usability verification (2026-11-10)

- Implemented wrapping schema content controls, inherited Git repositories, the product Workflows tab with list/editor, multiple supported targets, generated editable PR titles, and the exact-file Git preview.
- Combined regression pass: 227 tests passed across 23 files, including schema history, product tab keyboard/URL behavior, workflow editing, target/tenant guards, additive migration preservation, PR title overrides, preview invalidation and exact preview-to-delivery files.
- TypeScript, scoped ESLint, webpack production build and `git diff --check` passed. The build used Node 22.22.2 with an isolated database configuration.
- Chromium checked the real product navigation, schema toolbar, workflow editor and Git preview at 2313×1322, 1512×861 and 390×844, with controlled data/server-action responses. The checks covered light/dark rendering, file content/diffs, multiple targets, inherited repository, generated/edited/reset titles, workflow list/edit, URL state and no document overflow. Authenticated live-page coverage was unavailable; no external PR was created.
- The additive migration was tested on a stopped-database copy, then applied locally. Counts and content hashes remained equal: 90 entities, zero workflows/runs/recorded deployments. The untouched backup is `data/backups/pglite-before-multi-target-workflows-20261110T220524Z/original/`. The restarted app's health endpoint reported the database, compiler and all eight emitter packages healthy.

## Product notes

- **Who may change the tenant default workflow** (2026-11-27). Saving the tenant default needs the deploy permission (`deploy.run`,
  stewards) at tenant scope, the same permission as saving a product's workflows; reading the tenant workflow settings page needs
  `deploy.configure` (admins). A tenant-level steward can therefore re-point the default for every product without its own. This is
  deliberate for now, to keep the permission model simple; revisit (require `deploy.configure` to save) if tenants need it.
