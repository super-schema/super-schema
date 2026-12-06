# Super Schema MCP: platform-driven entity authoring with the on-device model

Date: 2026-12-05 · Status: approved

## Intent

When someone builds an entity in natural language, the small on-device model (Gemini Nano in the page) should not have to work out
how to add a field, which enterprise field to reuse, or which type to use. Super Schema knows those facts: the enterprise model, the
field dictionary, the preferred types, the entity being built. So Super Schema should **drive** the work, and the model should only
supply judgment where the request is genuinely ambiguous. Platform and model collaborate; neither guesses alone. The goal is the most
accurate entity with the least friction.

We call the platform side the **Super Schema MCP**: one in-page module that owns every operation (search, lookup, read, edit) and the
order they run in. It is MCP-shaped (named operations with typed inputs and outputs) but runs in-process; no protocol or transport.

## What exists today (builds on)

- `src/lib/ai/edit/entity-ops.ts`: typed edit operations (`addField`, `renameField`, `setType`, `setRequired`, `setDescription`,
  `setClassification`, `removeField`, `setEntityName`, `setEntityDescription`), closed type enum `SUPPORTED_TYPES`, pure validate/apply.
- `src/lib/ai/pipeline/`: `runPhrase` (rules grammar first, then Nano with JSON-schema constraint, repair), `enrichOps` +
  `src/lib/ai/taxonomy/decide.ts` (enterprise matching: strong ≥ 0.9, sibling pair within gap 0.08, unsure → model pick, none < 0.55),
  `PhraseSession` (staged changes per utterance, undo per phrase), `describeEntity` (a description as one phrase per sentence).
- `src/lib/ai/taxonomy/enterprise.ts`: the tenant's enterprise model as concepts plus entities (`entities[].concepts` indexes), embedded
  and searched in the browser (`retrieveFields`, `matchEntities`). Downloaded with the taxonomy pack (`/api/ai/taxonomy-pack`).
- Wizard on-device path: `EntityCreationWizard` → `on-device-generate.ts` → `describeEntity`. A description that names no fields
  ("create a customer entity") ends in an error today: *"The on-device model did not produce any fields"*.
- Bench: `src/lib/ai/bench/` (golden create/edit sets, enterprise eval, strategy comparison).

## Goals

1. **Super Schema MCP module**: every step of entity authoring is a named Super Schema operation; the pipeline is a fixed sequence of
   those operations, and the model is called only at decision points.
2. **One lookup for the model**: at a decision point the model may answer "search for X" once instead of picking; Super Schema runs the
   search and asks again with the new candidates.
