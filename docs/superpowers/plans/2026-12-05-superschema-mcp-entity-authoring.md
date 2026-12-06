# Super Schema MCP Entity Authoring Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Super Schema drives on-device entity authoring through one in-page operations module: usage-aware enterprise matching, a one-lookup escape hatch for the model, field provenance with usage in the wizard, and whole-entity creation in two user-chosen modes.

**Architecture:** A browser-safe `src/lib/ai/mcp/` module wraps every authoring step (search, usage, decide, apply, model call) as a named, traced operation. The phrase pipeline (`runPhrase` → `enrichOps`) calls it in today's order. New proposers build a whole entity from enterprise entities (model trims) or from model concepts (Super Schema grounds). The wizard keeps a generation handle alive while the preview shows a mode switch.

**Tech Stack:** TypeScript, Next.js client components, zod, Vitest (+ jsdom, Testing Library), in-repo static embedder.

**Spec:** `docs/superpowers/specs/2026-12-05-superschema-mcp-entity-authoring-design.md`

## Global Constraints

- Nothing the person types or says leaves the browser on the on-device path; all search runs in the page.
- No new npm dependencies.
- No tenant enterprise data in the repo; tests use `tests/unit/lib/ai/taxonomy/enterprise-fixture.ts`.
- Beta: change APIs forward, no shims; update existing tests to new shapes.
- Usage never changes the score used for `strong` / `low`, the type-cue check, a stated type, or sibling-pair detection (spec call 4).
- At most one lookup per field decision.
- Provenance (`origin`) is UI-only: never sent to `createEntityWithFieldsAction` / `createTenantEntityAction`.
- Commits carry no Co-Authored-By trailer (user rule).

## Review Focus

1. A description naming no fields where the draft also gets no name (e.g. "something to track shipments"): enterprise search must use the raw description, and the name field stays empty. Pinned in Task 4.
2. A concept present in several kept enterprise entities must appear once, labelled with the highest-scoring entity. Pinned in Task 4.
3. Enterprise-mode proposals whose camelCased names collide with each other after slugging ("Given Name" in two entities): no duplicate fields. Pinned in Task 4.
4. Switching mode after the person edited the field list must ask before replacing it. Cancelling keeps the edits. Pinned in Task 6.
5. Leaving the preview (Back, Create, unmount) must dispose the kept engine. A switch that resolves after leaving must not overwrite state. Pinned in Task 6.

---

### Task 1: Usage on the enterprise index and the usage tie-break

**Files:**
- Modify: `src/lib/ai/taxonomy/enterprise.ts` (EnterpriseIndex, createEnterpriseIndex, new `conceptUsage`, `searchEntities`)
- Modify: `src/lib/ai/taxonomy/decide.ts` (`decideField` opts.usage)
- Modify: `src/lib/ai/bench/enterprise-eval.ts` (`scoreEnterpriseEval` opts.usage)
- Test: `tests/unit/lib/ai/taxonomy/enterprise.test.ts`, `tests/unit/lib/ai/taxonomy/decide.test.ts`

**Interfaces:**
- Produces:
  - `EnterpriseIndex.usage: number[]` (per concept: number of enterprise entities containing it), `EnterpriseIndex.conceptEntities: number[][]` (entity indexes per concept, in taxonomy order).
  - `conceptUsage(index, conceptName: string): { name: string; usageCount: number; entities: string[] } | null`. `entities` holds every entity name in taxonomy order. The UI shows the first few.
  - `searchEntities(index, query: string, opts?: { k?: number; lexical?: boolean }): { index: number; name: string; score: number; lexical: boolean }[]`. `score` is the cosine of the query against the entity vector. `lexical` is true when the entity shares a word with the query and `opts.lexical !== false`. Results are sorted lexical-first (by overlap, then shorter name), then by score. Default k = 3.
  - `ENTITY_MATCH_DEFAULTS = { min: 0.6, k: 3, cap: 20 }` (exported from `enterprise.ts`). A match passes when `lexical || score >= min`.
  - `decideField(index, spoken, entityTerm, opts: { statedType?; thresholds?; usage?: boolean })`, with `usage` defaulting to `true`.

