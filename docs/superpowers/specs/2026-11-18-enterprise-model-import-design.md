# Enterprise model import: tenant standard libraries, enterprise attributes, domains

Date: 2026-11-18. Status: approved for build (user asked to "design and build this completely").

## 1. Intent

An organization that already keeps its enterprise data model in a spreadsheet (entities grouped by subject area, each
with typed attributes) should be able to load it into Super Schema in one step and then reuse it:

- every attribute becomes an **enterprise attribute** (a tenant field dictionary entry, `FieldDictionaryEntry`),
- every entity becomes a **template in a tenant standard library** (named by the importer, e.g. "Enterprise Schema"),
  offered in the entity creation wizard next to the built-in Schema.org / Financial / Healthcare libraries,
- every subject area becomes a **domain** (created when missing).

Picking a library template in the wizard creates a regular entity in the product the user chooses (as the built-in
libraries do today, and as `2026-11-12-standards-alignment-design.md` §4 prescribes), with its fields linked to their
enterprise attributes.

## 2. Goals, non-goals, anti-goals

Goals
- Import from the admin **Dictionaries** page (`/admin/tenant/dictionaries`) via an **Import** button.
- Preview before writing: counts, the type mapping, every warning (type conflicts, unknown types, junk rows, orphan
  attributes, near-duplicate domain names), and what will be created vs updated vs kept.
- One all-or-nothing transaction on apply; re-import is idempotent.
- Tenant libraries appear in the Standards Browser as tabs, with search, alongside built-in ones.

Non-goals
- Importing relationships (foreign identifiers become a flag on the field, not a reference).
- Creating product-level entities during import (templates only; users instantiate them).
- Arbitrary column mapping UI. Headers are matched by name with synonyms (§5); a downloadable template documents them.

Anti-goals
- Any vendor-specific name, annotation, default, pack or code path. The feature is generic: library name is user input,
  default "Enterprise Schema"; headers are generic data-modeling terms.
- Partial writes on failure.

## 3. Approaches considered

| Approach | Trade-off | Verdict |
|---|---|---|
| A. Tenant library tables (`StandardLibrary`, `StandardLibraryEntity`) holding templates; wizard reads built-in + tenant | One migration; matches how libraries work today (templates instantiated into a product) | **Chosen** |
| B. Import entities as tenant-level ("Enterprise" level) entities | Creates 700+ owned, versioned entities nobody asked to own; not a library; no wizard integration | Rejected |
| C. A system domain "Enterprise Schema" with entities in its default product | Conflates library with domain; pollutes the domain list | Rejected |

## 4. Data model (migration `20261118110000_standard_libraries`)

```prisma
model StandardLibrary {
  id          String   @id @default(cuid())
  tenantId    String
  name        String          // "Enterprise Schema" (user input, 1..64)
  slug        String          // kebab of name; never collides with built-in sources (schema.org, financial, healthcare-fhir)
  description String   @default("")
  version     String   @default("1")   // bumped on each re-import
  sourceName  String?         // original file name of the last import
  createdBy   String
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  tenant      Tenant   @relation(fields: [tenantId], references: [id], onDelete: Cascade)
  entities    StandardLibraryEntity[]
  @@unique([tenantId, slug])
  @@unique([tenantId, name])
  @@map("standard_libraries")
}

model StandardLibraryEntity {
  id          String   @id @default(cuid())
  libraryId   String
  name        String
  description String   @default("")
  category    String?         // subject area (the domain name from the sheet)
  fields      Json            // LibraryField[] (below)
  library     StandardLibrary @relation(fields: [libraryId], references: [id], onDelete: Cascade)
  @@unique([libraryId, name])
  @@index([libraryId, category])
  @@map("standard_library_entities")
}
```

`LibraryField` (TypeScript, zod-validated): `{ name, type, precision?, scale?, maxLength?, nullable, isKey, isForeignKey,
role?: "data" | "reference" | "lookup" | string, description, dictionaryEntryName }`.

`FieldDictionaryEntry` gains `precision Int?`, `scale Int?`, `maxLength Int?` so an enterprise attribute carries its full
type (breaking changes are acceptable; project is in preview).

## 5. Spreadsheet format (generic)

Accepted inputs (≤ 10 MB total, ≤ 50k attribute rows):
- **Excel** workbook (`.xlsx`) with an Entities sheet and an Attributes sheet, or
- **CSV**: one attributes CSV (required) plus an optional entities CSV (UTF-8, BOM tolerated, comma/semicolon/tab
  auto-detected, quoted multi-line cells). A file's role is detected from its headers (an `Attribute` column = attributes).
  Without an entities file, entities are derived from the attribute rows (domain = most frequent attribute domain,
  no description).

Sheet and header matching is case/space-insensitive with synonyms:

- Entities sheet (`Entities` | `Entity` | `Tables`): `Name` (`Entity`, `Entity Name`), `Domain` (`Subject Area`, `Area`),
  `Comment` (`Description`, `Definition`).
- Attributes sheet (`Attributes` | `Columns` | `Fields`): `Entity`, `Attribute` (`Name`, `Attribute Name`, `Column`),
  `Data Type` (`Type`), `Primary Identifier` (`Primary Key`, `PK`, `Key`), `Foreign Identifier` (`Foreign Key`, `FK`),
  `Mandatory` (`Required`, `Not Null`), `Domain`, `Function` (`Role`), `Comment` (`Description`, `Definition`).
  Extra columns are ignored and listed in the preview.
