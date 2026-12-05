# Enterprise Field Matching Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fields a person names get their type, classification and dictionary link from the tenant's enterprise model when a field there means the same thing.

**Architecture:** Our own static-embedding encoder (potion-base-8M, int8) embeds the spoken field name and every enterprise concept; a pure `decideField` turns similarity into strong / pair / unsure / none; the phrase pipeline enriches `addField` ops after the ops step (LLM `match` task only for unsure), and the wizard route enriches the provider's fields (no LLM pick). Enterprise concepts reach the browser in the taxonomy pack and a tenant-wide route; the server caches an index per tenant.

**Tech Stack:** TypeScript, Next.js App Router, Prisma, Vitest. No new npm dependencies.

**Spec:** `docs/superpowers/specs/2026-12-05-enterprise-field-matching-design.md`

## Global Constraints

- No new npm dependencies; no tenant/enterprise data committed (public Apache-2.0 repo). Fixtures are synthetic.
- Modules under `src/lib/ai/` never import `@/lib/db`, `@/services/*` or `node:*` (browser-safe); the Node asset loader lives in `src/lib/ai/embed/load-node.ts` and is imported only from services/routes.
- Defaults: `T_STRONG = 0.90`, `GAP = 0.08`, `T_LOW = 0.55`, entity boost `0.2 × (max − min score)` over the top 3 enterprise entities, top k = 10, at most 2 fields per spoken field.
- Type precedence: stated by the person > matched concept's mapped type > model/LLM type.
- Type mapping into `SUPPORTED_TYPES`: `numeric`+`… MS` → `timestamp`; `string`+`Is …`/`Has …` → `boolean`; `… Date Value` or `plainDate` → `date`; `numeric`+`… Key`/`… Number`/`… Count`/`… Digits` → `integer`; other `numeric`, `decimal` → `decimal`; `integer` → `integer`; `string`, `bytes`, `plainTime` → `string`; `utcDateTime` → `timestamp`; `boolean` → `boolean`.
- Classification: dictionary classification when in `CLASSIFICATION_OPTIONS`, else none. Dictionary entry wins over library data.
- Field names: single match keeps the person's name; a pair uses the enterprise names via `toFieldName`.
- Beta: no compatibility shims. Commits carry no `Co-Authored-By` trailer.
- Verify with `npx vitest run <paths>`, `npx tsc --noEmit -p .`, `npx eslint <files>`.

## Review Focus

- Empty enterprise model (tenant without libraries/dictionary): pipeline and wizard behave exactly as today. → Task 5 and Task 6 tests.
- Embedder assets fail to load in the browser (404/offline): playground and pipeline still run without enrichment. → Task 7 test.
- Spoken name with only unknown tokens (e.g. "xyzzy", emoji): embedding is the zero vector, decision is `none`, no NaN. → Task 2 test.
- A stated type ("add amount as integer") is never overwritten by the match; classification and link still applied. → Task 5 test.
- Pair where the person stated a type: one field only. → Task 4 test.

## Decision recorded in the plan

The ops-step prompt keeps today's candidates (its rule says "prefer candidate names verbatim", which would rename fields to enterprise names). Enterprise matching runs as a post-step on the produced `addField` ops, which keeps the person's names (spec §4 intent).

---

### Task 1: Embedder assets and encoder

**Files:**
- Create: `scripts/build-embedder-assets.mjs`, `public/ai/potion-base-8M/{vocab.txt,vectors.i8,scales.f32,LICENSE,README.md}`
- Create: `src/lib/ai/embed/wordpiece.ts`, `src/lib/ai/embed/embedder.ts`, `src/lib/ai/embed/load-node.ts`
- Modify: `next.config.ts` (`outputFileTracingIncludes["/**"]` += `"./public/ai/potion-base-8M/**"`)
- Test: `tests/unit/lib/ai/embed/embedder.test.ts`, fixture `tests/unit/lib/ai/embed/reference-vectors.json` (generated from the Python library for ~8 strings)

**Interfaces:**
- Produces: `createWordPiece(vocab: string[]): (text: string) => number[]` (BERT lowercase + accent strip, split on whitespace/punctuation, greedy longest-match with `##`, unknown pieces dropped);
  `interface Embedder { dim: number; embed(text: string): Float32Array }` (mean of dequantised token rows, L2-normalised; zero vector when no tokens);
  `createEmbedder(assets: { vocab: string[]; vectors: Int8Array; scales: Float32Array; dim: number }): Embedder`;
  `loadEmbedderFromUrl(base = "/ai/potion-base-8M", fetchImpl = fetch): Promise<Embedder>`;
  `loadEmbedderFromDisk(dir = path.join(process.cwd(), "public/ai/potion-base-8M")): Promise<Embedder>` (memoised).