3. **Usage ranking (a)**: among equally good enterprise matches, prefer the field more enterprise entities use.
4. **Usage display (c)**: each enterprise-matched field in the preview shows where it is used ("Used in 40 enterprise entities:
   Customer, Account, +38") and where the field came from.
5. **Whole entity from a description that names no fields**, in two modes the user chooses between:
   - **Enterprise model**: Super Schema proposes fields from the nearest enterprise entities; the model only drops ones that do not fit.
   - **AI suggestions**: the model proposes field concepts; Super Schema grounds each one in the enterprise model (name, type, links).
6. **Measured**: the bench scores both creation modes, usage ranking, and the lookup, so defaults are chosen on numbers.

## Non-goals

- Events. Entities first; events follow in a separate design.
- Real MCP protocol, transport, or external MCP clients. The operation shapes allow serving them later; not now.
- The server-provider wizard path (`/api/ai/generate-entity`, used when Admin › AI names a server engine). Unchanged.
- Wiring an AI bar on the entity page. The operations serve it when it is built; this design does not add it.
- Starting a new entity as a copy of one enterprise entity as a separate flow (option "b" in discussion). Enterprise mode covers the
  need inside the existing create path.
- Changing `SUPPORTED_TYPES`.

## Anti-goals (failure even if it works)

- Anything the person types or says leaving the browser on the on-device path. All search stays in the page.
- The model inventing a name or type where an enterprise field means the same thing.
- Popularity beating meaning: usage must never make a wrong-meaning field win, lift a weak match into a confident one, or override a
  type the person stated or implied.
- The model looping: at most one lookup per decision.
- The user not knowing where a field came from (enterprise match, AI suggestion, or their own words).
- Committing tenant enterprise data to the repo (public, Apache-2.0).

## Constraints

- Nano's context is small; candidate lists in prompts stay short (top-k, today 8–10).
- No new npm dependencies (corporate registry; embedder is our own).
- Beta: fix forward, no compatibility shims.
- CI cannot run Nano: pure parts tested in Vitest with a fake engine; model quality measured with the in-browser bench.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | The model drives: it decides which operation to call next and with what arguments (classic tool-calling loop) | Most flexible; accuracy rests on the small model choosing to search, writing good queries, writing correct arguments and stopping. Several model calls per phrase |
| B | Super Schema drives: fixed sequence of operations; the model only chooses among values the operations returned (enum-constrained) | Accurate, fast, measurable; requests no fixed path covers need new steps written by us |
| **C** | **B, plus the model may ask for one lookup at a decision point** | **B's accuracy, with a bounded escape hatch for vague phrases; one extra model call when used** |

**Picked: C** (product owner). A was rejected because it puts accuracy back on the small model: each extra decision it makes is another
place to skip the enterprise search, guess, or invent. In B/C the facts (which fields exist, their types, their links) never pass
through the model.

Whole-entity creation: two ways were proposed (model proposes then Super Schema grounds; Super Schema proposes then the model trims).
**Both are built and the user chooses** (product owner).

## Design

### 1. Super Schema MCP module

One browser-safe module (suggested `src/lib/ai/mcp/`). Each operation has a name, a zod input schema, a typed output, and a pure or
async implementation over the in-page state (draft, taxonomy pack, enterprise index, engine). Operations:

| Operation | Does |
|---|---|
| `entity.get` | Current draft (name, description, fields) and a compact summary for prompts |
| `types.allowed` | Preferred types and classifications from the pack |
| `dictionary.lookup(name)` | Dictionary entry for a name, if any |
| `enterprise.searchFields(query, entityTerm, k)` | Ranked concepts with score and usage (wraps `retrieveFields` + usage ranking) |
| `enterprise.searchEntities(term, k)` | Ranked enterprise entities with score (wraps `matchEntities`) |
| `enterprise.fieldUsage(concept)` | Usage count and entity names for a concept |
| `enterprise.decideField(spoken, entityTerm, opts)` | Strong / pair / unsure / none (wraps `decideField`) |
| `entity.applyOps(ops)` | Validate and stage `EntityOp`s (existing `validateEntityOp` / `applyEntityOp`) |
| `model.choose(task, input, schema)` | The only way the model is called: enum-constrained, may return a lookup (section 2) |

`runPhrase`, `enrichOps` and `describeEntity` are refactored to call these operations instead of the underlying functions directly; the
step order stays as today. Each call is appended to a **trace** for the phrase or generation (operation, input summary, output summary,
ms). The trace shows in the admin AI playground and feeds the bench; it is not shown in the wizard.

### 2. The lookup

At the unsure-match decision (today `enrichOps` → model pick) the answer schema becomes: one of the candidate names, `none`, or
`{ lookup: string }`. On a lookup, Super Schema runs `enterprise.searchFields(lookup, entityTerm, k)`, merges results with the first
candidates (dedupe, re-rank), and calls `model.choose` once more **without** the lookup option. Cap: one lookup per field decision.
A failed or empty lookup leaves the field as the phrase produced it (today's behaviour). The lookup is a strategy flag so the bench can
compare on/off.

### 3. Usage ranking (a)

- Usage of a concept = number of enterprise entities whose `concepts` include it. Derived in the browser from `EnterpriseTaxonomy.entities`
  when the index is built; no pack or API change.
- Usage only reorders candidates whose scores are within `gap` of the top candidate (a tie-breaker). It never changes the score used
  for the `strong` / `low` thresholds, the type-cue check, or a stated type. So it cannot lift a weak match or a wrong-type match.
- Effect: in a near-tie, the more-used concept goes first in the candidate list given to the model, and is the one taken when `decideField`
  would take the top candidate.
- Sibling pairs (Code/Name) are unaffected.

### 4. Usage display and field source (c)

- Each draft field carries UI-only provenance (not saved): `source: "enterprise" | "ai" | "stated"` and, for enterprise matches,
  `enterprise: { name, usageCount, entities: string[] }` (first few entity names).
- The wizard's field preview shows, per enterprise-matched field, "Used in N enterprise entities: A, B, +M" (a small line or tooltip), and
  a source label for every field: *Enterprise match*, *AI suggestion*, *From your description*.
- Fields from enterprise mode also show which enterprise entity proposed them ("from Customer").

### 5. Whole entity from a description that names no fields

**Detecting the case.** After `describeEntity`, the draft has an entity name (or the description implies one) but no fields. This
replaces today's error.

**Enterprise model mode** (Super Schema proposes, model trims):
1. `enterprise.searchEntities(entity name + description, k=3)`; keep entities above a match threshold (bench-tuned).
2. Candidate fields = union of those entities' concepts, ranked by how many of the kept entities contain them, then by usage; cap at a
   short list (suggested 15–20, bench-tuned; must fit Nano's context).
3. `model.choose` with the description and candidate names: return the subset that fits (array of enum values). If the model fails,
   keep the candidates present in all kept entities.
4. Each chosen concept becomes an `addField` via the existing concept application (enterprise name camelCased, type, classification,
   dictionary link), source `enterprise`, with "from <entity>".

**AI suggestions mode** (model proposes, Super Schema grounds):
1. `model.choose` with the description: return a short list of field concepts as plain phrases (array of strings, cap ~12).
2. Each phrase runs through the same per-field path as a named field (`enrichOps` → `decideField`, usage ranking, lookup), so names
   and types come from the enterprise model where it has a match; otherwise the model's phrase camelCased, with a type from the type
   step. Source `ai`, or `enterprise` when matched.

**The choice in the wizard.** When the case is detected, the preview shows a switch: *Fields from: Enterprise model | AI suggestions*.
- Default: Enterprise model when the tenant has an enterprise model and at least one entity cleared the threshold; otherwise AI
  suggestions, with the Enterprise option disabled and a one-line reason ("No close enterprise entity" / "No enterprise model").
- Switching regenerates the field list for that mode. If the person has edited the list, confirm before replacing it.
- When the description does name fields, the normal path runs and no switch shows.

### 6. Bench

- New golden cases: names-only descriptions ("create a customer", "track shipments") with labelled expected fields, run in both modes;
  scored on field precision/recall and enterprise-link correctness.
- Strategy flags: usage ranking on/off, lookup on/off, enterprise-mode thresholds and caps.
- Existing scores (create, edit, enterprise eval) must not drop with usage ranking and lookup on.

## Calls made after review (designer's calls, not product-owner decisions)

1. **Entity match score.** `matchEntities` today returns indexes and always fills `top`. `enterprise.searchEntities` returns a score per
   entity: cosine of the query against the entity vector; an entity that also matched by word overlap keeps its cosine but always passes
   the threshold. "No close enterprise entity" = nothing passes. Threshold from the bench.
2. **Wizard state and engine lifetime.** `OnDeviceOutcome` gains a variant for the no-fields case carrying entity name, description and
   which modes are available (with reasons). In that case the engine and enterprise index stay alive while the preview is open and are
   disposed when the wizard leaves the preview. The default mode is generated first; the other only when the person switches.
3. **No model, no embedder, no name.**
   - No engine: AI suggestions is disabled ("On-device model unavailable"); enterprise mode runs with its no-model fallback.
   - No embedder or no enterprise model: enterprise mode is disabled with its reason; AI suggestions runs without grounding.
   - Both disabled: today's error message, now naming both reasons.
   - No entity name from the description: search uses the raw description; the name stays empty for the person to fill in, as today.
4. **Usage and thresholds.** `strong` / `pair` / `unsure` / `none` are decided on the original ranking. Usage may then put a different
   candidate in front only if that candidate passes the same checks for the same outcome. For example, for `strong` it must itself score
   ≥ `strong` and fit the type cue. For `unsure`, usage only reorders the list given to the model. Sibling-pair detection uses the
   original top two.
5. **Enterprise-mode details.** "from <entity>" names the highest-scoring kept entity that contains the concept. The cap cuts the ranked
   union before the model trims, so the model cannot add a dropped field. The person adds it by hand or switches mode. Provenance
   (`source`, `enterprise`) rides as optional properties on the wizard's draft and preview field. A rename keeps it. A type edit unlinks the enterprise
   attribute, as the preview already does, so the usage line goes too while the source label stays. It is dropped on save.
6. **Bench data.** Names-only cases extend the existing upload-driven enterprise eval (`enterprise-eval.ts`), so tenant data and labels
   stay out of the repo. The tenant labels them. A small synthetic enterprise fixture in test code covers Vitest only.

## Left to the builder

- Module path and file split; operation naming details.
- Exact thresholds and caps (entity match threshold, candidate cap, AI concept cap), set from bench runs.
- How usage merges into `retrieveFields` output (inside it, or as a re-rank step in the MCP operation).
- Preview UI layout and copy for the usage line, source labels and the mode switch, following the existing wizard style.
- Trace display in the AI playground.

## Testing

- Vitest with a fake engine: each MCP operation; usage derivation and tie-break rule (including "cannot lift below threshold" and
  "cannot override type cue"); lookup flow (one lookup, then no lookup option, failure keeps field); both creation modes; mode default
  and disabled reasons.
- Bench in the browser for model quality.
