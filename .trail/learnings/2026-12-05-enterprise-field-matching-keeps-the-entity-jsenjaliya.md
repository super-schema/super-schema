---
title: Enterprise field matching keeps the entity boost light and pairs only sibling names
author: Jsenjaliya
date: 2026-12-05
branch: feat/ai-settings-provider-cards
cost: { minutes: 47, tokens: 1080303 }
id: l-e0735366
scope: repo
status: active
src: agent
touches:
  - src/lib/ai/pipeline/enrich.ts
  - src/lib/ai/pipeline/prompts.ts
  - src/lib/ai/taxonomy/decide.ts
  - src/lib/ai/taxonomy/enterprise.ts
  - src/lib/ai/taxonomy/suggestions.ts
  - src/services/enterprise-taxonomy.service.ts
  - tests/unit/lib/ai/pipeline/enrich.test.ts
  - tests/unit/lib/ai/taxonomy/enterprise.test.ts
  - tests/unit/lib/ai/taxonomy/suggestions.test.ts
  - tests/unit/services/enterprise-taxonomy.service.test.ts
---

## Decided
Fields a person names are matched to the tenant's enterprise model by static embeddings on the enterprise field NAME only, with a boost of 0.2 x the score range for the fields of the top 3 enterprise entities. A match is taken without the model at score >= 0.90; two matches are both added only when their names are siblings (same words but one: Device Type Code / Name); a name that implies a type (is/has, ... at/time/date, ... amount/cost) refuses a match of another type. Unsure fields go to the model (the phrase pipeline's match task; one batched pick call in the wizard).

## Tried and ruled out
- Embedding descriptions too: long generic descriptions drowned the names (top-1 0.78 -> ~0.30).
- BM25 + embeddings (RRF): no better than embeddings alone.
- Boost 0.25-0.35: more confident matches but precision fell (0.89 -> 0.78; "account type" -> Account Number).
- Pairs on score gap alone: "amount" also added Tax Total Amount, "memo" Jurisdiction Memo.
- Embedding-based entity choice: "User" never reaches Party/Person (a tenant-specific link); the wizard's batched pick covers email/first name instead.

## Watch out
Thresholds came from a 75-phrase eval on one tenant; retune with the bench's Enterprise matching section (upload an eval JSON) rather than by guess. Enterprise data must never be committed (public repo).

In the code: src/lib/ai/taxonomy/{enterprise,decide,suggestions}.ts, src/lib/ai/pipeline/enrich.ts, MATCH_DEFAULTS / ENTITY_BOOST; spec docs/superpowers/specs/2026-12-05-enterprise-field-matching-design.md.
