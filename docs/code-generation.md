# Code generation in AsyncAPI deployment PRs

When an event's AsyncAPI contract is delivered as a **Git PR**, the PR can also carry code generated from that exact
published contract. Consumers then get schema and code together, reviewed together and versioned together.

## How it works

1. A platform administrator enables generators in **Admin › Code Generation › Code generators** (`/admin/emitters/codegen`). The setting is
   platform-wide: one for every tenant. All are off until enabled. Each row also shows whether this server has the generator installed.
2. A product workflow that supports **AsyncAPI (Events)** over Git can save default generators and their options.
3. On an event's **Deployments** tab, the first environment's **Generated code** has a language selection box on its right (Java
   first, then every catalogued language). A language with nothing usable is disabled and marked "not enabled" (a tenant admin
   enables a generator here) or "not installed" (an admin installs it); its tooltip says how. The chosen language's generators
   show with their options. Without
   workflow defaults, the enabled, installed Java generators are selected. Workflow defaults are preselected and can be changed
   for this delivery. A default the tenant has since disabled shows as removed and is not sent. A promotion to a later
   environment does not ask: it uses the generators of the delivery that put the version on the environment before.
4. **Validate and preview** runs the selected generators in parallel against the frozen published `asyncapi.yaml` (never the
   draft). Their files join the PR plan under `<tenant>/<domain>/<product>/<schema>/<version>/generated/<language>/` (generators sharing a language add `/<role>` or `/<generator-id>`), plus
   `.superschema/codegen.manifest.json` (generator, version, options, file hashes).
5. The review modal lists **every** file in the PR: schema files first, then one collapsible group per generator, with a
   path filter and a **Changed only** toggle. Nothing is written until you confirm.

Generated code is an extra, never a gate. If any generator fails, times out or exceeds a limit (or a generator package is missing),
the preview still succeeds without generated code: the review shows a warning naming the cause, and you can create the PR with the
contract alone (Publish does the same, and the PR's validation notes say why). A PR never ships partial generated code. Code can be
generated afterwards. The server re-checks that every generator is still enabled when the delivery is queued and when it executes.

Generated files follow the same immutability rule as schema files: once a released contract version exists in the repository,
only an identical file set can be delivered there again. Choose a new contract version to change generators or options. An
event snapshot (`<version>_snapshot`) is the exception: it changes until it is released, so a delivery replaces its folder,
deleting files the new snapshot no longer has (the review lists them).

The delivery picker generates in one or more languages: tick languages in its selector (ticking one selects its first available generator, unticking drops its generators); each ticked language shows its generators and options, and every selected generator runs in the same preview. Each generator stands alone: one that fails (an error, a timeout, its limits, or the PR totals it would exceed) is skipped, the preview names it and why, and the other generators' code stays in the PR. Only when every selected generator fails does the PR carry the contract without generated code. In the delivery picker each generator is subtitled with its tool and version (e.g. *ZenWave SDK v2.8.1*, *Modelina v5.10.1*); a selected one also shows the folder it writes in the PR: `generated/<language>/`, or `generated/<language>/<role or id>/` when two selected generators share a language.

## Options: where each setting lives

| Setting | Lives at | Notes |
|---------|----------|-------|
| Which generators exist | Platform (**Admin › Code Generation › Code generators**) | Off until enabled; only verified generators are offered. One setting for every tenant. Every change saves itself (half a second after the last one); an invalid package pattern is not saved until fixed. |
| Style defaults (e.g. POJO `toString()`, date-time type, Modelina collection type) | Platform | Open **Configure** on an enabled generator. **Enforce** fixes a value for every workflow and deployment. |
| Package naming pattern (one for every language) | Platform | `{tenant}`, `{domain}`, `{product}`, `{schema}`; default `com.{tenant}.{domain}.{product}.{schema}`. Segments are lower-case identifiers; Go keeps the last segment only. |
| Package override for one schema | That entity or event | From an event's **Deployments** tab, **Packages** table (needs deploy rights on the schema's product). |
| Role, framework style, anything not enforced | Product workflow | The workflow's **Generated code** picker; only changed options are stored, so platform defaults keep applying. |
| Small tweaks | Delivery | The same picker on the Deployments tab, for this PR only. |

