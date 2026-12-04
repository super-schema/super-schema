# On-device AI and voice editing for entities and events

Date: 2026-12-04 · Status: approved

## Intent

Super Schema's AI features (natural-language entity creation, field suggestions) only work when an administrator configures an external
provider (Ollama, vLLM or a custom endpoint) in Admin › AI. Most installs never do, so the AI path shows "not configured".

We want AI that works with **no setup, a low server footprint and no external provider**, using **Gemini Nano**, the model Chrome ships for
the built-in Prompt API (`LanguageModel`). On top of it we want a **live, voice-first way to build and change schemas**: as someone speaks,
the entity or event takes shape on screen, and they change it by speaking ("make email required", "amount is a decimal", "drop fax").

The model is small, so quality must come from the system around it, and be **measured**, not guessed.

## Goals

- Zero-config AI: a new install gets AI on desktop Chrome with nothing set in Admin › AI.
- Create a new entity by voice or typed description, with the schema appearing live.
- Edit an existing entity and an existing event by voice or text, from an AI icon on the page, a field, or a section.
- Output follows the enterprise taxonomy: names and types come from the standards library and the domain's dictionary where they apply,
  and types are always one of the preferred types.
- A repeatable quality bench that scores competing strategies on a golden set, so prompt and pipeline choices are made on numbers.
- Field suggestions, which exist as a service but are not wired to any screen today, become reachable through the same AI surface.

## Non-goals

- Server-side model hosting (Laya or any other model on our Node server). That is "Approach B", deferred; see Approaches.
- AI import (`enhanceImportWithAi`): a server job with no page open cannot use a browser model. It keeps using the configured server provider.
- Mobile, Firefox and Safari get the typed path through the fallback engines, not Nano or voice.
- Fine-tuning a model.
- Languages other than English in the first version.

## Anti-goals (failure even if it "works")

- Audio or schema content leaving the device on the zero-config path. If on-device speech recognition is unavailable, voice is off; it never
  falls back to cloud recognition silently.
- A misheard phrase changing a saved entity. Nothing the model produces is saved without an explicit Apply.
- The model rewriting the whole schema per phrase (jumpy, slow, loses manual edits).
- Types outside the preferred list, or names that ignore a matching taxonomy field.
- Silent quality loss: the person must always see which engine answered.

## Constraints

- **Nano availability.** Web pages get the Prompt API in Chrome 148+. Desktop only (Windows 10/11, macOS 13+, Linux, Chromebook Plus).
  Hardware: 22 GB free on the profile volume, and a GPU with more than 4 GB VRAM or 16 GB RAM with 4+ cores. Recent Chrome builds may ship
  the model already; when they don't, the first `create()` downloads it and must be started by a user gesture. Chrome removes the model if
  free disk drops under 10 GB.
- **Small context window.** Exact size is reported at runtime (`session.contextWindow`, `session.contextUsage`); overflow drops old turns
  (never the system prompt) or throws `QuotaExceededError`. JSON Schema passed as `responseConstraint` costs context too.
- **No log-probabilities** from Nano, so confidence has to come from validation and taxonomy match strength, not the model.
- **Prompt API surface is young.** Method names have changed across releases (e.g. `inputQuota` → `contextWindow`). The engine wraps the API
  in one module so drift is fixed in one place.
- **Beta: no compatibility work.** Provider settings and the wizard change forward; no shims.
- **Apache project.** Nothing we ship or fetch by default may carry Gemma/Llama-style custom terms. Nano is Chrome's, not shipped by us.
- **CI cannot run Nano.** Pure parts are unit-tested in Vitest; model quality is measured by the in-browser bench.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | Built-in matcher on the server: rules plus a tiny embedding model (~25–35 MB, MiniLM/bge-small) matching phrases to taxonomy fields | Very light and predictable; weak on ambiguity, no free text |
| B | A plus Laya (receptron/laya, ModernBERT decision model, ~1.7 GB, ~2 GB RAM) on the server for type/classification/taxonomy choices | Same quality for every user; 2 GB server RAM; young package |
| **C** | **Gemini Nano in the browser when available; A on the server otherwise** | **Near-zero server cost and real generation; quality depends on the viewer's browser** |

