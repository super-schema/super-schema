---
title: On-device AI counts as configured AI; the entity wizard generates in the browser
author: Jsenjaliya
date: 2026-12-06
branch: feat/on-device-nl-and-standards
cost: { minutes: 8, tokens: 153255 }
id: l-9a7cc494
scope: repo
status: active
src: agent
touches:
  - src/lib/field-name-style.ts
  - src/services/ai-config.service.ts
---

## Decided
When Admin > AI selects the on-device (builtin) engine, "AI and Natural Language" entity creation runs in the browser: the description is split into sentences and each runs as one phrase of the existing phrase pipeline (PhraseSession) over an empty draft, grounded by the domain's taxonomy pack and, when the tenant has one, enterprise matching. A server provider still uses /api/ai/generate-entity.

## Tried and ruled out
Gating the wizard on `isAiConfigured()`: it is `resolveAiConfig() !== null`, which is null for the builtin engine by design, so selecting on-device AI showed "AI not configured".

## Watch out
Whether on-device AI works is a per-browser fact (Chrome's LanguageModel API), not a server one: the page passes the engine kind, the NL step probes the browser (ready / download / not available). Server-side AI callers that still use `isAiConfigured()` (field suggestions) do nothing on the builtin engine.

In the code: resolveAiEngine in src/services/ai-config.service.ts; src/lib/ai/pipeline/describe-entity.ts; src/components/custom/EntityCreationWizard/on-device-generate.ts and NaturalLanguageInput.tsx.