- [ ] Step 1: Write `scripts/build-embedder-assets.mjs <model-dir>`: reads `tokenizer.json` (vocab by id) and `model.safetensors` (8-byte LE header length, JSON header, float32 rows), writes vocab.txt (one token per line), vectors.i8 (row-wise `round(v / (max|row| / 127))`), scales.f32, LICENSE (MIT text from the model card), README.md (source `minishlab/potion-base-8M`, revision, command). Run it on the cached model.
- [ ] Step 2: Tests: `embed` of each fixture string has cosine ≥ 0.999 with the reference vector; `embed("")` and `embed("🙂")` are all zeros with no NaN; `embed("Device Type Code")` has unit norm; `createWordPiece` on `"Postal Area Code"` returns ids of `postal`, `area`, `code`.
- [ ] Step 3: Run → FAIL; implement; run → PASS.
- [ ] Step 4: Commit `feat(ai): static embedding encoder for field matching (potion-base-8M, int8)`.

### Task 2: Enterprise concepts, type mapping and retrieval

**Files:**
- Create: `src/lib/ai/taxonomy/enterprise.ts`
- Modify: `src/lib/ai/taxonomy/types.ts` (`TaxonomyPack.enterprise: EnterpriseTaxonomy | null`), `src/lib/ai/bench/pack.ts` (`enterprise: null`)
- Test: `tests/unit/lib/ai/taxonomy/enterprise.test.ts` with a synthetic fixture (entities like `Customer Profile`, fields `Given Name`, `Family Name`, `Email Address`, `Email Address Encrypt`, `Time Profile Created MS`, `Is Verified`, `Device Kind Code`, `Device Kind Name`, `Balance Amount`)

**Interfaces:**
- Produces: `interface EnterpriseConcept { name: string; type: SupportedType; classification: Classification | null; dictionaryEntryName: string | null }`;
  `interface EnterpriseTaxonomy { concepts: EnterpriseConcept[]; entities: { name: string; concepts: number[] }[] }`;
  `mapEnterpriseType(name: string, logicalType: string): SupportedType`;
  `buildEnterpriseTaxonomy(libraries: { name: string; entities: { name: string; fields: { name: string; type: string; dictionaryEntryName?: string }[] }[] }[], dictionary: { name: string; type: string; classification: string | null }[]): EnterpriseTaxonomy` (fold `X Encrypt`/`X Hashed` into `X`; concept type = most common library type, dictionary entry overrides type/classification; libraries in name order);
  `interface EnterpriseIndex { taxonomy: EnterpriseTaxonomy; embedder: Embedder; conceptVectors: Float32Array[]; entityVectors: Float32Array[] }`;
  `createEnterpriseIndex(taxonomy: EnterpriseTaxonomy, embedder: Embedder): EnterpriseIndex`;
  `retrieveFields(index: EnterpriseIndex, spoken: string, entityTerm: string | null, k = 10): { concept: EnterpriseConcept; score: number }[]`.

- [ ] Step 1: Tests: mapping table cases from Global Constraints (each rule once); Encrypt folded (one `Email Address` concept); dictionary classification `PII` applied, `NEVER_STORED` → null; `retrieveFields(index,"email","customer")[0].concept.name === "Email Address"`; entity boost raises `Given Name` above an equally similar field outside the entity; unknown-token spoken name returns scores without NaN.
- [ ] Step 2: Run → FAIL; implement (entity boost: lexical token match on entity names first, then embedding similarity, top 3); run → PASS.
- [ ] Step 3: Commit `feat(ai): enterprise concepts, type mapping and field retrieval`.

### Task 3: Server index and taxonomy pack

**Files:**
- Create: `src/services/enterprise-taxonomy.service.ts`, `src/app/api/ai/enterprise-taxonomy/route.ts`
- Modify: `src/services/ai-taxonomy.service.ts`
- Test: `tests/unit/services/enterprise-taxonomy.service.test.ts`, `tests/unit/api/enterprise-taxonomy-route.test.ts`