**Picked: C.** It meets "low server footprint, no external provider" best, and Nano can write names and descriptions, which A and B cannot.
B can be added later as an optional install (same on-demand pattern as the code-generator toolkit) if matcher-only users need better choices.

Dropped: a small generative model on the server (SmolLM, Qwen-0.5B via llama.cpp) — ruled out as too heavy by the product owner, and
less predictable than choosing from a list; an off-the-shelf schema model — none exists.

## Decisions (made with the product owner)

1. Approach C, B later.
2. Voice and text both: creating new entities **and** editing existing entities and events.
3. An **AI icon** (✨🎙) on the entity page, the event builder, and on a selected field or section; where it is clicked sets the scope.
4. **Staged edits for entities**: changes show live as pending in the field list; nothing is saved until Apply, which commits one batch.
5. Events: AI edits go into the existing client-side draft; the existing Save and Unsaved-changes guard apply.
6. Quality is engineered and measured systematically, with a bench that compares strategies.

## Design

### 1. Engines: one interface, three implementations

The pipeline's model steps call an `AiEngine` (`prompt(text, { responseConstraint }) → string`). Implementations, in resolution order:

1. **Server provider**, when an administrator explicitly set Ollama/vLLM/custom in Admin › AI or the environment (saved values already take
   precedence over everything; this keeps that promise). Calls go through a server route using the same prompts and schemas. *(Builder's
   note: this is my call — it keeps one pipeline instead of two.)*
2. **Nano**, when no server provider is set and `LanguageModel.availability()` is `available` (or `downloadable`/`downloading`, after the
   person starts the download).
3. **Built-in matcher** (Approach A) on the server, for everything else. It handles "describe an entity → fields" and simple edits; it
   cannot write descriptions. The rule grammar (below) still runs in the browser.

The AI bar always shows the engine that answered: "On-device (Chrome)", "Built-in matcher", or the provider name.

### 2. Edit operations, not regeneration

The model never returns a schema. Each phrase becomes a short list of typed operations against the current state; deterministic code
applies them. Operations are per target (adapter, below). Entity vocabulary (first version):

`setEntityName`, `setEntityDescription`, `addField{name,type,required?,description?,classification?}`, `renameField{from,to}`,
`setType{field,type}`, `setRequired{field,required}`, `setDescription{field,text}`, `setClassification{field,value}`, `removeField{field}`,
`suggestFields{count?}` (runs field suggestions and stages the results).

Event vocabulary covers what the event document holds: info title/description, payload properties (add/rename/type/required/remove),
headers, and channel/operation basics. The exact list is left to the builder, starting from `EventDocument`
(`src/lib/events/document/types.ts`) and the builder's section model.

Every operation carries the utterance id it came from, so **undo removes one phrase's changes** and the change list groups by phrase.

### 3. Target adapters

One engine, one adapter per editor:

```ts
interface AiEditTarget<State, Op> {
  kind: "entity" | "event";
  summarize(state: State): string;        // compact state for prompts (names + types, not full docs)
  opSchema(ctx: TaxonomyContext): JsonSchema; // responseConstraint; types as enum of preferred types
  validate(state: State, op: Op): Problem | null;
  apply(state: State, op: Op): State;     // pure
}
```

- **Entity (create and edit)**: state is the staged field list layered over the saved fields.
- **Event**: state is the draft `EventDocument` from `use-event-draft.ts`; `apply` goes through the draft's `update()`, and client-side
  parse problems surface as they do for manual edits.

### 4. The pipeline per phrase

```
phrase ─▶ rules ──match──▶ ops
            │ no match
            ▼
       intent (Nano, enum) ─▶ slots (Nano, per-intent schema, taxonomy candidates) ─▶ type pick (Nano, enum of preferred types)
            ▼
       validate ──fail──▶ one repair prompt with the error ──fail──▶ "needs a look" chip (not applied)
            ▼ pass
       stage ops (grouped by phrase)
```

Quality levers, each one a bench dimension:

- **Rules first.** A small grammar handles frequent commands instantly ("rename X to Y", "make X required/optional", "remove X",
  "X is a decimal", "undo", "apply", "cancel"). Field references resolve by fuzzy match on current field names.