- [ ] **Step 1: Write failing tests**
  - `enterprise.test.ts` › "counts in how many entities each concept is used": with the fixture, the usage of "Given Name" is 2 (Customer Profile, Postal Location) and of "Email Address" is 1. `conceptUsage(index, "Given Name")` equals `{ name: "Given Name", usageCount: 2, entities: ["Customer Profile", "Postal Location"] }`, and `conceptUsage(index, "Nope")` is null.
  - "searchEntities scores entities and marks word overlap": `searchEntities(index, "customer")[0]` has `name` "Customer Profile" and `lexical` true. `searchEntities(index, "customer", { lexical: false }).every(r => !r.lexical)`. Every `score` is a number in [-1, 1].
  - `decide.test.ts` › "usage breaks a strong near-tie toward the more-used concept only when it also clears the bar". Build a custom taxonomy: libraries with entities `A: [Given Name]`, `B: [Given Name]`, `C: [First Name]`. Set thresholds so both "Given Name" and "First Name" are ≥ strong within gap for the query "first name". With usage on, the result is strong "Given Name". With `usage: false`, it is strong with whichever ranked first. With strong set between the two scores, it is strong with the top one, whatever the usage.
  - "usage never lifts a weak match": when the top score is below `low`, the result is `none` regardless of usage.
  - "usage reorders unsure candidates within the gap only": the candidates within `gap` of the top are sorted by usage, descending. The rest keep their order.

- [ ] **Step 2: Run, verify they fail**
  Run: `npx vitest run tests/unit/lib/ai/taxonomy`. Expected: FAIL (`conceptUsage` / `searchEntities` not exported, usage behaviour missing).

- [ ] **Step 3: Implement**
  - `createEnterpriseIndex` computes `usage` and `conceptEntities` from `taxonomy.entities`.
  - `matchEntities` is rewritten on top of `searchEntities` (same output order as today: lexical first, then embedding).
  - `decideField`: decide on the original ranking exactly as today. Then, if `usage` is on:
    - **strong:** among ranked candidates with `score >= strong`, `first.score - score <= gap` and that fit the type cue, take the one with the highest usage (ties keep rank order).
    - **unsure:** stable-sort the candidates within `gap` of the top by usage, descending.
    - **pair / none:** unchanged.
  - `scoreEnterpriseEval(cases, index, opts: { thresholds?; usage?: boolean })` passes `usage` through.

