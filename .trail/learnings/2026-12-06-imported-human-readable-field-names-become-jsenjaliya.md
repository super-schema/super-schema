---
title: "Imported human-readable field names become styled identifiers with a separate display name, not aliases"
author: Jsenjaliya
date: 2026-12-06
branch: feat/on-device-nl-and-standards
cost: { minutes: 1, tokens: 1051 }
id: l-e5442b7c
scope: repo
status: active
src: agent
touches:
  - src/lib/enterprise-import/plan.ts
---

## Decided
Enterprise import converts each attribute name to a field name in a chosen style (camel default; Pascal, snake, kebab, keep) and keeps the sheet spelling as the field's displayName. displayName is Super Schema metadata (Field.displayName column, library field JSON key); it is not emitted into Avro/Protobuf/etc. Dictionary entries (enterprise attributes) keep their readable names; library fields still link by dictionaryEntryName. AI matching embeds displayName ?? name so the readable spelling still drives similarity.

## Tried and ruled out
- Storing the readable name in Field.aliases: aliases are the field's old names (emitted as Avro aliases, used by rename-compat rules) and an enum field's symbols.
- Emitting displayName as TypeSpec @summary (JSON Schema/OpenAPI title): the TypeSpec source parser reads @summary back into decorators.summary, not displayName, so source round-trips would drift. Deferred until the parser maps it.

## Watch out
Migration 20261205100000_field_display_name rewrote existing tenant library field names to camelCase (collisions get 2, 3...) in SQL that mirrors formatFieldName; keep the two in step. Entities already created from a library were not renamed (breaking for published schemas). gitops canonical now writes displayName (null for most fields) into entity files.

In the code: src/lib/field-name-style.ts, src/lib/enterprise-import/plan.ts (fieldNameStyle, duplicate-field-name), prisma/migrations/20261205100000_field_display_name.
