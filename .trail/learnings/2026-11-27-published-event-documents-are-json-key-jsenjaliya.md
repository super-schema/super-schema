---
title: Published event documents are json (key order kept); draft generation reads unchanged references at their published version
author: Jsenjaliya
date: 2026-11-27
branch: main
cost: { minutes: 16, tokens: 95146 }
id: l-721f4bd5
scope: repo
status: active
src: agent
touches:
  - src/lib/references/closure.ts
---

## Decided
- `event_spec_versions.document` and `resolvedSpec` are PostgreSQL `json`, not `jsonb`. jsonb re-sorts object keys by length, which scrambled payload property order in Git files, generated code, Docs and the REST API.
- In draft mode the closure reads a referenced entity at its latest published version when its saved rows equal that version: no unpublished changes, and no open snapshot newer than its latest release. Generated output is then identical to published mode, so it publishes directly. The root is always read from its saved rows.

## Tried and ruled out
- Converting the draft `document`, `sourceDocument`, `frozenTraits` and `traits.spec` to json as well. The delete and usage guards search them with Prisma `array_contains` (`@>`), which only jsonb supports.
- Resolving a clean member to its open snapshot when a newer release exists. Published mode reads `latestVersionId` (the release), so the output would differ from what a published regeneration produces.

## Watch out
- `json` has no equality operator. Never compare these columns in SQL.
- Rows published before the migration keep their scrambled order until a new version is published.

In the code: prisma/migrations/20261126100000_event_version_json_documents, src/lib/references/closure.ts (loadContent, savedRowsArePublished), SchemasTab.tsx (publish button becomes "Regenerate from published and publish" when drafts were used).
