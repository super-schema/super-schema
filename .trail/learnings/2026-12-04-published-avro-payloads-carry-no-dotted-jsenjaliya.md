---
title: "Published Avro payloads carry no dotted aliases, so the old namespace is not kept as an alias"
author: Jsenjaliya
date: 2026-12-04
branch: docs/gitops-sync-layout
cost: { minutes: 1, tokens: 710 }
id: l-3768b7ad
scope: repo
status: active
src: agent
touches:
  - src/lib/codegen/avro-files.ts
  - tests/unit/lib/codegen/avro-files.test.ts
---

## Decided
When a named Avro type is moved into its Java package, the old full name is no longer written as an alias. Beta: no compat work.

## Tried and ruled out
- Keeping the dotted full name as an alias: AsyncAPI's avroSchema_v1 meta-schema only allows simple names in `aliases` (`^[A-Za-z_][A-Za-z0-9_]*$`), even though the Avro spec allows fully-qualified ones. Each affected record/enum gives about 9 cascaded oneOf errors (27 for AccountActivationDecisionEvent).
- Writing a simple-name alias: it resolves against the NEW namespace, so it points back at the type itself and does nothing.

## Watch out
Only the `aliases/0` pattern errors are real. The "must have required property items/size/symbols/values" lines are oneOf noise.

In the code: src/lib/codegen/avro-files.ts withJavaPackages; regression test in tests/unit/lib/codegen/avro-files.test.ts runs the output through createAsyncApiParser.
