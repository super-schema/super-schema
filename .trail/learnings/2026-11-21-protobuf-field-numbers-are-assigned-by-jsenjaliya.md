---
title: Protobuf field numbers are assigned by the database and retired through version history
author: Jsenjaliya
date: 2026-11-21
branch: feat/schema-change-safety
cost: { minutes: 41, tokens: 549024 }
id: l-037144b3
scope: repo
status: active
src: agent
touches:
  - tests/unit/api/v1/api-endpoints.test.ts
  - tests/unit/api/v1/emit-compiler-share.test.ts
  - tests/unit/api/v1/emit-reference-access.test.ts
  - "src/app/(dashboard)/schemas/[domainSlug]/actions.ts"
  - "src/app/(dashboard)/schemas/[domainSlug]/components/DomainTypesTab.tsx"
  - "src/app/(dashboard)/schemas/[domainSlug]/components/data-type-edit.ts"
  - src/services/imported-links.ts
  - tests/unit/components/domain-types-tab-edit.test.tsx
  - tests/unit/services/imported-links.test.ts
  - src/lib/events/bump-rules.ts
---

## Decided
- Every field keeps a Protobuf number for life. The database assigns it (trigger on fields + superschema_next_field_number): one past every number a field holds or any entity version's fieldSnapshot froze, skipping 19000-19999. Application paths leave fieldNumber null and let the trigger number it; batch creates (wizard/import) number up front with numberNewFields, because a row trigger cannot see later rows of the same statement.
- A number is "retired" by history, not by a stored list: the reserved numbers/names are derived from released snapshots minus current fields. Explicit numbers a version gave to another field are refused (same field id or same name may keep/restore it).
- Renumbering a field is breaking in the Protobuf checker even when the old number is reserved: readers lose the value written under the old number.
- Re-pinning a reference to a newer entity MAJOR stays MINOR for the referencing entity (user decision); event pins moving back within a major are MAJOR.

## Tried and ruled out
- Computing max+1 in TypeScript per creation path: missed GitOps projection and imports, and reused a deleted field's number.

## Watch out
- loadReferenceClosure reads version history only with opts.protobufReserved (Protobuf target). Test mocks that emit every target need entityVersion.findMany.
- The backfill gave nulls their positional number by sortOrder (what emission used), so already-published schemas keep numbers; entities that extend a base may differ (inherited fields shifted positions).
- GitOps render (frozenClosure) and event payload rendering do not yet pass protobufReserved.

In the code: prisma/migrations/20261120100000_protobuf_field_numbers; src/lib/entity-versioning/field-numbers.ts; src/lib/references/closure.ts (attachProtobufReserved); src/lib/typespec-official/closure-emit.ts (injectProtobufReserved in standalonePlan and protobufPlan); src/lib/compatibility/protobuf.ts.