- **Decompose.** Narrow prompts per step beat one big prompt for small models. The bench also runs a single-prompt variant to prove it.
- **Constrain.** Every Nano call uses `responseConstraint` with a small schema; types are an `enum` of the tenant's preferred types; field
  name slots prefer taxonomy candidates.
- **Ground.** Each prompt carries only the top-k taxonomy candidates for the phrase (name, type, classification) and a compact state summary.
- **Warm sessions.** One base session per target kind is created with `initialPrompts` (instructions + few-shot examples) when the AI bar
  opens; each phrase runs on `session.clone()` so the instructions are not re-processed. Clones are destroyed after use; context usage is
  watched and the base is rebuilt if needed.
- **Validate and repair.** Unknown field, type not in the list, duplicate name, name breaking the naming convention: one repair round, then
  a chip the person resolves by voice or click.
- **Normalize.** Reuse `normalizeType` and the existing parsers in `src/services/ai.service.ts`, moved to a module the browser can import.

### 5. Taxonomy context

At AI-bar open, the browser fetches one **taxonomy pack** for the target: preferred types (from `DATA_TYPE_HIERARCHY` and the domain
policy), the matching standards templates from `src/lib/schema-standards/` (~25 KB total today), the domain dictionary entries, existing
entity names in the domain, and the naming convention. Candidate selection per phrase is client-side lexical/fuzzy matching over the pack.
If the pack grows beyond what lexical matching handles well, the server matcher's embeddings can rank candidates instead (left to the builder
to decide when, based on bench results).

The route is guarded by the existing `ai.generate` permission (`src/lib/access/actions.ts`). Its response also says whether a server
provider is in effect (`serverEngine: { provider } | null`), so the browser picks the engine (section 1) without a second request *(my call)*.

### 6. Voice input

- **Web Speech API** (`SpeechRecognition`) with on-device processing (`processLocally`), interim results on. Chrome installs the language
  pack once. No model is shipped by us.
- If on-device recognition is unavailable, the mic is hidden with a one-line reason; typing still works. **No cloud fallback.** *(My call,
  from the anti-goal on data leaving the device. The builder must verify the current Chrome API for on-device recognition.)*
- Phrase segmentation: a recognition `final` result, or a pause (~700 ms, tuned on the bench), closes a phrase. Interim text is shown live
  but not acted on.
- Bench variant: Nano audio input (`expectedInputs: [{ type: "audio" }]`, GPU only) transcribing and interpreting in one step.

### 7. Surface

**AI icon** placements: entity page header (scope: entity), selected field row (scope: that field — "make it required"), event builder
header (scope: event), event builder section (scope: that section). Clicking opens the **AI bar**, docked at the bottom:

```
┌ ✨ AI · On-device (Chrome) ─────────────────────────────── [🎙 on] [×] ┐
│ "…and amount should be a decimal"                                     │
│ ① add paymentId · add amount        ② amount → decimal   [undo]       │
│ ⚠ "the thing for refunds" — which field?                 [resolve]    │
│ [type instead…]                              [Discard]   [Apply 4]    │
└───────────────────────────────────────────────────────────────────────┘
```

- Entities: staged changes appear inline in the field editor (added = highlighted, changed = before→after, removed = struck through).
  Apply commits them as **one batch** with one audit entry; Discard drops them. Voice "apply" and "cancel" do the same.
- Events: changes land in the draft immediately (it is already a draft); the bar's undo works per phrase; saving is the existing Save.
- Engine states the bar handles: model ready; needs download (button starts it, progress shown via `monitor`); downloading; unavailable
  (falls to matcher, says so); no permission (icon hidden).

### 8. Creating a new entity

The wizard's natural-language step (`NaturalLanguageInput` in `src/components/custom/EntityCreationWizard/`) becomes the live builder: the
same AI bar plus a staged field list for an entity that does not exist yet. Apply creates the entity and its fields through the existing
creation path. `/api/ai/generate-entity` remains for the server-provider engine.

### 9. Applying staged entity changes

Today each field change saves on its own (`addFieldAction`, `updateFieldAction`, `deleteFieldAction`, `reorderFieldsAction` in
`src/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/actions.ts`). Apply needs one batch. Two options for the builder:

- **Reuse `applyTypeSpecAction`**: render the staged result to TypeSpec and apply it; it already runs the real compiler, merges into field
  rows, and takes confirmed removals. Preferred if TypeSpec carries every attribute the operations touch (required, description,
  classification).
- A new batched field action in one transaction, if TypeSpec cannot carry them.

Either way the action re-checks permissions per edit. The audit shape `applyTypeSpecAction` already writes is acceptable; a single grouped
entry is not required *(my call)*.

**Saved state moves while changes are staged** *(my call)*: manual editing stays allowed. Staged operations are layered over the latest
saved fields; on Apply (and whenever the saved fields reload) every staged op is re-validated, and ops whose target was renamed or removed
become "needs a look" chips instead of failing the batch.

### 10. Admin › AI

- New provider id `builtin`, labelled "Built-in (no setup): on-device AI in Chrome, built-in matcher elsewhere". It is the default when
  nothing is stored and no environment provider is set, so `effective` is never null.
- Ollama, vLLM and custom stay; an explicit choice wins, as today.
- The page shows the viewer's own Nano status (available / needs download / unavailable and why) with a button to start the download.
- `isAiConfigured()` callers stop treating "no provider" as "no AI"; the wizard's "not configured" notice goes away for `builtin`.

### 11. Quality bench

- **Golden set**: JSON fixtures in the repo — for creation, a description → expected entity name, fields, types; for editing, a starting
  state + a phrase sequence → expected operations and final state. Seeded with ~40 cases across the standards domains (person, payment,
  order, product, healthcare) plus tricky edits (pronouns, corrections, "actually make that…"). The product owner adds real descriptions.
- **Metrics**: operation exact-match, field-name F1 vs expected, type accuracy, preferred-type compliance (must be 100%), taxonomy reuse
  rate, repair rate, "needs a look" rate, latency p50/p95 per phrase, first-session warm-up time.
- **Strategies** (each a config object the engine accepts): decomposed vs single prompt; rules on/off; few-shot 0/3/6; taxonomy top-k
  3/8/15; `responseConstraint` inline vs `omitResponseConstraintInput` with prose guidance; text vs audio input.
- **Runner**: an admin-only page (e.g. Admin › AI › Bench) that runs the matrix in the viewer's real Chrome and shows a comparison table,
  with JSON download. Results are committed under `docs/ai-bench/` when a strategy default changes, so choices have a paper trail.
- The default strategy shipped is whichever wins the bench, not a guess.

**Ship gate (decided).** Nano is the default engine only if the winning strategy reaches, on the golden set: operation exact-match ≥ 85%,
type accuracy ≥ 90%, preferred-type compliance = 100%, and p50 latency per phrase < 1.5 s. If it misses, the matcher fallback moves
earlier and voice ships labelled "Preview". Phase 1 ends with this go/no-go.

## Phasing (decided order; each phase ships on its own)

1. Engine core with text input: Nano wrapper, rules, pipeline, entity adapter, taxonomy pack route, bench page and golden set — **plus the
   `builtin` provider in Admin › AI** (section 10), so the default exists from the start. Without Nano, the AI icon shows "Needs Chrome's
   on-device AI" with the reason (browser, hardware, model state); with a server provider set, that engine is used. Ends with the ship gate.
2. AI bar and voice on the event builder (simplest: already a draft).
3. Staged entity editing with batch Apply; AI icon on entity page and fields.
4. Live builder in the create wizard; field suggestions through `suggestFields`.
5. Server matcher fallback (Approach A), replacing the "Needs Chrome's on-device AI" state for typed input.

## Left to the builder

- Exact event operation vocabulary and how section scope narrows it.
- Rule grammar coverage beyond the listed commands.
- Batch apply mechanism (section 9), after checking what TypeSpec carries.
- Matcher internals (embedding model, runtime, where weights live; must be Apache/MIT and served from our app, not fetched from Hugging Face
  at runtime).
- Module layout; suggested `src/lib/ai/on-device/` for engine, pipeline, rules and adapters, keeping pure parts free of browser globals.
- Pause threshold, top-k and few-shot defaults: set from the bench.