**Interfaces:**
- Consumes: Task 2 `buildEnterpriseTaxonomy`, `createEnterpriseIndex`; Task 1 `loadEmbedderFromDisk`.
- Produces: `loadEnterpriseTaxonomy(tenantId: string): Promise<Result<EnterpriseTaxonomy | null>>` (null when no concepts; reads all `StandardLibraryEntity` rows of the tenant with `LibraryFieldsSchema`, skipping rows that do not parse, plus `listFieldDictionary`);
  `getEnterpriseIndex(tenantId: string): Promise<EnterpriseIndex | null>` (memoised per tenant, key = max `updatedAt` of the tenant's libraries and dictionary entries + counts);
  `GET /api/ai/enterprise-taxonomy` → `{ enterprise: EnterpriseTaxonomy | null }`, `withApiAuth("tenant.access", …, { allowApiKey: false })`;
  `buildTaxonomyPack` sets `enterprise`.

- [ ] Step 1: Tests: tenant without libraries → null; two libraries + dictionary → concepts merged, dictionary wins; cache returns same object until a library's `updatedAt` changes; route returns 200 with the payload for a tenant member and answers the app's auth error otherwise.
- [ ] Step 2: Run → FAIL; implement; run → PASS.
- [ ] Step 3: Commit `feat(ai): tenant enterprise taxonomy in the pack and a cached server index`.

### Task 4: Field decision

**Files:**
- Create: `src/lib/ai/taxonomy/decide.ts`
- Test: `tests/unit/lib/ai/taxonomy/decide.test.ts` (fixture index from Task 2)

**Interfaces:**
- Produces: `MATCH_DEFAULTS = { strong: 0.9, gap: 0.08, low: 0.55, k: 10 }`;
  `type FieldDecision = { kind: "strong"; concept: EnterpriseConcept } | { kind: "pair"; concepts: [EnterpriseConcept, EnterpriseConcept] } | { kind: "unsure"; candidates: { concept: EnterpriseConcept; score: number }[] } | { kind: "none" }`;
  `decideField(index: EnterpriseIndex, spoken: string, entityTerm: string | null, opts?: { statedType?: boolean; thresholds?: Partial<typeof MATCH_DEFAULTS> }): FieldDecision`.

- [ ] Step 1: Tests (thresholds passed explicitly so the fixture is deterministic): top ≥ strong and second < strong → strong; top two ≥ strong within gap → pair (`Device Kind Code`, `Device Kind Name`); same with `statedType: true` → strong (top); top < low → none; between → unsure with ≤ k candidates.
- [ ] Step 2: Run → FAIL; implement; run → PASS.
- [ ] Step 3: Commit `feat(ai): decide strong, pair, unsure or no enterprise match per field`.

### Task 5: Pipeline enrichment

**Files:**
- Create: `src/lib/ai/pipeline/enrich.ts`
- Modify: `src/lib/ai/edit/entity-ops.ts` (`addField.dictionaryEntryName?: string` in type and zod; `DraftField.dictionaryEntryName?`; `applyEntityOp` copies it), `src/lib/ai/pipeline/prompts.ts` (`TaskKind` += `"match"`, `TASK_SPECS.match`), `src/lib/ai/pipeline/schemas.ts` (`matchSchema(pack)`), `src/lib/ai/pipeline/run-phrase.ts` (optional `enterprise` arg; call `enrichOps` on rules and model ops), `src/lib/ai/pipeline/session.ts` (pass-through)
- Test: `tests/unit/lib/ai/pipeline/enrich.test.ts`, existing `run-phrase` tests stay green

**Interfaces:**
- Consumes: Task 4 `decideField`, `MATCH_DEFAULTS`.
- Produces: `interface EnterpriseOptions { index: EnterpriseIndex; llmPick: boolean; thresholds?: Partial<typeof MATCH_DEFAULTS> }`;
  `enrichOps(ops: EntityOp[], phrase: string, draft: EntityDraft, enterprise: EnterpriseOptions, pick: ((input: string) => Promise<string>) | null): Promise<EntityOp[]>`;
  `statedType(phrase: string, op: Extract<EntityOp, { op: "addField" }>): boolean` (a word in the phrase is a known type word whose `normalizeType` equals `op.type`);
  `runPhrase` args += `enterprise?: EnterpriseOptions`; `PhraseSession` ctor args += `enterprise?: EnterpriseOptions`.
- `match` task system (exact): `Match one field a person names for a data entity to the enterprise data dictionary. Choose the candidate that means the same thing, or null when none does. A candidate whose meaning or type differs from the person's field is not a match. Answer with JSON {"match": <candidate name or null>, "type": <type>}.` Input: `Entity: <name>\nField: <spoken>\nCandidates: <name (type); …>`.

- [ ] Step 1: Tests: strong → op keeps the person's name, type/classification/dictionaryEntryName from concept; stated type kept, classification + link applied; pair → two ops `deviceKindCode`, `deviceKindName`; unsure with `llmPick` and a stub answering a candidate → concept applied; stub answering null → op unchanged except LLM type; unsure without `llmPick` → unchanged; no enterprise arg → `runPhrase` output identical to today (existing tests).
- [ ] Step 2: Run → FAIL; implement; run → PASS (plus `tests/unit/lib/ai`).
- [ ] Step 3: Commit `feat(ai): phrase pipeline fills type, classification and dictionary link from enterprise matches`.

### Task 6: Wizard enrichment

**Files:**
- Modify: `src/services/ai.service.ts` (`buildEntityPrompt` gets optional `enterprise?: { entityName: string; fields: { name: string; type: string }[] }` section; `generateEntityFromDescription` takes optional `index`), `src/app/api/ai/generate-entity/route.ts` (loads `getEnterpriseIndex(tenantId)`), `src/types/schemas/ai.ts` (`FieldSuggestionSchema.dictionaryEntryName` optional), `src/components/custom/EntityCreationWizard/EntityCreationWizard.tsx` (map `dictionaryEntryName` into `PreviewField`)
- Test: extend `tests/unit/services/ai-service*.test.ts` (or the file covering `buildEntityPrompt`) and the generate-entity route test

**Interfaces:**
- Consumes: Task 3 `getEnterpriseIndex`; Task 4 `decideField` (no LLM: unsure/none keep provider values).
- Prompt section (exact heading and line): `## Enterprise standard fields` then `Entity: <name>` and `Reuse these names and types when the person's field means the same: <name type; …>` (≤ 40 fields, best entity by `retrieveFields`-style entity score on the description).

- [ ] Step 1: Tests: with an index, the prompt contains the section and ≤ 40 fields; each suggested field with a strong match gets type/classification/`dictionaryEntryName`, pair adds both fields, others unchanged; without an index the prompt equals today's.
- [ ] Step 2: Run → FAIL; implement; run → PASS.
- [ ] Step 3: Commit `feat(ai): entity wizard grounds suggestions in the enterprise model`.

### Task 7: Bench and playground

**Files:**
- Create: `src/lib/ai/bench/enterprise-eval.ts`, `src/components/custom/admin/EnterpriseMatchBench.tsx`
- Modify: `src/components/custom/admin/AiBench.tsx` (load `/api/ai/enterprise-taxonomy` + `loadEmbedderFromUrl`; pass `enterprise` to the playground session; render `EnterpriseMatchBench`), `src/components/custom/admin/AiPlayground.tsx` (accept `enterprise?: EnterpriseOptions`, show matched dictionary name in the draft table)
- Test: `tests/unit/lib/ai/bench/enterprise-eval.test.ts`, extend `tests/unit/components/ai-bench.test.tsx`

**Interfaces:**
- Produces: `interface EnterpriseEvalCase { entity: string; said: string; expect: string[]; type?: string }`;
  `parseEnterpriseEval(json: unknown): EnterpriseEvalCase[]` (throws a readable error);
  `scoreEnterpriseEval(cases, index, opts: { thresholds?: Partial<typeof MATCH_DEFAULTS> }): { fieldRight: number; noneRight: number; typeRight: number; llmRate: number; perCase: { said: string; decision: FieldDecision["kind"]; top: string[]; ok: boolean }[] }` (retrieval + decision only; unsure counts as "needs LLM").
- UI: file input "Enterprise eval (JSON)", inputs for strong/gap/low (defaults from `MATCH_DEFAULTS`), Run, metrics row, per-case table. Nothing stored.

- [ ] Step 1: Tests: scoring on the synthetic fixture (strong right, none right, unsure counted in llmRate); parse error message for a non-array; bench still renders and the playground still works when the taxonomy fetch fails (Review Focus).
- [ ] Step 2: Run → FAIL; implement; run → PASS.
- [ ] Step 3: Full `npx vitest run tests/unit/lib/ai tests/unit/components tests/unit/api tests/unit/services`, `npx tsc --noEmit -p .`, eslint on changed files.
- [ ] Step 4: Commit `feat(admin): enterprise matching bench and playground enrichment`.
