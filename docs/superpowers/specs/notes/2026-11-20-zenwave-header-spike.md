# ZenWave header-population spike (2026-11-20)

Throwaway spike for phase 0 of `2026-11-20-header-value-sources-design.md`. Spike code is not committed.

## Setup

- ZenWave 2.8.1 (pin in `tools/codegen/zenwave/pom.xml`), plugin `io.zenwave360.sdk.plugins.SpringCloudStreams3Plugin`, `role=provider style=imperative`, run the way `src/lib/codegen/commands.ts` runs it (`java -cp lib/* io.zenwave360.sdk.Main -p <plugin> apiFile=… targetFolder=…`).
- Input: one AsyncAPI 3 doc, two Kafka send operations (JSON payload `Order`, Avro payload `spike.avro.OrderAvro` from an `.avsc`), sharing a headers schema (required: `reqNoSource`, `tenant`) with `tenant` = `$message.payload#/tenantId`, `trace` = `$tracingIdSupplier`, `ce_id` = `$cloudEventsIdSupplier`, `kafkaKey` = `$message.key`, `withDefault` with `default: hello`, `reqNoSource` with no source.
- Evidence is the generated producer (`DefaultDefaultServiceEventsProducer.java`, `DefaultServiceEventsProducer.java`) and the plugin templates in the jar (`producer/partials/runtime-headers.hbs`, `common/Headers.hbs`). The generated code was read, not compiled or run.
- Toolchain finding: `mvn dependency:copy-dependencies` on the pinned pom does NOT yield a runnable classpath here. `json-schema-ref-parser-kmp-jvm` (Gradle module metadata) pulls no transitive deps through Maven, so generation died with `NoClassDefFoundError`s until these were added to the spike pom: `kotlinx-coroutines-core-jvm:1.11.0` (1.10.2 gives `NoSuchMethodError runBlockingK`), `it.krzeminski:snakeyaml-engine-kmp-jvm:4.0.1`, `net.thauvin.erik.urlencoder:urlencoder-lib-jvm:1.6.0`, `com.squareup.okio:okio-jvm:3.16.4`, `net.minidev:json-smart:2.5.2`. `scripts/install-codegen-toolkit.sh` uses the same pom, so the real toolkit likely has the same gap (not verified; out of scope for this task).

## What the generated producer does

`send<Op>(payload, headers)` does `headers = headers != null ? headers : new XHeaders(); processRuntimeHeaders(payload, headers, XHeaders._runtimeheaders);` then `streamBridge.send(...)`. `_runtimeheaders` holds ONLY properties that have `x-runtime-expression` (`tenant`, `trace`, `ce_id`, `kafkaKey`). `Headers.hbs` reads nothing else: no `default`, no `required`, no `const`. Every header gets an optional fluent setter, so (a) "every header an optional argument" holds natively.

`processRuntimeHeaders` per expression (after stripping `$message.payload`):
- `#/a/b` (payload pointer): `if (!headers.containsKey(key)) headers.put(key, value)` where value is read by `java.beans.PropertyDescriptor` getters, one per path part. Works for the Avro class too (generated getters), but only for bean-style getters.
- `$name` (supplier): `getSuppliedValue(name)` = `applicationContext.getBean(name)`; must be a `java.util.function.Supplier`; `headers.put(key, value)` UNCONDITIONALLY. Missing bean: `log.warn`, header left absent, send proceeds.
- `#{spel}`: filled only when absent.

## Per header form

| Form | Filled when absent? | Caller value wins? | Missing required fails the send? |
|---|---|---|---|
| `$message.payload#/tenantId` (JSON payload) | yes | yes | no |
| `$message.payload#/tenantId` (Avro payload) | yes (getter-based) | yes | no |
| `$tracingIdSupplier` (custom bean) | yes, if a `Supplier` bean of that name exists; otherwise warns and omits | NO: supplier overwrites the caller's value | no |
| `$cloudEventsIdSupplier` | same as above: no special casing, it is just a bean name the app must define | NO | no |
| `$message.key` | NO: treated as supplier bean `message.key`, not found, warn, omitted | n/a | no |
| `default: hello` | NO: ignored by the template (not in `_runtimeheaders`) | n/a | no |
| `const` | NO (same, ignored) | n/a | no |
| required, no source (`reqNoSource`) | n/a | n/a | NO: nothing validates; sends without it |

Custom supplier name: the generated code never references a bean type or name at compile time (string lookup at runtime), so any `$name` compiles; it resolves at runtime only to a bean named `name` implementing `Supplier`. The app (or a shipped helper config) must define `cloudEventsIdSupplier`, `cloudEventsTimeSupplier` and any author supplier as `Supplier` beans.

## Decision

Missing natively: caller-wins for suppliers, `default`, `const`, required-header enforcement, `$message.key`. A producer helper is needed. Suggested shape: a Spring `ChannelInterceptor` on the producer binding (or a `StreamBridge` wrapper) that, per header source emitted into the document, fills absent headers (suppliers, `default`, `const`) without overwriting a caller value, and rejects a send that lacks a required caller header. Alternative for suppliers only: emit them as payload-independent defaults handled by the helper instead of `x-runtime-expression`.

`$message.key`: not supported; the CloudEvents `partitionkey` header must stay `caller` (design §3 fallback) unless the helper resolves the message key itself.

HELPER_NEEDED: yes
KEY_EXPRESSION: no
