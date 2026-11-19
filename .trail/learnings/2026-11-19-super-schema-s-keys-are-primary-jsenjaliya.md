---
title: "Super Schema's keys are primary in every Git file it writes; Event Schema Central adapts to read them"
author: Jsenjaliya
date: 2026-11-19
branch: feat/event-version-inputs
cost: { minutes: 1, tokens: 2389 }
id: l-2da5445f
scope: repo
status: active
src: agent
touches:
  - src/lib/repository-layout/level-files.ts
---

## Decided
- Super Schema owns every key it writes to Git: level files carry only Super Schema's keys (name, description, owners, tier, policyTemplate, codegen), never ESC's names next to them. Event Schema Central changes its toolkit to read them: name as displayName, owners.team as ownership.team, tier TIER_n as criticalityTier, and the payload format derived per event from its input files. When a file has both, the Super Schema key wins.
- A concept only ESC has becomes a Super Schema key first, and ESC reads that key; until it exists, ESC applies its own default.
- The workflow never refuses a preview over an ESC-only key.

## Tried and ruled out
- Writing ESC's required keys (displayName, ownership.team, criticalityTier, payload.schemaFormat, schemaPolicy) into level files a PR creates, and refusing when values were missing. Reverted at the user's direction: it duplicated Super Schema keys under ESC names and made Super Schema follow ESC's schema.

In the code: src/lib/repository-layout/level-files.ts (MANAGED_KEYS are the only keys written). Spec section "Level files: Super Schema keys are primary"; ESC docs/proposal-superschema-layout-alignment.md change 5.