Each option in the picker shows where its value comes from: *Default*, *Platform default*, *Enforced by platform* (locked),
*Derived* (packages) or *Custom* (with **Reset**). The resolved values, including derived packages, are recorded in
`codegen.manifest.json`, so a changed default never alters an existing PR.

### Packages and shared entities

A package option left empty is derived:
- **API/event packages** (e.g. the code generator's `apiPackage`, Modelina `packageName`): the event's package.
- **Model packages** (the code generator's `modelPackage`): the message payload entity's package.

Entities the event uses through its pins, including nested references, keep **their owner's** package. `Money` owned by
*Finance / Billing* is generated as `com.acme.finance.billing.money.Money` in every PR that uses it, never re-declared per
event. For the code generator the preview hands the generator a prepared copy of the contract: payload schemas and their `$defs`
become named `components.schemas`, and each owned schema gets `javaType`.

Limits today:
- Owner packages for shared entities apply to the code generator's models. Modelina and the official templates put every model in the one
  package they are given.
- The code generator's messaging code imports models from a single `modelPackage`, the payload owner's. Models of other
  owners are generated in their own packages in the same run.
- Two different entities with the same name in one event cannot both be placed by name; they stay in the model package.
- A contract with messages but no operations gets the models only: the messaging-code step is skipped and the preview says so.

## Generators

| Id | Engine | Language | Notes |
|----|--------|----------|-------|
| `code` (**Java code generation**) | ZenWave SDK 2.8.1 | Java | One generator, steps into one folder: payload models, then the Spring Cloud Stream producer/consumer that imports them (role `provider`/`client`, style `imperative`/`reactive`). JSON Schema payloads become POJOs in their owners' packages (toString/equals, Jakarta validation, long integers, date-time type). Avro payloads become Avro `SpecificRecord` classes from the official Avro compiler (`avro-schema-compiler`, Avro 1.12), in its entity's **Java package**: event payloads are published with each entity's Java package as the Avro namespace of its records (the same package table as JSON Schema payloads: an override, else the tenant's pattern; nested types follow their entity), so the published full name, the registry's schema and the class agree. The former level namespace (e.g. `Acme.Payments.Checkout`) stays on each record as an alias, so a version published before stays compatible. A package change reaches Avro when a new version is published, with `String` strings and `BigDecimal` decimals; each named type is compiled once even when several messages embed it, and one name defined two ways (two versions of one entity) is refused. Protobuf payloads get no Java. Verified. Its maven layout is kept: `generated/java/src/main/java/<packages>` and in-memory test doubles in `src/test/java/<packages>`. |
| `modelina-<language>` | Modelina 5.10.1 | TypeScript, Java, Python, Go, Kotlin, Rust | Payload models only, every model in the one package it is given. JSON Schema payloads arrive as named schemas (models are named after them, not `anonymous_schema1`) in a copy declared AsyncAPI 3.0.0, the newest Modelina reads (it finds nothing in a 3.1.0 document). Avro payloads are read directly, because Modelina's AsyncAPI input cannot read them; Java models from Avro skip Bean Validation (Avro has no constraints). A contract without operations gets one synthetic send operation per message. Protobuf-only versions are refused with a note. Verified on JSON Schema and Avro payloads, with and without operations. |
| `asyncapi-markdown` | AsyncAPI template | Docs | Rendered Markdown documentation. Verified. |

Removed 2026-12-01: the official AsyncAPI templates for Node.js (Hermes, WebSockets), Java Spring Boot, Java Spring Cloud Stream,
Python Paho MQTT, Go Watermill and TypeScript NATS read AsyncAPI 2.x only and refuse every published contract (3.1.0), and the HTML
template needs a newer generator than the pinned `@asyncapi/generator` 1.x (its headless Chrome dependency also made the Node install
heavy). Python, TypeScript, Go and the other languages get payload models (Modelina); Java also gets messaging code. A messaging client
for another language needs an AsyncAPI 3 generator, added and smoke-tested as in [Adding a generator](#adding-a-generator).

Header value sources: for a provider, each send message gets (when any message of the event has a header source, and the message has a source or a required header) a generated `<Message>HeaderSourcesInterceptor` (a Spring `@GlobalChannelInterceptor`) next to the producer. It keeps a caller-supplied header, fills an absent one from its source (payload field, UUID, RFC 3339 time, named `Supplier` bean, `default`/`const`), and throws `IllegalStateException("Missing required header <name>")` when a required header is still absent. ZenWave's own header expressions are removed from its input, because its supplier code would overwrite a caller's value. A `$name` supplier needs a `Supplier` bean of that name in the application (CloudEvents id and time need none). The interceptor acts only on its message's payload class, so messages sharing a channel do not affect each other. The interceptors are generated only when the event has at least one header source; an event without any gets none and ZenWave's output is untouched. A message on a shared binding whose payload class cannot be determined (not a named schema, or a `javaType` that is not a plain class name) gets no interceptor, and a generation note says so; it then also has no required-header check. A missing or non-`Supplier` bean named by a `$name` source logs a warning, and throws `IllegalStateException("Missing required header <name>: no Supplier bean named <bean>")` when the header is required. An API or model package that is not a valid Java package name generates no interceptors, with a note.

Why the interceptor exists: a spike against ZenWave 2.8.1 (`docs/superpowers/specs/notes/2026-11-20-zenwave-header-spike.md`) found that it fills payload expressions (a caller's value wins) but its supplier expressions overwrite a caller's value, `$message.key` is unsupported, and `default`, `const` and `required` are not enforced. Verified: the generated sources compile (Spring Cloud Stream 4.1.3, Java 17). Not verified: a real `StreamBridge` send or test binder, the reactive style, nested Avro pointers. Two messages with the same payload class on one binding cannot be told apart by their interceptors (a generation note says so).

Event documents are AsyncAPI 3.1.0. Avro payloads are Avro 1.12.2 schemas, but their `schemaFormat` keeps AsyncAPI's
Avro media type (`version=1.9.0`, the only one AsyncAPI defines), so the AsyncAPI templates read them as Avro rather than
as opaque schemas; see [specification versions](specification-versions.md).

Only **verified** generators are offered to tenants: they passed `tests/integration/codegen/smoke.test.ts` on an installed
toolkit (the `VERIFIED` set in `src/lib/codegen/catalog.ts`). Today every catalogued generator is verified; a new one is added
unverified and not offered (never shown as broken) until it passes. An operator who installed it and ran the smoke test can
offer unverified generators with `CODEGEN_ALLOW_UNVERIFIED=true`; better, add the ids that passed to `VERIFIED`.

## Installing the toolkit (operators)

The Docker image ships every generator preinstalled. In a source checkout without `CODEGEN_TOOLKIT`, the app uses `./data/codegen`,
and **Admin › Code Generation › Code generators** lists the toolkit in two parts, each with its own **Install** (plus **Install all** when
both are missing), so an administrator installs only what they use:

| Part | Generators | Install needs | Run needs |
|------|------------|---------------|-----------|
| Node generators | Modelina models, AsyncAPI templates (Markdown docs) | `npm` on `PATH`, registry access | Node.js (the app's own) |
| Java code generator | `code` (ZenWave) | Maven (`mvn`) on `PATH` | JRE 17+ |

The Node generators share one pinned lockfile, so they install together, never one by one. Install runs the script below, skipping
the part not chosen (`--skip-node` / `--skip-zenwave`); one install runs at a time. The npm install reads the server user's
`~/.npmrc` and passes through `NPM_CONFIG_USERCONFIG`, `NPM_CONFIG_REGISTRY` and `NPM_CONFIG_CACHE`, so a private registry
works. Install from the app is allowed outside production, or with
`CODEGEN_ALLOW_INSTALL=true`. A selected generator that is not installed is skipped by **Validate and preview**; with none
left, the PR carries the schema files only.

Generators run from a pinned, preinstalled toolkit. Nothing is fetched at generation time.

```bash
scripts/install-codegen-toolkit.sh /opt/codegen      # Node generators (npm, scripts disabled) + ZenWave classpath (Maven)
export CODEGEN_TOOLKIT=/opt/codegen                  # the app reads this; without it every generator is "not installed"
CODEGEN_TOOLKIT=/opt/codegen npx vitest run tests/integration/codegen   # smoke-test what is installed
```

- Node generators: `tools/codegen/package.json` (AsyncAPI generator, official templates, Modelina) plus `tools/codegen/modelina.mjs`.
- ZenWave: `tools/codegen/zenwave/pom.xml`, resolved into `<toolkit>/zenwave/lib`. Runtime needs a JRE 17+ on `PATH`.
  The install calls `maven-dependency-plugin` fully qualified, because a bare `dependency:` prefix can resolve to an unrelated
  legacy plugin through `settings.xml` plugin groups.
- Node generators install only from the committed `tools/codegen/package-lock.json` (`npm ci`), which pins every transitive
  version. To change a version, edit `tools/codegen/package.json` and `src/lib/codegen/catalog.ts` together, run
  `npm install --package-lock-only --ignore-scripts` in `tools/codegen`, then point its URLs at the public registry with
  `node scripts/lockfile-registry.mjs --file tools/codegen/package-lock.json --registry https://registry.npmjs.org` before
  committing (a mirror host must never be committed; `npm ci` maps the public host to your configured registry).
- `npm ci` through a symlinked destination (macOS `/tmp`, `/var`) calls the lockfile out of sync; the script resolves the destination's real path first. If the Node part fails anyway, `--skip-node` still installs ZenWave, which is all the Code generator needs. The ZenWave `pom.xml` did not list every runtime dependency for a Maven-only classpath (`kotlinx-coroutines-core-jvm`, `snakeyaml-engine-kmp-jvm`, `urlencoder-lib-jvm`, `okio-jvm`, `json-smart`); the toolkit install resolves them, a hand-built classpath may not.
- `--skip-node` / `--skip-zenwave` install a subset. Maven resolves the ZenWave classpath with strict checksums (`-C`).
- The Docker image builds the toolkit in a `codegen` stage, adds a headless JRE and sets `CODEGEN_TOOLKIT=/opt/codegen`.

## Limits and settings

| Variable | Default | Meaning |
|----------|---------|---------|
| `CODEGEN_TOOLKIT` | `./data/codegen` | Absolute toolkit path. Set but blank = no toolkit (every generator is "not installed"). |
| `CODEGEN_ALLOW_INSTALL` | unset | `true` allows **Install** from the app in production. |
| `CODEGEN_ALLOW_UNVERIFIED` | unset | `true` offers catalogued generators that are not in `VERIFIED` (after you smoke-test them). |
| `CODEGEN_CONCURRENCY` | `2` | Generator processes running at once per app process; others wait. |
| `CODEGEN_TIMEOUT_MS` | `300000` | Per-generator timeout (clipped to the preview budget). |
| `CODEGEN_PREVIEW_BUDGET_MS` | `600000` | Whole code generation step of one preview. |
| `CODEGEN_MAX_FILES` / `CODEGEN_MAX_BYTES` | `3000` / 40 MB | Generated files per PR (each generator: ≤ 2,000 files, ≤ 20 MB). |

Schema files keep the existing 500 file / 10 MB delivery limit. **Validate and preview** waits for generation, so any proxy
or load balancer in front of the app must allow requests of at least 10 minutes.

Each generator runs in a fresh temporary directory, through argv (never a shell), with only `PATH`, `LANG`, `HOME`,
`npm_config_offline=true`, `ASYNCAPI_METRICS=false` and `SOURCE_DATE_EPOCH` in its environment. Its process group is killed at the deadline. Output
is read without following links: the output folder must be a real folder inside the temp dir, symlinks and hard links are
refused, a generator that writes no files fails, binary files are skipped and listed in the validation details. Options
are validated before spawn (text cannot start with `-`). Timestamps that generators stamp into `@Generated(date = …)` are
replaced with the version's publish time, so re-previews of the same version and options show no changes.

## Adding a generator

1. Add an entry to `src/lib/codegen/catalog.ts` (id, engine, artifact, version, option fields).
2. Pin it in `tools/codegen/package.json` (templates, Modelina) or `tools/codegen/zenwave/pom.xml` (ZenWave plugins).
3. Reinstall the toolkit and run the smoke test. Only ship generators that pass.
