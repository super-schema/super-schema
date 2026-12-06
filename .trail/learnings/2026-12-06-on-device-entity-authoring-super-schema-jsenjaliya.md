---
title: "On-device entity authoring: Super Schema drives the steps, the model only chooses from what Super Schema found"
author: Jsenjaliya
date: 2026-12-06
branch: feat/superschema-mcp-authoring
cost: { minutes: 1, tokens: 2411 }
id: l-7f63b6a7
scope: repo
status: active
src: agent
touches:
  - src/lib/ai/mcp/superschema-mcp.ts
  - src/lib/ai/taxonomy/decide.ts
  - src/lib/ai/pipeline/enrich.ts
  - src/lib/ai/pipeline/propose-fields.ts
  - src/components/custom/EntityCreationWizard/on-device-generate.ts
  - docs/superpowers/specs/2026-12-05-superschema-mcp-entity-authoring-design.md
---

## Decided
- Super Schema runs every authoring step itself (enterprise search, usage, the match decision, applying edits) in a fixed order. The small on-device model is called only at decision points, and its answer must be one of the values the platform returned (enum-constrained). Picked by the product owner over a model-driven tool loop.
- The model may ask for **one** extra search ("lookup") instead of picking. Super Schema searches, merges and asks once more without the lookup option. Capped at one so it stays fast and cannot loop.
- Usage (how many enterprise entities use a field) only breaks near-ties. The match decision is made on scores first. Usage may swap in a candidate only if it passes the same checks (≥ strong, within gap, fits the type cue). It never lifts a weak match or overrides a stated type.
- A description that names no fields gives the person a choice: *Enterprise model* (Super Schema proposes the nearest enterprise entities' fields, the model trims) or *AI suggestions* (the model proposes, Super Schema grounds). Both were built on purpose. The person picks.

## Tried and ruled out
- The model drives the tool calls (classic MCP tool loop). Each extra decision is another place a small model skips the enterprise search, writes a bad query, invents a name or fails to stop. Accuracy would rest on the weakest part.
- Real MCP protocol in the page: everything is in-process, so JSON-RPC only adds cost. Operation names and zod inputs are kept MCP-shaped (`MCP_OPERATIONS`) so they can be served to external agents later.

## Watch out
- Few-shot examples are sliced to the strategy (3 by default, 6 max), and a test pins exactly six per task. An example appended as a 7th is never shown.
- Rules never add fields, so a rules-only phrase never reaches enterprise matching.

In the code: src/lib/ai/mcp/superschema-mcp.ts, src/lib/ai/taxonomy/decide.ts (preferUsed), src/lib/ai/pipeline/enrich.ts (pickCandidate), src/lib/ai/pipeline/propose-fields.ts, src/components/custom/EntityCreationWizard/on-device-generate.ts. Spec docs/superpowers/specs/2026-12-05-superschema-mcp-entity-authoring-design.md.