- Flags are true for `X`, `Y`, `Yes`, `True`, `1` (case-insensitive); anything else is false.

## 6. Type mapping (pure function, unit tested)

| Source | Field type | Extras |
|---|---|---|
| `Variable characters (n)`, `Characters (n)`, `Varchar(n)`, `Char(n)`, `Text`, `String` | `string` | `maxLength = n` |
| `Number` | `numeric` | |
| `Number (p)` / `Integer` / `Int` | `integer` when no scale; `decimal` with `precision=p, scale=0` when p > 18 | |
| `Number (p,s)`, `Decimal (p,s)`, `Numeric (p,s)` | `decimal` | `precision`, `scale` |
| `Money`, `Currency` | `decimal` | `precision=19, scale=4` |
| `Date` | `plainDate` | |
| `Date & Time`, `Timestamp`, `DateTime` | `utcDateTime` | |
| `Time` | `plainTime` | |
| `Boolean`, `Bit` | `boolean` | |
| `Variable binary`, `Binary`, `Blob` | `bytes` | |
| anything else / empty | `string` | warning `unknown-type` |

## 7. Import semantics

Parse → normalize → plan (pure) → apply (one transaction, tenant advisory lock, `IMPORT_TRANSACTION_OPTIONS`).

- **Junk rows** (attribute rows whose entity is not in the Entities sheet, or rows with an empty name) are skipped and
  reported. An attribute whose entity is missing from the Entities sheet but has a plausible name is still reported, not
  invented.
- **Domains**: one per distinct, trimmed domain name. Existing domains (by name, case-insensitive) are kept; missing ones
  are created through `createDomainRow` (which applies the name/slug rules). Near-duplicates (`Case` / `Cases`, case
  differences) are warned, not merged. Domain creation can be switched off in the dialog.
- **Enterprise attributes**: one dictionary entry per distinct attribute name. Type = most frequent mapped type
  (ties → widest: larger `maxLength`/`precision`); description = most frequent non-empty comment. Conflicts are warned with
  the per-entity variants. Existing entries are **kept** by default; option "Update existing attributes" overwrites type,
  description and limits. Entry names follow dictionary name rules; invalid names are reported and skipped.
- **Library**: created when the name is new, else updated (option to pick an existing tenant library). Entities are
  upserted by name; entities no longer in the sheet are removed from the library (it is a reference catalog, not owned
  data). Each field keeps its own per-entity type/limits/description and its `dictionaryEntryName`.
- **Field names**: each attribute name becomes a field name in the chosen style (camelCase by default); the sheet's
  spelling is kept as the field's `displayName`. Requirements and decisions:
  `2026-12-05-import-field-names-and-display-names-design.md`.
- **Result report**: created/updated/kept/skipped counts per kind plus all warnings; audited (`withAudit` /
  `auditInTransaction`, entityType `StandardLibrary`).

## 8. Surfaces

- **Service** `src/services/standard-library.service.ts`: `listTenantLibraries`, `getTenantLibraryTemplates`,
  `deleteTenantLibrary`, `previewEnterpriseImport`, `applyEnterpriseImport`. Every function checks permissions itself
  (`tenant.admin` for import/delete; any tenant member for read).
- **Parser/mapping** `src/lib/enterprise-import/` (`read.ts` turns uploads into row tables: xlsx via `exceljs`, CSV via
  `papaparse`; `headers.ts`, `types.ts` mapping, `plan.ts` pure planner). No vendor strings.
- **Route** `POST /api/admin/enterprise-import` (multipart: `files` (1–2), `libraryName`, `createDomains`,
  `updateExisting`, `fieldNameStyle`, `mode=preview|apply`); route handler avoids the 1 MB server-action body limit. `GET ?format=xlsx|csv`
  returns a blank template (xlsx workbook, or the attributes CSV header).
- **UI**: Import button in the `DictionariesAdmin` header → `EnterpriseImportDialog` (stages: choose file + options →
  preview with tabs Summary / Warnings / Type mapping → importing → result). Tenant libraries also listed (with delete) in
  the dictionaries admin.
- **Wizard**: `StandardsBrowser` receives tenant libraries (server-fetched via `GET /api/standard-libraries`) and shows a
  tab per tenant library plus a category filter; `handleStandardSelect` carries `nullable`, `isKey`, `precision`, `scale`,
  `maxLength` (as `decorators.typespec.validation.maxLength`) and links each created field to its dictionary entry by name.

## 9. Left to the builder

Exact component layout, error copy, test fixture shape (a small generated xlsx, never the user's file), and how the
blank template is generated.

## 10. Decisions made by the assistant (user may revisit)

- `Number` → `numeric`, `Money` → `decimal(19,4)`, unknown types → `string` with a warning (no rows lost).
- Domains are created by default; near-duplicates are warned, never merged.
- Re-import keeps existing enterprise attributes unless "Update existing" is chosen; library contents are replaced.
- Library templates are not owned entities; users instantiate them into a product through the wizard.
- `exceljs` for xlsx and `papaparse` for CSV (both MIT). SheetJS was rejected: its npm release is stale (0.18.5, known
  CVEs) and current builds ship only from its own CDN.
