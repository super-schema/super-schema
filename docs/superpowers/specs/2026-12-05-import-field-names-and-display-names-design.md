# Importing schemas: field names as identifiers, readable names as display names

Date: 2026-12-05. Status: built for the enterprise model import (commit `919ef1ed`) and offered on every other schema import (R7).
Extends `2026-11-18-enterprise-model-import-design.md` §7 (import semantics) and §8 (surfaces).

## 1. Original request (product owner, verbatim)

> Many times it's possible that the enterprise schema or the standard schema library the user imports may have a field
> name that is more human readable. So we need to provide option at a time of importing to convert that into kebab case
> or the snake cases, etc.. That we can use as a field name, which needs to be like a slug ID. The human-readable name
> can be just an alias, We probably have a placeholder where we can capture the alias in the schema field. So let's
> implement this change and for the existing pp enterprise schema let's also migrate them to follow this.

Follow-up clarification:

> This display name can be on the super schema side. We don't necessarily have to propagate that to the Avro schema and
> other schema where we dont have a clear way of putting display name, If the schema supports it, then we can use it.

## 2. Product requirements

| # | Requirement | Status |
|---|-------------|--------|
| R1 | When importing a schema whose field names are human readable ("Payment Status Code"), the user picks how those names become field names. | Done (enterprise import) |
| R2 | Styles offered: camelCase (default), PascalCase, snake_case, kebab-case, keep as written. | Done |
| R3 | The field name is an identifier, like a slug: ASCII letters and digits, with the style's separators. | Done |
| R4 | The human-readable name is kept on the field as its **display name**, not thrown away. | Done |
| R5 | The display name is Super Schema metadata. It is emitted into a target schema only where the format has a clear place for it (JSON Schema / OpenAPI `title`), never forced into formats without one (Avro, Protobuf, DDL). | Stored; no emission yet (see §4) |
| R6 | Existing imported enterprise data (the "pp" enterprise library) is migrated to follow this: field names converted, readable names kept as display names. | Done (migration) |
| R7 | The same option applies to every schema import that can bring readable names (JSON Schema, OpenAPI, TypeSpec, Avro, Protobuf, BigQuery), not only the enterprise model import. These usually name fields as identifiers already, so the fix is **offered only when readable names are found**, not asked up front. | Done (offered on review) |
| R8 | Two readable names that become the same field name in one entity are reported, not silently merged. | Done |
| R9 | The display name is visible and editable on the field after import. | Done (field studio; wizard preview shows it) |

## 3. Decisions

- **Not `Field.aliases`.** The request suggested the alias placeholder, but `aliases` already holds a field's old names
  (emitted as Avro `aliases`, read by rename-compatibility rules) and, on enum fields, the enum symbols. A readable name
  there would become a fake Avro alias. A new `Field.displayName` column holds it instead.
- **Default camelCase.** Matches existing field naming and the AI pipeline's `toFieldName`, which now uses the same
  formatter (`src/lib/field-name-style.ts`).
- **Enterprise attributes keep readable names.** Dictionary entries are the canonical enterprise vocabulary; library
  fields link to them by `dictionaryEntryName`. AI field matching embeds `displayName ?? name`, so readable spelling
  still drives similarity.
- **Migration scope.** Tenant library field names were rewritten to camelCase with the old spelling as `displayName`
  (collisions get `2`, `3`, …). Entities already created from a library were **not** renamed: that would be a breaking
  rename of published schemas.
- **Other importers offer, not ask (R7).** A name counts as readable only when it contains whitespace; kebab, dotted and
  snake names are identifiers and never touched. When a reviewed import has readable names, a notice above the review
  (import dialog single and multi-asset review, the wizard's field preview and multi-asset review) offers Convert with a
  style (camel default; Pascal, snake, kebab). Only readable names change; collisions get `2`, `3`, …; the original is kept
  as `ParsedField.displayName` and stored on the created field. Converting resets row edits made before it on the dialog's
  review screens (they are re-seeded from the converted result). Shared models (`ModelFieldDefinition`) have no display
  name column: their names convert, the readable name is not kept.
- **Built-in standard libraries** (`src/lib/schema-standards/*.json`) already use camelCase field names; nothing to convert.

## 4. Open items

- **R5 emission.** Emitting `displayName` as TypeSpec `@summary` would give JSON Schema / OpenAPI a `title`, but the
  TypeSpec source parser reads `@summary` back into `decorators.summary`, not `displayName`, so a source round trip would
  drift. Needs the parser to map it first.
- Field names that start with a digit after conversion (`1099 Code` → `1099Code`) are not valid identifiers in most
  targets; not handled yet.

## 5. In the code

`src/lib/field-name-style.ts` (styles, `formatFieldName`), `src/lib/enterprise-import/plan.ts` (`fieldNameStyle`,
`duplicate-field-name`), `src/components/custom/admin/EnterpriseImportDialog.tsx` (Field names select),
`prisma/migrations/20261205100000_field_display_name/migration.sql`, field studio display-name input;
other importers: `src/lib/importers/readable-field-names.ts`, `src/components/custom/ImportDialog/ReadableFieldNamesNotice.tsx`.
