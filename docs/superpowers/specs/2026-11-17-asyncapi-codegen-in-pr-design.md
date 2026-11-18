# AsyncAPI code generation in deployment PRs — design

Date: 2026-11-17 · Status: ready for approval

## Intent

When an event's AsyncAPI contract is delivered as a Git PR, the PR should also carry client/server code generated from that exact contract, in the languages the deployer picks (Java via ZenWave, Node, Python, Go, .NET, TypeScript, docs…). Consumers then get schema and code together, reviewed together, versioned together.

Every file that will land in the PR must be visible in the PR review modal before anything is written.

Tenant admins decide which generators exist for their tenant (enabled/disabled per generator).

## Goals

- Run the reliable **official AsyncAPI generator templates** (https://www.asyncapi.com/tools/generator), **ZenWave SDK** for Java, and **Modelina** (official AsyncAPI model generator) when it covers a language the templates don't.
- Pick generators and their options per delivery, with defaults saved on the product workflow.
- Generated files join the same Git PR plan: same path validation, collision checks, immutability rules, diff and review.
- Review modal shows all PR files, grouped (schema files, then one group per generator), with counts, change status, filter, content and diff.
- Tenant-level enable/disable per generator, enforced on the server at preview and again at queue/execute.

## Non-goals

- Code generation for entity (non-event) schema targets.
- Delivering generated code through HTTP or registry methods (Git only in v1).
- Compiling, testing or publishing the generated code (the receiving repo's CI owns that).
- Tenant-supplied or arbitrary third-party templates.
- A remote runner service (the runner interface leaves room for it later).

## Anti-goals (failure even if it "works")

- A generator fails and the PR is opened without its files, or with a silent partial set.
- Any file is written to the repo that the reviewer didn't see in the modal.
- Templates fetched from npm or the network at request time, or unpinned versions.
- A disabled generator can still run via a stale workflow or a crafted request.

## Constraints and what exists today

- `prepareDelivery` (`src/lib/deployments/adapters.ts`) builds `plan.files` with `hierarchyFiles`, checks immutability via the per-format manifest, checks path collisions, then computes `plan.fileChanges` against the pinned base commit. `previewDeployment` stores the plan as JSON in `deploymentRun.snapshot` with `planHash = digest(plan)`; execute refuses if the hash changes. Generated files must live inside `plan.files` so they're hashed, reviewed and delivered with no new write path.
- `GitPrPreview` (`src/components/custom/deployments/GitPrPreview.tsx`) renders a flat file list with content and diff tabs.
- Running external tools: `prepareEventContract` (`src/lib/deployments/event-contract.ts`) spawns an operator-installed toolchain (`DEPLOYMENT_EVENT_TOOLKIT`) in a temp dir with stripped env, process-group kill and a timeout. Codegen reuses this pattern.
- Tenant deployment settings precedent: `Tenant.deploymentTargetMethods Json`, edited in `TenantDeploymentSettings`, enforced by `validateTargetMethod`, and listed in GitOps `assertContentWrite` (`src/lib/gitops/mode.ts`).
- Published event versions (release or snapshot, see the previous change) hold AsyncAPI **3.0** documents. `@asyncapi/converter` only converts up (2→3), so templates that cannot read v3 are excluded rather than down-converted.
- Runtime image is `node:22-alpine` (`.docker/Dockerfile`); ZenWave needs a JVM.

## Approaches considered

1. **Local toolchain on the app host (chosen).** Pinned generators preinstalled in an operator folder (`CODEGEN_TOOLKIT`), spawned per preview. Smallest change; matches the existing contract-preparation pattern. Costs: Node + JVM in the image; isolation is temp dir + timeout + stripped env.
2. Separate runner service (container over HTTP). Real isolation and separate images, but new infra to deploy and operate.
3. In-process JS libraries (Modelina + generator API). No spawn for Node generators, but can't run ZenWave and runs template code inside the app process.

Picked 1 (user decision, 2026-11-17), behind a `GeneratorRunner` interface so 2 can drop in later with no UI or data change.

## Design

### 1. Generator catalog (`src/lib/codegen/catalog.ts`)

Static, code-owned registry. Each entry:

- `id` (stable, e.g. `asyncapi-nodejs`, `zenwave-spring-cloud-streams`, `modelina-python`), `label`, `language`, `category` (`code` | `models` | `docs`), `engine` (`asyncapi-template` | `zenwave` | `modelina`).
- Pinned package/artifact and version (e.g. `@asyncapi/nodejs-template@x.y.z`, ZenWave SDK jar version).
- `options`: a zod schema plus UI field descriptors (text, select, boolean) with defaults, e.g. ZenWave `role: provider|client`, `apiPackage`, `modelPackage`; Modelina `packageName`; template parameters per its docs.
- `outputDir` default (`generated/<id>`).

Initial candidates. Each needs a passing **AsyncAPI v3 smoke test** to ship; one that fails is left out of the catalog, not shown as broken:

- Official templates: Node.js, Node.js WebSockets, Java Spring Boot, Java Spring Cloud Stream, Python Paho, Go Watermill, .NET RabbitMQ, TypeScript NATS, HTML docs, Markdown docs.
- ZenWave SDK: Spring Cloud Streams (provider/client), plus its JSON-Schema/Avro → POJO model plugins if they pass. ZenWave is the default Java choice; the official Java templates stay only if they pass v3 tests (builder's call to hide them if they duplicate ZenWave poorly).
- Modelina: payload models for languages without a passing template (e.g. TypeScript, Java, Python, Go, C#, Kotlin, Rust, PHP). Builder picks the set that produces clean output from our fixtures.

Note: exact v3 support per template and ZenWave plugin names were not verified during design (web search unavailable); the builder verifies against current releases.

### 2. Runner (`src/lib/codegen/runner.ts`)

```ts
interface GeneratorRunner {
  availability(ids: string[]): Promise<Record<string, { available: boolean; reason?: string }>>;
  run(input: { generatorId: string; asyncapiYaml: string; options: unknown; signal: AbortSignal }): Promise<ArtifactFile[]>;
}
```

`LocalGeneratorRunner`:
- Toolkit at absolute `CODEGEN_TOOLKIT` (Node `node_modules` with `@asyncapi/generator` + pinned templates + Modelina; ZenWave jar; `java` from the image). Missing piece → that generator is `available:false` with a reason ("ZenWave not installed on this server").
- Per run: fresh temp dir, write `asyncapi.yaml`, spawn with stripped env (`PATH`, `HOME=tempdir`, `LANG`, `npm_config_offline=true`, no app secrets), detached process group, killed on timeout (default 5 min per generator, `CODEGEN_TIMEOUT_MS`).
- Collect output: text files only. Binary files (e.g. a Gradle wrapper jar) are skipped and listed in plan validation ("Skipped 1 binary file from zenwave-…: gradle/wrapper/gradle-wrapper.jar").
- Caps (design call): existing `validateFiles` limits (500 files / 10 MB) stay unchanged for schema files. Generated files are validated by the same per-path/per-file rules but against their own budget: ≤ 2,000 files and ≤ 20 MB per generator, ≤ 3,000 files and ≤ 40 MB across all generators (`CODEGEN_MAX_FILES`, `CODEGEN_MAX_BYTES`). `validateFiles` gets a limits parameter rather than a separate validator. Exceed → preview fails naming the generator. `fileChanges[].before` is kept only for `modified` files (already the case), so the stored snapshot grows by at most the size of modified generated files.
- Concurrency (design call): a per-process semaphore limits concurrent generator processes (`CODEGEN_CONCURRENCY`, default 2); further runs wait in order.
- Errors: non-zero exit → `DeliveryError("<label> failed: <sanitized last 2,000 chars of stderr>")`. Preview fails as a whole (anti-goal: no partial PR).
- Determinism: run with a fixed `SOURCE_DATE_EPOCH` = version `publishedAt`; builder may normalize known timestamp lines if a generator embeds wall-clock dates, so re-previews show `unchanged`.

### 3. Tenant configuration

- Prisma: `Tenant.deploymentCodeGenerators Json @default("{}")`, migration authored against PostgreSQL.
- Shape (zod `CodeGeneratorSettingsSchema`): `{ enabled: Record<generatorId, boolean> }`. Absent = disabled (opt-in). Unknown ids ignored.
- Service: `getCodeGeneratorSettings` / `saveCodeGeneratorSettings` gated by `deploy.configure`, audited with `withAudit`. Add `deploymentCodeGenerators` to the GitOps `assertContentWrite` key list next to `deploymentTargetMethods`.
- Admin UI: new `codegen` view in `TenantDeploymentSettings` ("Code generation"). A table grouped by category then language: generator label, engine, pinned version, server availability badge, enable switch. An unavailable generator can be enabled (config is per tenant, availability per server) but shows a warning badge.

```
Code generation                                   [Save]
Code
  Java     ZenWave · Spring Cloud Streams   v2.x  ● available   [on ]
  Node.js  AsyncAPI Node.js template        v3.x  ● available   [off]
  Python   AsyncAPI Python Paho             v0.x  ▲ not installed [off]
Models
  TypeScript  Modelina                       v4.x  ● available   [on ]
Docs
  HTML     AsyncAPI HTML template           v3.x  ● available   [off]
```

### 4. Workflow defaults and per-delivery choice

- `WorkflowSettingsSchema` gains `codegen: z.array(z.object({ generatorId, options: z.record(z.unknown()) })).max(20).default([])`, unique by `generatorId`. Each entry's options are validated against the catalog schema on save and on preview.
- Product workflow editor (AsyncAPI-capable Git workflows) gets the same picker to set defaults.
- Delivery (`MethodDeployment` in `DeploymentWorkflowsTab.tsx`, event + `git` only): a "Generated code" fieldset under Workflow variables. It's preselected from the workflow's `codegen`, editable per delivery, and passed via `variables` (`WorkflowVariablesSchema` gains `codegen`). Changing it invalidates the current preview like the other inputs.

```
Generated code                        2 selected · goes to <version>/generated/
┌ Java ─────────────────────────┐ ┌ TypeScript ──────────────────┐
│ [x] ZenWave · Spring Cloud    │ │ [x] Modelina models          │
│     Role  [provider ▾]        │ │     Package [@acme/accounts] │
│     Package [com.acme.accts]  │ └──────────────────────────────┘
└───────────────────────────────┘
[ ] Node.js template   [ ] Python Paho   [ ] HTML docs
Not enabled for this tenant? Ask an admin (link to settings if canConfigure).
```

Only tenant-enabled generators appear. One that is enabled but unavailable on the server shows disabled with its reason. A workflow default whose generator was later disabled shows as a removed chip with "disabled by tenant settings", and is not sent.

### 5. Plan building (`prepareDelivery`, git branch)

After `hierarchyFiles` and only when `bundle.subjectKind === "event"` and `settings.codegen.length > 0`:
1. Server re-checks each generator id: in catalog, tenant-enabled, options valid, runner available. Else `DeliveryError`.
2. Runs generators **in parallel** (bounded by the concurrency semaphore) from the bundle's `asyncapi.yaml` (the frozen published content, never the draft). Preview stays synchronous (user decision, 2026-11-17): whole codegen step capped at 10 minutes (`CODEGEN_PREVIEW_BUDGET_MS`, same as contract preparation), per-generator timeout inside that budget. On budget exhaustion all children are killed and the preview fails naming the unfinished generators. Background/queued preview is a non-goal for v1; operators must allow ≥10-minute requests through any proxy (documented in `docs/code-generation.md`).
   UI while waiting: the Validate button shows a spinner and a live-ish status list ("Generating Java · ZenWave…", "TypeScript · Modelina ✓") driven by elapsed time and the selected generators (no streaming needed; results arrive with the preview).
3. Prefixes paths with `<gitArtifactRoot>/<outputDir>/`. Output dirs must be unique and must not overlap schema files.
4. Writes a manifest `<root>/.superschema/codegen.manifest.json` listing generator id, version, options and file hashes.
5. Appends everything to `plan.files` **before** the immutability, collision and `fileChanges` steps. Generated files then get the same guarantees: at an existing contract version, a different generated set fails with "choose a new contract version".
6. Adds validation lines: "Generated 37 files with ZenWave · Spring Cloud Streams 2.x (provider)".

Because files are in `plan`, `planHash` covers them, and execute delivers exactly what was previewed.

### 6. Enforcement at queue/execute

`queueDeployment` and `processDeploymentRun` re-check that every generator in the plan's codegen manifest is still tenant-enabled, mirroring `validateTargetMethod`. Disabled since preview → refuse with "Code generator X was disabled; create a new preview."

### 7. PR review modal (`GitPrPreview`)

- Header summary: `52 files · 49 changed · schema 3 · generated 49 (2 generators)`.
- File nav becomes a grouped, collapsible tree: **Schema files** first, then one group per generator ("Java · ZenWave (provider) — 37"), then folders inside each group. Each row keeps its added/modified/unchanged badge. Groups collapse by default when they have more than 50 files.
- A filter box above the tree (path substring) and a "changed only" toggle.
- Syntax highlighting: extend `fileFormat` by extension (`.java`, `.ts`, `.js`, `.py`, `.go`, `.cs`, `.kt`, `.md`, `.html`, `.json`, `.yaml`) using whatever `DetailPanel` supports; plain text otherwise.
- Content, Changes and Copy tabs stay as they are.
- Grouping is derived from the codegen manifest, which maps path prefixes to generators, so no new plan field is needed beyond the manifest file. The builder may add a light `plan.fileGroups` if that is simpler.

```
Review Git PR  [staging]
Accounts AccountChanged 1.2.1_snapshot → staging
main ← superschema/accountchanged-…   52 files · 49 changed
[filter paths…]  [x] changed only
▾ Schema files (3)
    asyncapi.yaml            added
    asyncapi.json            added
    .superschema/asyncapi.manifest.json
▾ Java · ZenWave (provider) (37)
  ▸ src/main/java/com/acme/…
▸ TypeScript · Modelina (12)
```

### 8. Toolchain packaging

- `tools/codegen/package.json` + lockfile pinning `@asyncapi/generator`, each template, and Modelina. `scripts/install-codegen-toolkit.sh` runs `npm ci --ignore-scripts` into `CODEGEN_TOOLKIT` and downloads the pinned ZenWave jar with a checksum check.
- Dockerfile: new stage that installs the toolkit, plus `openjdk17-jre-headless` (or the JRE ZenWave requires) in runtime. `CODEGEN_TOOLKIT` is set in the image. Without it, every generator reports "not installed" and the feature is inert.
- Docs: `docs/code-generation.md` covers the catalog, operator install, env vars, limits and how to add a generator. Update `docs/event-deployments.md`.

### 9. Tests

- Unit: catalog option schemas; tenant settings save/enforce; `prepareDelivery` with a fake runner (paths, manifest, immutability, failure → no partial plan, disabled generator refused, caps); `GitPrPreview` grouping, filter and counts; delivery picker (only enabled shown, unavailable disabled, defaults preselected, stale default flagged).
- Integration (pglite): preview → queue → execute with a fake runner; generator disabled between preview and execute is refused.
- Toolchain smoke tests (`tests/integration/codegen/`, skipped unless `CODEGEN_TOOLKIT` is set): run every catalog generator on a v3 fixture event and assert non-empty, deterministic output. This decides which generators ship.

## Left to the builder

- Exact template/ZenWave/Modelina versions and which pass v3 smoke tests.
- Option descriptors per generator (from each template's documented parameters).
- Timestamp normalization specifics; whether to add `plan.fileGroups`.
- Whether to use a tree or a flat grouped list inside each generator group for very large outputs.