- [ ] **Step 4: Run, verify they pass**
  Run: `npx vitest run tests/unit/lib/ai/taxonomy tests/unit/lib/ai/bench`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(ai): enterprise usage counts break near-tie matches`

### Task 2: Field provenance and the Super Schema MCP module

**Files:**
- Modify: `src/lib/ai/edit/entity-ops.ts` (`FieldOrigin`, `origin` on addField op and DraftField; `applyEntityOps`)
- Create: `src/lib/ai/mcp/superschema-mcp.ts`
- Test: `tests/unit/lib/ai/edit/entity-ops.test.ts`, `tests/unit/lib/ai/mcp/superschema-mcp.test.ts`

**Interfaces:**
- Consumes: Task 1 `conceptUsage`, `searchEntities`, `decideField`.
- Produces:
  - `type FieldOrigin = { source: "enterprise" | "ai" | "stated"; enterprise?: { name: string; usageCount: number; entities: string[] }; fromEntity?: string }`.
  - `addField` op and `DraftField` gain `origin?: FieldOrigin`. `EntityOpSchema` does **not** accept `origin`: zod strips it, so model output can never set it. `applyEntityOp` copies `origin` onto the field. `renameField` and `setType` keep `origin`.
  - `applyEntityOps(draft, ops, preferredTypes): { draft: EntityDraft; applied: EntityOp[]; problems: string[] }`: validate, then apply in order, skipping invalid ops with their problem text.
  - `interface TraceEntry { op: string; input: string; output: string; ms: number }`.
  - `type ModelChoose = (kind: TaskKind, input: string, schema: JsonSchema) => Promise<string>`.
  - `createSuperSchemaMcp(ctx: { pack: TaxonomyPack; enterprise?: EnterpriseOptions; choose?: ModelChoose | null }): SuperSchemaMcp`.
  - `interface SuperSchemaMcp`:
    - `readonly trace: TraceEntry[]`, `readonly pack`, `readonly enterprise: EnterpriseOptions | undefined`, `readonly canChoose: boolean`.
    - `entityGet(draft): { draft: EntityDraft; summary: string }`
    - `typesAllowed(): { types: string[]; classifications: string[] }`
    - `dictionaryLookup(name: string): TaxonomyField | null`
    - `taxonomyCandidates(phrase, draft, k): TaxonomyField[]` (wraps `selectCandidates`)
    - `enterpriseSearchFields(query, entityTerm: string | null, k?): { concept: EnterpriseConcept; score: number; usageCount: number }[]` (empty without an index)
    - `enterpriseSearchEntities(query, opts?: { k?: number; lexical?: boolean }): ReturnType<typeof searchEntities>`
    - `enterpriseFieldUsage(conceptName): ReturnType<typeof conceptUsage>`
    - `enterpriseDecideField(spoken, entityTerm, opts: { statedType?: boolean }): FieldDecision` (uses `enterprise.thresholds` and `enterprise.usage`)
    - `entityApplyOps(draft, ops): ReturnType<typeof applyEntityOps>`
    - `modelChoose(kind, input, schema): Promise<string>` (throws `Error("No model")` when `choose` is null)
  - `MCP_OPERATIONS: Record<string, { description: string; input: z.ZodTypeAny }>`: one entry per operation above, keyed by its dotted name (`"enterprise.searchFields"`, etc.). This is the MCP-shaped catalogue for later exposure.
  - `EnterpriseOptions` (in `enrich.ts`) gains `usage?: boolean` (default true) and `lookup?: boolean` (default true).
  - Every operation appends one `TraceEntry`. `input` and `output` are short strings (at most 200 chars) and `ms` comes from `performance.now()`.

- [ ] **Step 1: Write failing tests**
  - `entity-ops.test.ts` › "keeps an addField origin on the draft, through rename and setType, and never parses one from model output": `EntityOpSchema.parse({ op: "addField", name: "a", type: "string", origin: { source: "ai" } })` has no `origin`. Applying addField with origin, then renameField, then setType, leaves the field's `origin` equal to the original.
  - "applyEntityOps applies valid ops in order and reports the invalid ones": adding `email` twice gives one field and one problem that mentions "already exists".
  - `superschema-mcp.test.ts` (uses the enterprise fixture plus `loadEmbedderFromDisk`, like `decide.test.ts`):
    - "searches enterprise fields with usage, and traces the call": `enterpriseSearchFields("given name", null)[0]` has concept "Given Name" and `usageCount` 2, and `trace.at(-1).op` is `"enterprise.searchFields"`.
    - "returns no fields and no entities without an enterprise index".
    - "modelChoose calls the injected model and traces it; without one it throws".
    - "MCP_OPERATIONS names every operation": its keys equal the 10 dotted names.

- [ ] **Step 2: Run, verify they fail.** `npx vitest run tests/unit/lib/ai/edit tests/unit/lib/ai/mcp`. Expected: FAIL.

- [ ] **Step 3: Implement** as specified in Interfaces. The `traced(name, input, fn)` helper times each call, summarises it and appends it to the trace.

- [ ] **Step 4: Run, verify they pass.** Same command. Expected: PASS.

- [ ] **Step 5: Commit** `feat(ai): Super Schema MCP operations and field provenance`

### Task 3: The pipeline runs through the MCP, with the lookup and a trace

**Files:**
- Modify: `src/lib/ai/pipeline/enrich.ts`, `run-phrase.ts`, `schemas.ts` (`matchSchema`), `prompts.ts` (match prompt and example), `session.ts` (unchanged API), `src/components/custom/admin/AiPlayground.tsx` (shows the trace)
- Test: `tests/unit/lib/ai/pipeline/enrich.test.ts`, `run-phrase.test.ts`

**Interfaces:**
- Consumes: Task 2 `createSuperSchemaMcp`, `SuperSchemaMcp`, `FieldOrigin`.
- Produces:
  - `enrichOps(ops, phrase, draft, mcp: SuperSchemaMcp): Promise<EntityOp[]>`. This replaces the `(enterprise, pick)` parameters. A model pick happens only when `mcp.enterprise?.llmPick && mcp.canChoose`.
  - A concept applied by `enrichOps` sets `origin: { source: "enterprise", enterprise: conceptUsage(...) }`. Other fields from an `addField` op keep the op's `origin`, if it has one.
  - `matchSchema(pack, candidates, allowLookup: boolean)`: when `allowLookup` is true, it adds an optional `lookup: { type: "string" }` property (not required).
  - Lookup flow, for an unsure decision:
    - The model answers `{match:null, lookup:"term"}`, `mcp.enterprise.lookup !== false`, and the term is non-empty.
    - Super Schema runs `enterpriseSearchFields(term, entityTerm, k)` and merges the result with the first candidates (dedupe by concept name, sort by score, top `k`).
    - It asks once more with `allowLookup` false.
    - A thrown error or an empty search leaves the op as the phrase produced it.
  - `PhraseResult.trace: TraceEntry[]`. `runPhrase` creates one MCP per phrase. Its `choose` is the existing `run` helper (it counts `modelMs`). `selectCandidates`, model calls and `check`'s validate/apply go through the MCP.
  - `TASK_SPECS.match.system` gains the sentence: `If none fits but a different search term would find it, answer {"match": null, "type": <type>, "lookup": "<term>"}.` Add a 7th match example (appended, so `fewShot` 3 and 6 keep today's first examples): entity Customer, field "mobile", candidates `Mobile App Version (string)` and `Device Kind Code (string)`, output `{"match":null,"type":"string","lookup":"phone number"}`.

- [ ] **Step 1: Update and add tests**
  - Existing `enrich.test.ts` cases call `enrichOps(ops, phrase, draft, mcp)`. A helper `mcpFor(opts, choose?)` builds `createSuperSchemaMcp({ pack: PACK, enterprise: opts, choose })`. Exact-object expectations gain `origin: { source: "enterprise", enterprise: { name: "Email Address", usageCount: 1, entities: ["Customer Profile"] } }`.
  - New: "one lookup: the model asks for a search term, Super Schema searches, and the model picks from the new candidates". The fake `choose` returns `{match:null,type:"string",lookup:"given name"}` on its first call and `{match:"Given Name",type:"string"}` on its second. The op becomes linked to "Given Name". The first call's schema has `lookup` in its properties and the second does not. `choose` is called exactly twice.
  - New: "the lookup is not offered when lookup is off": with `lookup: false`, the schema has no `lookup` property, and an answer that contains `lookup` anyway is treated as no match.
  - New: "a lookup that finds nothing leaves the field as the phrase produced it".
  - `run-phrase.test.ts` › "returns a trace of the Super Schema operations it ran": a rules phrase with an enterprise index gives a trace that contains `"enterprise.decideField"`. A model phrase gives a trace that contains `"model.choose"`.

- [ ] **Step 2: Run, verify the new tests fail.** `npx vitest run tests/unit/lib/ai/pipeline`. Expected: FAIL.

- [ ] **Step 3: Implement.** The AI playground log line appends the operation names from the trace (`· ops: a → b → c`) under each phrase.

- [ ] **Step 4: Run, verify they pass.** Run `npx vitest run tests/unit/lib/ai` and `npx tsc --noEmit -p .`. Expected: PASS and no type errors.

- [ ] **Step 5: Commit** `feat(ai): the phrase pipeline runs through Super Schema MCP, with one model lookup`

### Task 4: Whole-entity proposers (enterprise mode and AI mode)

**Files:**
- Create: `src/lib/ai/pipeline/propose-fields.ts`
- Modify: `src/lib/ai/pipeline/prompts.ts` (task kinds `trim`, `concepts`), `schemas.ts` (`trimSchema`, `conceptsSchema`)
- Test: `tests/unit/lib/ai/pipeline/propose-fields.test.ts`

**Interfaces:**
- Consumes: Task 2 MCP, Task 3 `enrichOps`, Task 1 `ENTITY_MATCH_DEFAULTS`.
- Produces:
  - `type ProposalMode = "enterprise" | "ai"`.
  - `nearestEnterpriseEntities(mcp, args: { entityName: string | null; description: string }): { name: string; index: number; score: number }[]`:
    - Query: `entityName ?? description`. Lexical matching is used only when `entityName` is set.
    - Keeps the results that pass (`lexical || score >= ENTITY_MATCH_DEFAULTS.min`), up to `k` 3.
  - `proposeFromEnterprise(mcp, args: { entityName: string | null; description: string; cap?: number }): Promise<{ draft: EntityDraft; entities: string[] }>`:
    - Candidates: the union of the kept entities' concepts, ranked by the number of kept entities containing each (descending), then usage (descending), then first appearance. Cut to `cap` (default `ENTITY_MATCH_DEFAULTS.cap`) **before** trimming.
    - Trim: if `mcp.canChoose`, `modelChoose("trim", trimInput, trimSchema(names))` returns `{fields: string[]}` (array of enum candidate names). On a throw or with no model, keep the candidates present in every kept entity.
    - Each kept concept becomes an addField with:
      - `name: toFieldName(concept.name)`, `type: concept.type ?? "string"`
      - `classification` and `dictionaryEntryName` when the concept has them
      - `origin: { source: "enterprise", enterprise: conceptUsage, fromEntity: <highest-scoring kept entity containing it> }`
    - These are applied with `mcp.entityApplyOps` over `{ name: entityName, description, fields: [] }`, so collisions are skipped.
    - No kept entity returns `{ draft: <empty>, entities: [] }`.
  - `proposeFromAi(mcp, args: { entityName: string | null; description: string; cap?: number }): Promise<EntityDraft>`:
    - Throws `Error("No model")` when `!mcp.canChoose`.
    - `modelChoose("concepts", conceptsInput, conceptsSchema(pack, cap ?? 12))` returns `{fields: {name: string, type: <pack type>}[]}`. Each item becomes an addField with `name: toFieldName(item.name)`, `type: item.type` and `origin: { source: "ai" }`.
    - Then `enrichOps(ops, "", draft, mcp)` grounds them, and the result is applied with `entityApplyOps`.
  - Task specs:
    - `trim`, system: `Given an entity description and enterprise field names, keep only the fields that belong in this entity. Answer with JSON {"fields":[...]}.` Write 3 examples.
    - `concepts`, system: `List the fields a data entity needs, from its description. Use short plain names and a type each. Answer with JSON {"fields":[{"name":...,"type":...}]}.` Write 3 examples.

- [ ] **Step 1: Write failing tests.** Use the fixture index and `fakeEngine`-style `choose` stubs.
  - "enterprise mode proposes the nearest entity's fields, trimmed by the model, labelled with the entity": with entityName "Customer" and a model that keeps `["Given Name","Email Address"]`, the draft fields are `givenName` and `emailAddress`. `emailAddress` has `dictionaryEntryName` "Email Address", classification PII, and `origin.fromEntity` "Customer Profile".
  - "without a model it keeps the fields every kept entity shares".
  - "a concept in several kept entities appears once, from the highest-scoring entity" (Review Focus 2 and 3): with a query matching both "Customer Profile" and "Postal Location", "Given Name" appears once, labelled with whichever entity ranks first.
  - "uses the raw description when there is no entity name" (Review Focus 1): with entityName null and description "customer profile details", the kept entities include "Customer Profile" and the draft name is null.
  - "no close entity gives an empty proposal": with `min` above every score and no lexical hit, `entities` is `[]`.
  - "AI mode grounds model concepts in the enterprise model": the model returns `[{name:"email",type:"boolean"},{name:"favorite color",type:"string"}]`, with thresholds that make "email" strong. `email` gets type string, `origin.source` "enterprise" and the link. `favoriteColor` keeps `origin.source` "ai".
  - "AI mode without a model throws".

- [ ] **Step 2: Run, verify they fail.** `npx vitest run tests/unit/lib/ai/pipeline/propose-fields.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** as specified.

