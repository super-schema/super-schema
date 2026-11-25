---
title: "Generated schema versions live in their own immutable table, not in entity metadata"
author: Jsenjaliya
date: 2026-11-25
branch: main
cost: { minutes: 57, tokens: 1098604 }
id: l-0fc54ead
scope: repo
status: active
src: agent
touches:
  - tests/unit/access/schema-versions-scan.test.ts
  - tests/unit/api/v1/api-access.test.ts
  - tests/unit/api/v1/emit-compiler-share.test.ts
  - tests/unit/api/v1/emit-notifications.test.ts
  - tests/unit/api/v1/emit-reference-access.test.ts
  - tests/unit/api/v1/schema-version-redaction.test.ts
  - tests/unit/services/entity.service.test.ts
  - tests/unit/validation/entity-alerts.test.ts
  - src/services/entity.service.ts
  - tests/integration/db/deployment-workflows-pglite.test.ts
---

## Decided
- Generated schema versions (per entity and target: draft / published / deployed, files, resolution, compatibility verdict) are rows of their own table, read and written only through the schema-versions store. A published row is frozen by a database trigger except moving between published and deployed; at most one draft and one deployed version per target (partial unique indexes). The old metadata key was moved into rows and removed in one migration, no fallback reader (pre-production).
- Publish and deploy answer CONFLICT when the row changed under them instead of rewriting the whole list.
- The v1 `GET /schemas/:id` answer still carries the versions under metadata.schemaVersions, built from the table and redacted for the caller, so the documented API shape is unchanged.
- The KD-046 redaction scan tracks the store accessors (loadSchemaVersions, loadTargetVersions, schemaVersionRecord) as well as the old key; the store module is a boundary like the redaction module.

## Watch out
- Tests that mock prisma need a schemaVersionRecord delegate: use tests/helpers/schema-version-store.ts (seed it with the old map shape, assert with versions()).
- Seed data must follow the table's rules: one draft per target, valid dates.

In the code: prisma/migrations/20261123100000_schema_versions_table, src/services/schema-versions.store.ts, docs/superpowers/specs/2026-11-21-schema-versions-table-design.md.
