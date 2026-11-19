---
title: "Event Schema Central validates level files strictly, so Super Schema's own keys must be allowed on the ESC side"
author: Jsenjaliya
date: 2026-11-19
branch: feat/event-version-inputs
cost: { minutes: 1, tokens: 1742 }
id: l-457bd5a3
scope: repo
status: active
src: agent
touches:
  - docs/repository-layout.md
  - docs/superpowers/specs/2026-11-18-event-version-inputs-design.md
  - src/lib/deployments/adapters.ts
  - src/lib/repository-layout/level-files.ts
  - src/lib/repository-layout/render.ts
  - src/services/deployment-layout.service.ts
  - src/services/events/event-deployment-artifact.ts
  - tests/unit/deployments/git-preview-contract.test.ts
  - tests/unit/lib/repository-layout/level-files.test.ts
---

## Decided
- ESC's required keys (displayName, ownership.team, criticalityTier, payload.schemaFormat, schemaPolicy) are written only into level files the PR creates, and missing values are refused only for those files. An existing ESC file keeps its own ESC keys, and a merge never manages them, so a catalog's hand-set tier or display name is never overwritten.
- A domain's ownership.team comes from the deployed product's team first, then another product's. The spec said "first product's team", but the product creating the file is the better owner.

## Watch out
- ESC rejects any top-level key missing from its TOP_LEVEL_KEYS (EVT204 for hierarchy files, EVT215/EVT210 for the topic file). Every key Super Schema writes (name, description, owners, tier, policyTemplate, codegen, asyncapi.source) must be allowed there. If an ESC-validated preview fails with those codes, extend ESC's key lists (proposal change 5, plus change 2 for asyncapi.source) rather than stripping keys in Super Schema.

In the code: src/lib/repository-layout/level-files.ts (escLevelKeys, criticalityTier), src/lib/deployments/adapters.ts (escProblems check). ESC: event_schema_central_action/configuration.py TOP_LEVEL_KEYS; docs/proposal-superschema-layout-alignment.md change 5.