- [ ] **Step 4: Run, verify they pass.** Run `npx vitest run tests/unit/lib/ai` and `npx tsc --noEmit -p .`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(ai): propose a whole entity from the enterprise model or from model concepts`

### Task 5: On-device generation handle and mode availability

**Files:**
- Modify: `src/components/custom/EntityCreationWizard/on-device-generate.ts`
- Test: `tests/unit/components/on-device-generate.test.ts`

**Interfaces:**
- Consumes: Task 4 proposers, `describeEntity`.
- Produces:
  - `interface ModeAvailability { enterprise: { ok: true } | { ok: false; reason: string }; ai: { ok: true } | { ok: false; reason: string } }`. The reason strings are exact: `"No enterprise model"`, `"Enterprise search unavailable"` (the embedder failed to load), `"No close enterprise entity"`, `"On-device model unavailable"`.
  - `interface FieldProposer { readonly modes: ModeAvailability; readonly defaultMode: ProposalMode; propose(mode: ProposalMode): Promise<EntityDraft>; dispose(): void }`.
  - `OnDeviceOutcome` gains `{ kind: "choose"; entityName: string | null; description: string; proposer: FieldProposer }`.
  - `generateEntityOnDevice(description, domainId, deps?)`, where `deps?: { createEngine?: () => Promise<AiEngine>; loadEmbedder?: () => Promise<Embedder>; fetchPack?: (domainId) => Promise<TaxonomyPack> }` exists for tests.
  - A failure in `createNanoEngine` makes the engine null (no throw).
  - If the draft has fields, the result is `{kind:"draft"}` as today, and the engine is disposed.
  - If it has no fields:
    - Compute the modes. Enterprise is ok when an index exists and `nearestEnterpriseEntities` returns at least one entity. AI is ok when an engine exists.
    - If both modes are unavailable, return `{kind:"error", message}`. The message names both reasons: `The on-device model did not produce any fields (<enterprise reason>; <ai reason>). Try naming the fields, e.g. "a customer with name, email and loyalty tier".`
    - Otherwise, return `choose`. The engine stays alive until `proposer.dispose()`.
  - `defaultMode` is enterprise when it is ok, otherwise ai.
  - `propose` builds a fresh MCP per call over the kept engine and index.

- [ ] **Step 1: Write failing tests** (deps injected, `fakeEngine` from the pipeline fixtures, the fixture taxonomy in the pack):
  - "names fields → draft, engine disposed".
  - "no fields named, enterprise model close → choose, enterprise default, engine kept until dispose".
  - "no enterprise model → choose with ai default and enterprise reason 'No enterprise model'".
  - "no engine and no close entity → error naming both reasons".
  - "embedder fails → enterprise reason 'Enterprise search unavailable'".

- [ ] **Step 2: Run, verify they fail.** `npx vitest run tests/unit/components/on-device-generate.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run, verify they pass.** Same command. Expected: PASS.

