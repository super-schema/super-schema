---
title: Built-in traits like CloudEvents change in place; never add a new built-in definition to change one
author: Jsenjaliya
date: 2026-11-21
branch: feat/schema-change-safety
cost: { minutes: 26, tokens: 629368 }
id: l-cc0a1e3d
scope: repo
status: active
src: agent
touches:
  - "src/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/components/EntityVersionList.tsx"
  - "src/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/entity-workspace.tsx"
  - "src/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/version-actions.ts"
  - src/lib/entity-versioning/types.ts
  - src/services/entity-version.service.ts
  - tests/integration/db/entity-versioning-pglite.test.ts
  - tests/unit/components/entity-version-compare.test.tsx
  - "src/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/actions.ts"
  - "src/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/components/SchemaVersionList.tsx"
  - "src/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/components/SchemasTab.tsx"
---

## Decided
- When a built-in (bundled) trait needs to change, edit its existing definition in place: same id, same name. Do not add a new versioned definition (e.g. cloudevents@1.1) next to it. The user rejected adding more built-ins.
- Published event versions froze what they used, so an in-place edit reaches drafts only; their next publish is bumped by the normal rules.

## Tried and ruled out
- Following the file's documented rule "changing a definition = a NEW id and a new name, never an edit" by adding cloudevents@1.1 named CloudEvents.auto and w3c-trace-context@2. Rejected by the user: it multiplies built-ins tenants have to choose between.

## Watch out
- ensureBundledTraits currently never edits a row it created; it needs an update path that rewrites spec (and headerSources) of a tenant's bundled row when the definition changes.
- The header comment in bundled-traits.ts still states the old rule until the header-value-sources work lands.

In the code: src/lib/events/bundled-traits.ts (header comment, BUNDLED_TRAITS), services/events/bundled-traits.service.ts (ensureBundledTraits). Spec docs/superpowers/specs/2026-11-20-header-value-sources-design.md §5.
