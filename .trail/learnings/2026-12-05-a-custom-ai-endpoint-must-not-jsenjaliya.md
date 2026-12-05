---
title: A custom AI endpoint must not be sent a temperature for pipeline steps
author: Jsenjaliya
date: 2026-12-05
branch: feat/ai-settings-provider-cards
cost: { minutes: 1, tokens: 2329 }
id: l-660ec2d9
scope: repo
status: active
src: agent
touches:
  - src/app/api/ai/complete/route.ts
  - src/services/ai.service.ts
  - tests/unit/api/ai-complete-route.test.ts
---

## Decided
Pipeline model steps answered by the server (`/api/ai/complete`) send `temperature: 0` only to Ollama/vLLM. A custom endpoint keeps its own default.

## Tried and ruled out
Forcing `temperature: 0` for every provider: the company's Claude gateway (custom provider, a recent Claude model) answers HTTP 400 to every call that carries it, while the entity wizard route, which sends no temperature, works. Every server-side step of the phrase pipeline failed on that setup.

## Watch out
Any new server call through `CustomAiClient` should leave `temperature` unset unless the endpoint is known to accept it.

In the code: src/app/api/ai/complete/route.ts (provider check before `client.complete`), CustomAiClient in src/services/ai.service.ts only sends temperature when given; test in tests/unit/api/ai-complete-route.test.ts.