- [ ] **Step 5: Commit** `feat(ai): on-device generation offers enterprise and AI field proposals`

### Task 6: Wizard: mode switch, provenance and usage in the preview

**Files:**
- Modify: `src/components/custom/EntityCreationWizard/EntityCreationWizard.tsx`, `FieldPreview.tsx`
- Test: `tests/unit/components/entity-creation-wizard-natural-language.test.tsx`

**Interfaces:**
- Consumes: Task 5 `OnDeviceOutcome`, `FieldProposer`, `ModeAvailability`. Task 2 `FieldOrigin`.
- Produces:
  - `PreviewField.origin?: FieldOrigin`. It is never copied into `CreateFieldInput`, because `handleCreateEntity` lists its properties explicitly.
  - `FieldPreview` prop `modeSwitch?: { mode: ProposalMode; modes: ModeAvailability; busy: boolean; onChange(mode: ProposalMode): void }`.
  - Mode switch:
    - Two buttons in a `role="radiogroup"` labelled "Fields from", with `data-testid="wizard-mode-enterprise"` / `"wizard-mode-ai"` and the labels "Enterprise model" and "AI suggestions".
    - A disabled option shows its reason as text after it (`data-testid="wizard-mode-reason-<mode>"`).
  - Row provenance, under the field name:
    - A badge with `data-testid="wizard-field-source"`, reading `Enterprise match`, `AI suggestion` or `From your description` (`origin.source` enterprise / ai / stated).
    - For enterprise origins with `enterprise` set, a caption with `data-testid="wizard-field-usage"`: `Used in N enterprise entities: A, B, +M` (the first 2 names, then +M, with "entity" for N = 1). Then ` · from X` when `fromEntity` is set.
    - The badge shows only when some field has an `origin` (that is, AI-generated previews).
  - Changing a row's type clears `dictionaryEntryName` (as today) **and** `origin.enterprise`. A rename keeps `origin`.
  - Wizard:
    - On `choose`, the wizard keeps the proposer in a ref, calls `propose(defaultMode)`, and shows the preview with `modeSwitch`. It remembers the generated `fields` array.
    - On a switch: if `state.fields !== generatedFields`, it awaits `confirm({ title: "Replace the field list?", description: "Your edits to the fields will be lost.", confirmLabel: "Replace" })` (the existing `useConfirm`-style API in `@/components/ui/confirm-dialog`), and cancel keeps everything. Then it sets busy, proposes, and replaces the fields.
    - It disposes the proposer on Back, on select-method, after a create attempt, and on unmount. It ignores the result of a `propose` that resolves after dispose (generation counter).

- [ ] **Step 1: Write failing tests** (mock `generateEntityOnDevice` to return `choose` with a stub proposer whose `propose` resolves drafts with origins):
  - "a description naming no fields opens the preview from the enterprise model, with the switch, sources and usage": `wizard-mode-enterprise` is checked, and the usage text reads "Used in 2 enterprise entities: Customer Profile, Postal Location · from Customer Profile".
  - "switching to AI suggestions regenerates the fields": `propose` is called with "ai" and the rows update.
  - "switching after an edit asks first; cancelling keeps the edits" (Review Focus 4).
  - "a disabled mode shows its reason and cannot be chosen".
  - "Back disposes the proposer; a proposal finishing later does not change the preview" (Review Focus 5).
  - "origin is not sent on create": `createEntityWithFieldsAction`'s fields have no `origin` key.

- [ ] **Step 2: Run, verify they fail.** `npx vitest run tests/unit/components/entity-creation-wizard-natural-language.test.tsx`. Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run, verify they pass.** Run `npx vitest run tests/unit/components` and `npx tsc --noEmit -p .`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(wizard): choose enterprise or AI field proposals, with field sources and usage`

### Task 7: Bench: usage toggle and the whole-entity eval

**Files:**
- Create: `src/lib/ai/bench/proposal-eval.ts`
- Modify: `src/components/custom/admin/EnterpriseMatchBench.tsx` (usage checkbox; whole-entity eval upload and run)
- Test: `tests/unit/lib/ai/bench/proposal-eval.test.ts`

**Interfaces:**
- Consumes: Task 4 proposers, Task 2 MCP.
- Produces:
  - `interface ProposalEvalCase { describe: string; entity?: string; expect: string[] }`. `expect` holds enterprise field names. Variants Encrypt/Hashed are folded.
  - `parseProposalEval(json: unknown): ProposalEvalCase[]`. It throws a message a person can act on, as `parseEnterpriseEval` does.
  - `scoreProposals(cases, propose: (c: ProposalEvalCase) => Promise<EntityDraft>): Promise<{ precision: number; recall: number; linkRight: number; perCase: { describe: string; proposed: string[]; missing: string[]; extra: string[] }[] }>`.
    - A proposed field counts by `origin.enterprise.name`, else `dictionaryEntryName`, else its name.
    - `linkRight` is the share of proposed fields matching an expected name that carry a `dictionaryEntryName`.
  - Bench UI:
    - A "usage ranking" checkbox (default on) passed to `scoreEnterpriseEval`.
    - A second upload, "Whole-entity eval (JSON)", runs in enterprise mode, and also in AI mode when an engine is given (new optional prop `engine: AiEngine | null`). It shows precision, recall and link right per mode.

- [ ] **Step 1: Write failing tests:** parse errors; scoring with a stub `propose` (expected `[A,B]`, proposed `[A,C]` → precision 0.5, recall 0.5); fold of variants.

- [ ] **Step 2: Run, verify they fail.** `npx vitest run tests/unit/lib/ai/bench/proposal-eval.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.** Pass `engine` to `EnterpriseMatchBench` where it is rendered, if the parent has one.

- [ ] **Step 4: Run, verify they pass.** Run `npx vitest run tests/unit/lib/ai` and `npx tsc --noEmit -p .`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(ai): bench usage ranking and whole-entity proposals`

### Task 8: Docs, learning, full verification

**Files:**
- Modify: `docs/ai-setup.md` (a short "How on-device entity authoring works" section covering Super Schema MCP, usage ranking, the lookup, the two creation modes and their reasons)
- Modify: spec status to `approved`
- Learning: `graft note` covering the decision (platform drives, the model chooses from enums, at most one lookup; usage only breaks ties) and why tool-calling (approach A) was ruled out

- [ ] **Step 1:** Write the docs section and update the spec status.
- [ ] **Step 2:** Run `npx vitest run tests/unit/lib/ai tests/unit/components`, `npx tsc --noEmit -p .` and `npm run lint` (or the repo's lint script). Expected: all pass. Record any failures that predate this work (CI is known-broken, see `docs/testing/ci-status.md`) without masking them.
- [ ] **Step 3:** Commit `docs(ai): Super Schema MCP entity authoring` with the learning file.
