# On-device AI — Phase 1 Implementation Plan (engine core, built-in provider, bench)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A text-driven AI editing engine for entities that runs on Gemini Nano in the browser (or the configured server provider), a `builtin`
default provider in Admin › AI, and an admin bench that scores strategies on a golden set and decides the ship gate.

**Architecture:** Pure, browser-safe modules under `src/lib/ai/` (vocabulary, edit operations, rules, taxonomy candidates, pipeline, bench
scoring) driven through an `AiEngine` interface with two implementations: Nano (Prompt API sessions, cloned per phrase) and server (a new
`/api/ai/complete` route over the existing provider clients). A taxonomy-pack route feeds grounding data and tells the browser which engine
to use. The bench page runs strategy × golden-set in the viewer's real Chrome.

**Tech Stack:** Next.js App Router, TypeScript, Zod, Vitest (+ jsdom for components), Chrome Prompt API (`LanguageModel`). No new npm deps.

**Spec:** `docs/superpowers/specs/2026-12-04-on-device-ai-voice-schema-design.md`

## Global Constraints

- Nano is feature-detected through `globalThis.LanguageModel` (Chrome 148+ web pages). No polyfill, no flags, no origin-trial token.
- Preferred types are exactly `SUPPORTED_TYPES`: `string, integer, decimal, boolean, enum, array, map, reference, date, timestamp`. Classifications are exactly `PII, SENSITIVE, INTERNAL, PUBLIC`.
- Ship gate: operation exact-match ≥ 0.85, type accuracy ≥ 0.90, preferred-type compliance = 1.0, p50 latency per phrase < 1500 ms.
- On the Nano path no prompt, phrase or schema content leaves the browser; `/api/ai/complete` is called only when the pack reports a server engine.
- An explicit provider choice (stored, then environment) beats the `builtin` default; stored `builtin` beats an environment provider.
- Modules under `src/lib/ai/` (except route helpers) never import `@/lib/db`, `@/services/*` or anything server-only.
- Beta: no compatibility shims, no migration of old settings (the `provider` column is a free `String?`, no Prisma migration).
- Few-shot examples in prompts must not appear in the golden set.
- Commit messages carry no `Co-Authored-By` trailer.
- Verification commands: `npx vitest run <path>`, `npx tsc --noEmit`, `npm run lint`.

## Review Focus

1. **Phrases arriving faster than the model answers** — they must run strictly in order, each seeing the previous phrase's ops; none dropped. (Task 8, `PhraseSession` queue test.)
2. **Nano context overflow** (`QuotaExceededError`) mid-session — rebuild the base session and retry once, then return a "needs a look" item, never a crash. (Task 3.)
3. **Spoken variants of field names** ("e-mail", "Email Address", "emails", "order id" vs `orderId`) — resolve to the existing field. (Task 5, `resolveFieldRef` tests.)
4. **Model output that parses but is wrong** — unknown field, slug collision (`order_id` vs `orderId`), reserved name, type outside the list — becomes "needs a look", never applied. (Task 5/8.)
5. **Browser without the API** (Firefox, Safari, Chrome < 148) or hardware-ineligible — the probe returns a typed reason and the UI shows "Needs Chrome's on-device AI"; nothing throws. (Task 3, Task 4.)

---

## File Structure

| File | Responsibility |
|---|---|
| `src/lib/ai/vocabulary.ts` | `SUPPORTED_TYPES`, `CLASSIFICATION_OPTIONS`, `normalizeType`, `extractJsonFromResponse` (moved from `ai.service.ts`) |
| `src/services/ai-config.service.ts` (modify) | `builtin` provider, `resolveAiEngine()`, view with non-null `effective` |
| `src/types/schemas/ai-config.ts` (modify) | `AI_PROVIDER_IDS` gains `builtin` |
| `src/lib/ai/engine/types.ts` | `AiEngine`, `AiTask`, `TaskSpec`, `JsonSchema` |
| `src/lib/ai/engine/nano.ts` | `probeNano`, `startNanoDownload`, `createNanoEngine` |
| `src/lib/ai/engine/server.ts` | `createServerEngine` (fetches `/api/ai/complete`) |
| `src/app/api/ai/domain-access.ts` | shared domain check for AI routes (extracted from generate-entity) |
| `src/app/api/ai/complete/route.ts` | server-provider completion for the pipeline |
| `src/app/api/ai/taxonomy-pack/route.ts` + `src/services/ai-taxonomy.service.ts` | pack assembly |
| `src/lib/ai/taxonomy/types.ts`, `candidates.ts` | `TaxonomyPack`, `selectCandidates` |
| `src/lib/ai/edit/entity-ops.ts` | op union (Zod), draft types, apply/validate/summarize/resolve/replay |
| `src/lib/ai/rules/entity-rules.ts` | rule grammar |
| `src/lib/ai/pipeline/{strategy,prompts,schemas,run-phrase,session}.ts` | strategies, prompt text, JSON schemas, per-phrase pipeline, serial session |
| `src/lib/ai/bench/{golden-create.json,golden-edit.json,types,pack,score,run}.ts` | golden set, bench pack, metrics, runner |
| `src/components/custom/admin/AiSettingsForm.tsx` (modify), `NanoStatusPanel.tsx` | admin UI |
| `src/app/(dashboard)/admin/ai/bench/page.tsx`, `src/components/custom/admin/AiBench.tsx` | bench + playground |
| `docs/ai-bench/` | committed bench results and gate decision |

---

### Task 1: Browser-safe AI vocabulary

**Files:**
- Create: `src/lib/ai/vocabulary.ts`
- Modify: `src/services/ai.service.ts` (remove `SUPPORTED_TYPES` L37-48, `CLASSIFICATION_OPTIONS` L50-55, `extractJsonFromResponse` L314-339, `normalizeType` L345-383; import them instead), every importer found by `graft grep "SUPPORTED_TYPES"`, `graft grep "normalizeType"`, `graft grep "CLASSIFICATION_OPTIONS"`
- Test: `tests/unit/lib/ai/vocabulary.test.ts` (move the `normalizeType` cases out of `tests/unit/services/ai.service.test.ts`)

**Interfaces:**
- Produces: `SUPPORTED_TYPES: readonly SupportedType[]`, `type SupportedType`, `CLASSIFICATION_OPTIONS`, `type Classification`, `normalizeType(type: string): string`, `extractJsonFromResponse(raw: string): string` — identical behaviour to today.

- [ ] **Step 1:** Move the existing `normalizeType` tests to `tests/unit/lib/ai/vocabulary.test.ts`, importing from `@/lib/ai/vocabulary`; add `it("has no server imports")` that reads the file text and asserts it contains neither `@/lib/db` nor `@/services/`.
- [ ] **Step 2:** Run `npx vitest run tests/unit/lib/ai/vocabulary.test.ts` — FAIL (module missing).
- [ ] **Step 3:** Create the module by moving the four symbols verbatim; update imports in `ai.service.ts` and importers.
- [ ] **Step 4:** Run `npx vitest run tests/unit/lib/ai tests/unit/services/ai.service.test.ts && npx tsc --noEmit` — PASS.
- [ ] **Step 5:** Commit `refactor(ai): move type vocabulary to a browser-safe module`.

---

### Task 2: `builtin` provider and engine resolution

**Files:**
- Modify: `src/types/schemas/ai-config.ts:4`, `src/services/ai-config.service.ts` (`providerFrom` L120, `resolveConfig` L194, `settingsView`, `updateAiSettings`, module doc comment L1-11)
- Test: `tests/unit/services/ai-config.service.test.ts`

**Interfaces:**
- Produces:
  - `AI_PROVIDER_IDS = ["builtin", "ollama", "vllm", "custom"]`; `type ServerAiProviderId = Exclude<AiProviderId, "builtin">`; `ResolvedAiConfig.provider: ServerAiProviderId`.
  - `type ResolvedAiEngine = { kind: "server"; config: ResolvedAiConfig } | { kind: "builtin"; source: "db" | "env" | "default" }`
  - `resolveAiEngine(): Promise<ResolvedAiEngine>` (never throws; read failures fall through like `resolveAiConfig`).
  - `resolveAiConfig()` unchanged contract: the server config or null (null when the engine is builtin).
  - `AiSettingsView.effective: { provider: AiProviderId; baseUrl: string | null; model: string | null; source: AiConfigSource | "default" }` — never null.
  - `isAiConfigured()` unchanged: true only when a server provider is in effect.

- [ ] **Step 1: Write failing tests**
  - `stored builtin wins over AI_PROVIDER=ollama env` → `resolveAiEngine()` is `{ kind: "builtin", source: "db" }`, `resolveAiConfig()` is null.
  - `nothing stored, no env` → `{ kind: "builtin", source: "default" }`; view `effective` = `{ provider: "builtin", baseUrl: null, model: null, source: "default" }`.
  - `nothing stored, AI_PROVIDER=ollama + AI_BASE_URL` → `{ kind: "server", config.provider: "ollama" }`.
  - `AI_PROVIDER=builtin env` → `{ kind: "builtin", source: "env" }`.
  - `updateAiSettings({ provider: "builtin", baseUrl: "http://x", model: "m" })` stores `baseUrl: null, model: null` and clears saved credentials.
  - `clearing the stored builtin with env provider set` → effective is the env provider.
- [ ] **Step 2:** `npx vitest run tests/unit/services/ai-config.service.test.ts` — new cases FAIL.
- [ ] **Step 3:** Implement. `resolveConfig` returns null for builtin; add a pure `resolveEngine(stored, env)` used by both `resolveAiEngine` and `settingsView` so they cannot disagree. A stored row whose provider is `builtin` counts as an override even without a base URL.
- [ ] **Step 4:** Same command plus `npx tsc --noEmit` — PASS (fix `AiSettingsForm`'s `PROVIDER_LABEL` type error minimally; UI lands in Task 4).
- [ ] **Step 5:** Commit `feat(ai): builtin provider is the default when none is configured`.

---

### Task 3: Engine interface and Nano engine

**Files:**
- Create: `src/lib/ai/engine/types.ts`, `src/lib/ai/engine/nano.ts`
- Test: `tests/unit/lib/ai/engine/nano.test.ts` (fake `globalThis.LanguageModel`)

**Interfaces:**
- Produces:
  ```ts
  export type JsonSchema = Record<string, unknown>;
  export interface TaskSpec { id: string; system: string; examples: { input: string; output: string }[] }
  export interface AiTask { run(input: string, schema: JsonSchema, opts?: { inlineSchema?: boolean; signal?: AbortSignal }): Promise<string>; dispose(): void }
  export interface AiEngine { id: "nano" | "server"; label: string; createTask(spec: TaskSpec): Promise<AiTask>; dispose(): void }
  export type NanoStatus =
    | { state: "available" } | { state: "downloadable" } | { state: "downloading"; progress: number | null }
    | { state: "unavailable"; reason: "unsupported-browser" | "device-ineligible" | "error"; detail?: string };
  export function probeNano(): Promise<NanoStatus>;
  export function startNanoDownload(onProgress: (fraction: number) => void): Promise<NanoStatus>; // must be called from a user gesture
  export function createNanoEngine(): Promise<AiEngine>; // throws if status is not "available"
  ```
- Prompt API calls used (wrap only here): `LanguageModel.availability(opts)`, `LanguageModel.create({ initialPrompts, expectedInputs: [{ type: "text", languages: ["en"] }], expectedOutputs: [{ type: "text", languages: ["en"] }], monitor })`, `session.clone()`, `session.prompt(input, { responseConstraint, omitResponseConstraintInput, signal })`, `session.destroy()`. `examples` map to alternating `user`/`assistant` entries after the `system` entry.

- [ ] **Step 1: Write failing tests**
  - no `LanguageModel` global → `probeNano()` resolves `{ state: "unavailable", reason: "unsupported-browser" }`.
  - availability `"unavailable"` → reason `"device-ineligible"`; availability throws → reason `"error"`.
  - `createTask` creates exactly one base session with `initialPrompts.length === 1 + 2 * examples.length`; two `run` calls call `clone()` twice and `destroy()` on both clones, base untouched.
  - `run(…, { inlineSchema: false })` passes `omitResponseConstraintInput: true`.
  - first `prompt` rejects with `DOMException("…", "QuotaExceededError")` → base session rebuilt once, retried, result returned; a second overflow rejects with `Error` whose `name === "ContextOverflow"`.
  - `startNanoDownload` forwards `downloadprogress` `loaded` values to `onProgress`.
- [ ] **Step 2:** `npx vitest run tests/unit/lib/ai/engine/nano.test.ts` — FAIL.
- [ ] **Step 3:** Implement. Read the global as `unknown` and narrow through a local interface (no ambient `.d.ts`), so API drift is fixed in this file.
- [ ] **Step 4:** Same command — PASS.
- [ ] **Step 5:** Commit `feat(ai): Gemini Nano engine over the Prompt API`.

---

### Task 4: Admin › AI shows builtin and this browser's Nano status

**Files:**
- Modify: `src/components/custom/admin/AiSettingsForm.tsx` (labels L16, provider `<select>` L115-120, effective block L103-108)
- Create: `src/components/custom/admin/NanoStatusPanel.tsx`
- Modify: `src/app/(dashboard)/admin/ai/page.tsx` (render the panel and a link to `/admin/ai/bench`)
- Test: `tests/unit/components/ai-settings-form.test.tsx`, `tests/unit/components/nano-status-panel.test.tsx`

**Interfaces:**
- Consumes: Task 2 view, Task 3 `probeNano`, `startNanoDownload`.
- Produces: `<NanoStatusPanel />` (no props); `data-testid`s `nano-status`, `nano-download`, `nano-progress`.

Copy (exact): option label **"Built-in (no setup)"**, listed first; its description **"Runs Gemini Nano on-device in each person's Chrome. Nothing is sent to a server."** Panel states: available → **"This browser: on-device AI ready"**; downloadable → button **"Download on-device model"**; downloading → **"Downloading on-device model… {n}%"**; unsupported-browser → **"Needs Chrome's on-device AI (Chrome 148 or later on desktop)"**; device-ineligible → **"This device can't run Chrome's on-device AI (needs 22 GB free disk and a GPU with more than 4 GB, or 16 GB RAM)"**.

- [ ] **Step 1: Write failing tests**
  - select has `builtin` first; choosing it hides base URL, model and credential inputs.
  - effective `{ provider: "builtin", source: "default" }` renders "Built-in (no setup)" with "default" source text, not "No AI provider is configured".
  - panel: mocked `probeNano` per state renders the exact copy above; clicking download calls `startNanoDownload` and shows progress.
- [ ] **Step 2:** `npx vitest run tests/unit/components/ai-settings-form.test.tsx tests/unit/components/nano-status-panel.test.tsx` — FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command — PASS.
- [ ] **Step 5:** Commit `feat(admin): built-in AI provider and on-device status`.

---

### Task 5: Entity edit operations (pure)

**Files:**
- Create: `src/lib/ai/edit/entity-ops.ts`
- Test: `tests/unit/lib/ai/edit/entity-ops.test.ts`

**Interfaces:**
- Consumes: `SUPPORTED_TYPES`, `CLASSIFICATION_OPTIONS` (Task 1), `reservedFieldNameMessage` (`src/lib/reserved-field-names.ts:24`), `generateSlug` (`src/lib/slug.ts:55`).
- Produces:
  ```ts
  export const EntityOpSchema: z.ZodType<EntityOp>; // discriminated on "op"
  export type EntityOp =
    | { op: "setEntityName"; name: string } | { op: "setEntityDescription"; text: string }
    | { op: "addField"; name: string; type: SupportedType; required?: boolean; description?: string; classification?: Classification }
    | { op: "renameField"; field: string; to: string } | { op: "setType"; field: string; type: SupportedType }
    | { op: "setRequired"; field: string; required: boolean } | { op: "setDescription"; field: string; text: string }
    | { op: "setClassification"; field: string; value: Classification } | { op: "removeField"; field: string };
  export interface DraftField { name: string; type: string; required: boolean; description?: string; classification?: string }
  export interface EntityDraft { name: string | null; description: string | null; fields: DraftField[] }
  export interface StagedChange { utteranceId: string; op: EntityOp }
  export interface NeedsLook { utteranceId: string; text: string; reason: string }
  export function resolveFieldRef(draft: EntityDraft, spoken: string): string | null;
  export function validateEntityOp(draft: EntityDraft, op: EntityOp, preferredTypes: readonly string[]): string | null; // problem text
  export function applyEntityOp(draft: EntityDraft, op: EntityOp): EntityDraft; // assumes valid
  export function replay(base: EntityDraft, changes: StagedChange[], preferredTypes: readonly string[]): { draft: EntityDraft; applied: StagedChange[]; needsLook: NeedsLook[] };
  export function summarizeEntity(draft: EntityDraft): string; // "Payment: paymentId string required; amount decimal"
  ```
- `resolveFieldRef` order: exact name → same `generateSlug` → singular/plural (`s`/`es`) → spaces/hyphens/underscores removed, case-insensitive → Levenshtein ≤ 2 when the spoken text has ≥ 5 chars and exactly one field is that close. Ambiguity returns null.
- Field `name`s produced by ops are camelCased from spoken text (`"order id"` → `orderId`) inside `applyEntityOp` *(plan's call; the spec leaves naming to the validator)*.

- [ ] **Step 1: Write failing tests**
  - `resolveFieldRef` with fields `email, orderId, status`: `"e-mail"`, `"Email"`, `"emails"` → `email`; `"order id"`, `"order_id"` → `orderId`; `"stat"` → null; with fields `amount, amounts`: `"amount"` → `amount` (exact wins).
  - `validateEntityOp`: `addField orderId` when `order_id` exists → problem mentions slug duplicate; `addField` with a reserved name → the `reservedFieldNameMessage` text; `setType` to `"varchar"` → problem; `removeField` of unknown → problem.
  - `replay` with three utterances where the second renames `email` and the third sets type on `email` → third becomes `NeedsLook` with reason containing `email`; dropping utterance 2 and replaying applies the third.
  - `applyEntityOp(addField "customer email")` stores `customerEmail`.
- [ ] **Step 2:** `npx vitest run tests/unit/lib/ai/edit/entity-ops.test.ts` — FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command — PASS.
- [ ] **Step 5:** Commit `feat(ai): entity edit operations with replay and field resolution`.

---

### Task 6: Rule grammar

**Files:**
- Create: `src/lib/ai/rules/entity-rules.ts`
- Test: `tests/unit/lib/ai/rules/entity-rules.test.ts`

**Interfaces:**
- Consumes: Task 5 `EntityDraft`, `EntityOp`, `resolveFieldRef`; Task 1 `normalizeType`.
- Produces: `type RuleResult = { kind: "ops"; ops: EntityOp[] } | { kind: "command"; command: "undo" | "apply" | "cancel" } | null`; `matchRules(phrase: string, draft: EntityDraft, preferredTypes: readonly string[]): RuleResult`.

- [ ] **Step 1: Write failing tests** (draft fields `email string`, `amount string`, `fax string`):
  - `"rename email to contact email"` → `[{ op: "renameField", field: "email", to: "contact email" }]`
  - `"make email required"` / `"email is optional"` → `setRequired` true / false
  - `"remove fax"`, `"drop the fax field"`, `"delete fax"` → `removeField fax`
  - `"amount is a decimal"`, `"amount should be decimal"`, `"make amount a number"` → `setType amount decimal` (via `normalizeType`; "number" → its normalized type)
  - `"undo"`, `"apply"`, `"cancel"` → commands
  - `"add a field for the customer's loyalty tier"` → null (left to the model); `"rename foo to bar"` with no `foo` → null.
- [ ] **Step 2:** `npx vitest run tests/unit/lib/ai/rules/entity-rules.test.ts` — FAIL.
- [ ] **Step 3:** Implement as an ordered list of anchored regexes, case-insensitive, filler words (`the`, `field`, `please`, `a`, `an`) stripped first.
- [ ] **Step 4:** Same command — PASS.
- [ ] **Step 5:** Commit `feat(ai): rule grammar for common spoken edits`.

---

### Task 7: Taxonomy pack route and candidate selection

**Files:**
- Create: `src/lib/ai/taxonomy/types.ts`, `src/lib/ai/taxonomy/candidates.ts`, `src/services/ai-taxonomy.service.ts`, `src/app/api/ai/domain-access.ts`, `src/app/api/ai/taxonomy-pack/route.ts`
- Modify: `src/app/api/ai/generate-entity/route.ts` (use `domain-access.ts`)
- Test: `tests/unit/lib/ai/taxonomy/candidates.test.ts`, `tests/unit/api/taxonomy-pack-route.test.ts` (pattern: `tests/unit/api/generate-entity-route.test.ts`)

**Interfaces:**
- Consumes: Task 2 `resolveAiEngine`, `listFieldDictionary(tenantId)` (`src/services/field-dictionary.service.ts:179`), `getAllStandards()` (`src/lib/schema-standards`), Task 1 vocabulary.
- Produces:
  ```ts
  export interface TaxonomyField { name: string; type: string; classification?: string | null; description?: string | null; aliases?: string[]; origin: "dictionary" | "standard" }
  export interface TaxonomyPack {
    preferredTypes: string[]; classifications: string[];
    standards: { entityName: string; source: string; fields: TaxonomyField[] }[];
    dictionary: TaxonomyField[]; existingEntityNames: string[];
    serverEngine: { provider: "ollama" | "vllm" | "custom"; model: string } | null;
  }
  export function selectCandidates(pack: TaxonomyPack, phrase: string, draft: EntityDraft, k: number): TaxonomyField[];
  export async function buildTaxonomyPack(tenantId: string, domainId: string): Promise<Result<TaxonomyPack>>;
  export async function authorizeAiDomain(api: ApiAuth, domainId: string): Promise<{ domain: { id: string; name: string; entities: { name: string }[] } } | { response: NextResponse }>;
  // GET /api/ai/taxonomy-pack?domainId=… → 200 { pack } | 400 | 403 | 404
  ```
- `selectCandidates`: token overlap of the phrase against name + aliases + description; dictionary fields rank above standards at equal score; fields of the standard whose `entityName` matches `draft.name` (same matching as `suggestFieldsFromStandard` incl. its synonyms) get a boost; fields already in the draft are excluded.
- Route options mirror generate-entity: `withApiAuth("ai.generate", …, { respond: APP_ERRORS, allowApiKey: false })`, no rate limit (cheap read).

- [ ] **Step 1: Write failing tests**
  - candidates: phrase `"add loyalty tier"` with dictionary `loyaltyTier enum` and standard `tier string` → dictionary first; `k` respected; existing draft field excluded; draft named `Customer` boosts `Person` standard fields.
  - route: other-tenant domain → 404; low role → 403; ok → `pack.preferredTypes` equals `SUPPORTED_TYPES`, `serverEngine` null when engine is builtin and `{ provider: "ollama", model }` when server.
  - generate-entity route tests still pass unchanged.
- [ ] **Step 2:** `npx vitest run tests/unit/lib/ai/taxonomy tests/unit/api/taxonomy-pack-route.test.ts tests/unit/api/generate-entity-route.test.ts` — new ones FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command — PASS.
- [ ] **Step 5:** Commit `feat(ai): taxonomy pack route and candidate selection`.

---

### Task 8: Pipeline, server engine and phrase session

**Files:**
- Create: `src/lib/ai/pipeline/strategy.ts`, `prompts.ts`, `schemas.ts`, `run-phrase.ts`, `session.ts`; `src/lib/ai/engine/server.ts`; `src/app/api/ai/complete/route.ts`
- Test: `tests/unit/lib/ai/pipeline/run-phrase.test.ts`, `tests/unit/lib/ai/pipeline/session.test.ts`, `tests/unit/api/ai-complete-route.test.ts`

**Interfaces:**
- Consumes: Tasks 3, 5, 6, 7.
- Produces:
  ```ts
  export interface Strategy { id: string; decomposed: boolean; rules: boolean; fewShot: 0 | 3 | 6; topK: 3 | 8 | 15; inlineSchema: boolean; typeStep: boolean }
  export const DEFAULT_STRATEGY: Strategy; // { id: "default", decomposed: true, rules: true, fewShot: 3, topK: 8, inlineSchema: true, typeStep: false } until Task 10 decides
  export const BENCH_STRATEGIES: Strategy[]; // default; single-prompt; rules off; fewShot 0 and 6; topK 3 and 15; inlineSchema false; typeStep true
  export type Intent = "addFields" | "rename" | "setType" | "setRequired" | "describe" | "classify" | "remove" | "nameEntity" | "other";
  export function intentSchema(): JsonSchema; export function opsSchema(pack: TaxonomyPack, intents?: Intent[]): JsonSchema;
  export const TASK_SPECS: { intent: TaskSpec; ops: TaskSpec; single: TaskSpec; type: TaskSpec; repair: TaskSpec }; // full 6 examples each; fewShot slices
  export interface PhraseResult { ops: EntityOp[]; command?: "undo" | "apply" | "cancel"; needsLook: { text: string; reason: string }[]; via: "rules" | "model" | "none"; repairs: number; modelMs: number; totalMs: number }
  export function runPhrase(args: { phrase: string; draft: EntityDraft; pack: TaxonomyPack; engine: AiEngine | null; strategy: Strategy; signal?: AbortSignal }): Promise<PhraseResult>;
  export class PhraseSession {
    constructor(args: { base: EntityDraft; pack: TaxonomyPack; engine: AiEngine | null; strategy: Strategy });
    submit(phrase: string): Promise<PhraseResult>; // serial: queued behind earlier phrases
    undo(utteranceId?: string): void;              // default: last utterance
    readonly state: { draft: EntityDraft; changes: StagedChange[]; needsLook: NeedsLook[]; pending: number };
    subscribe(fn: () => void): () => void; dispose(): void;
  }
  export function createServerEngine(domainId: string, label: string): AiEngine;
  // POST /api/ai/complete { domainId, system, examples, input, schema } → 200 { text } | 503 (no server provider) | 4xx | 502
  ```
- `runPhrase` flow: `matchRules` (if `strategy.rules`) → else, if `decomposed`: intent task → ops task with `opsSchema(pack, intents)` and the top-`topK` candidates plus `summarizeEntity(draft)` in the input → if `typeStep`, a type task per `addField`/`setType` with the type enum; else single task with `opsSchema(pack)`. Parse with `extractJsonFromResponse` then `EntityOpSchema` (server providers do not enforce the schema); resolve field refs with `resolveFieldRef`; validate each op; on any failure run the repair task once with the problems; still failing ops → `needsLook`. `engine === null` and no rule match → `via: "none"`, one `needsLook` with reason `"Needs Chrome's on-device AI"`.
- `opsSchema` constrains every `type` to `pack.preferredTypes` and every `classification` to `pack.classifications` via `enum`.
- Prompts must state: output only operations, never a whole schema; prefer candidate names and types verbatim; field names camelCase; one phrase may hold several operations; ignore filler and self-corrections ("actually make that…" replaces the previous value in the same phrase).
- Server engine: no sessions; the route builds one prompt (system, examples as `Input:`/`Output:` pairs, `Respond with JSON matching: <schema>`, input) and calls `createAiClient(await resolveAiConfig())!.complete`. Route uses `authorizeAiDomain` and the same `rateLimit`/`respondLimited` options as generate-entity.

- [ ] **Step 1: Write failing tests** (fake `AiEngine` returning scripted JSON):
  - rules hit → engine never called, `via: "rules"`.
  - model returns `addField` with type `"varchar"` then repair returns `"string"` → one op, `repairs: 1`.
  - model returns op on unknown field twice → zero ops, one `needsLook`.
  - `engine: null`, `"add loyalty tier"` → `via: "none"`, reason `"Needs Chrome's on-device AI"`.
  - `decomposed: false` calls only the `single` task.
  - session: submit three phrases without awaiting; the fake engine resolves them in reverse order; final `changes` are in submit order and phrase 3 saw phrase 2's field. `undo()` removes only the last utterance's changes.
  - complete route: builtin engine → 503; server engine → calls client with a prompt containing the schema and input, returns `{ text }`.
- [ ] **Step 2:** `npx vitest run tests/unit/lib/ai/pipeline tests/unit/api/ai-complete-route.test.ts` — FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command — PASS.
- [ ] **Step 5:** Commit `feat(ai): phrase pipeline, phrase session and server engine`.

---

### Task 9: Golden set and scoring

**Files:**
- Create: `src/lib/ai/bench/types.ts`, `golden-create.json`, `golden-edit.json`, `pack.ts`, `score.ts`, `run.ts`
- Test: `tests/unit/lib/ai/bench/score.test.ts`, `tests/unit/lib/ai/bench/golden.test.ts`, `tests/unit/lib/ai/bench/run.test.ts`

**Interfaces:**
- Consumes: Tasks 5, 7, 8.
- Produces:
  ```ts
  export interface CreateCase { id: string; kind: "create"; phrases: string[]; expect: { entityName: string; fields: { name: string; type: string; accept?: string[] }[] } }
  export interface EditCase { id: string; kind: "edit"; start: EntityDraft; steps: { phrase: string; ops: EntityOp[] }[] }
  export type GoldenCase = CreateCase | EditCase;
  export function benchPack(): TaxonomyPack; // bundled standards, SUPPORTED_TYPES, empty dictionary, serverEngine null
  export interface Metrics { opExactMatch: number; fieldF1: number; typeAccuracy: number; preferredTypeCompliance: number; taxonomyReuse: number; repairRate: number; needsLookRate: number; latencyP50Ms: number; latencyP95Ms: number; warmupMs: number; phrases: number }
  export interface CaseScore { caseId: string; kind: "create" | "edit"; opMatches: number; opSteps: number; fieldTp: number; fieldFp: number; fieldFn: number; typeHits: number; typeTotal: number; typesProduced: number; typesCompliant: number; reusedNames: number; producedNames: number; repairs: number; needsLook: number; latenciesMs: number[] }
  export function scoreCase(c: GoldenCase, produced: { draft: EntityDraft; perPhrase: PhraseResult[] }, pack: TaxonomyPack): CaseScore;
  export function summarize(scores: CaseScore[], warmupMs: number): Metrics;
  export const SHIP_GATE = { opExactMatch: 0.85, typeAccuracy: 0.9, preferredTypeCompliance: 1, latencyP50Ms: 1500 } as const;
  export function passesShipGate(m: Metrics): { pass: boolean; failures: string[] };
  export interface BenchReport { startedAt: string; userAgent: string; engine: string; results: { strategy: Strategy; metrics: Metrics; gate: ReturnType<typeof passesShipGate>; cases: CaseScore[] }[] }
  export function runBench(args: { strategies: Strategy[]; cases: GoldenCase[]; engine: AiEngine; onProgress?: (done: number, total: number) => void; signal?: AbortSignal }): Promise<BenchReport>;
  ```
- Scoring definitions: op exact-match per edit step, ops compared as order-insensitive multisets after camelCasing names; field F1 per create case, a produced field matches when its `generateSlug` equals the expected name's or an `accept` entry's; type accuracy over matched create fields and over `addField`/`setType` ops in edit steps; compliance over every produced type; latency is `totalMs` per phrase.
- Golden set content (≥ 20 create, ≥ 20 edit, total ≥ 40): create cases across person/customer, payment, order, product, organization, patient/encounter (FHIR), account/transaction (financial), and 4 with no matching standard; edit cases covering every op kind, pronouns ("make it required" right after adding a field), self-corrections, multi-op phrases, misheard-but-close names, and 3 that must yield no ops. None may reuse a prompt example.

- [ ] **Step 1: Write failing tests**
  - `golden.test.ts`: every case parses; ≥ 40 cases, ≥ 20 per kind; every expected type is in `SUPPORTED_TYPES`; no phrase equals any `TASK_SPECS` example input.
  - `score.test.ts`: perfect output → all 1.0; one wrong type of four → `typeAccuracy` 0.75; a produced `varchar` → compliance < 1 and gate failure `"preferredTypeCompliance"`; `latencyP50Ms` 1600 → gate failure `"latencyP50Ms"`.
  - `run.test.ts`: fake engine, two strategies, three cases → report with two results and progress called `strategies × phrases` times.
- [ ] **Step 2:** `npx vitest run tests/unit/lib/ai/bench` — FAIL.
- [ ] **Step 3:** Implement; write the golden JSON.
- [ ] **Step 4:** Same command — PASS.
- [ ] **Step 5:** Commit `feat(ai): golden set, bench scoring and ship gate`.

---

### Task 10: Bench page with playground

**Files:**
- Create: `src/app/(dashboard)/admin/ai/bench/page.tsx`, `src/components/custom/admin/AiBench.tsx`
- Test: `tests/unit/components/ai-bench.test.tsx`

**Interfaces:**
- Consumes: Tasks 3, 4 (`NanoStatusPanel`), 8 (`PhraseSession`, `BENCH_STRATEGIES`, `DEFAULT_STRATEGY`), 9.
- Produces: page at `/admin/ai/bench`, guarded like `/admin/ai`. Sections: `NanoStatusPanel`; **Playground** (text box, Enter submits to a `PhraseSession` on an empty draft with `benchPack()`; shows the draft table, the change list grouped by utterance with Undo, needs-a-look items, and `via`/`totalMs` per phrase plus the engine label — "On-device (Chrome)" or the server provider name — always visible); **Bench** (strategy checkboxes defaulting to all, Run/Stop, progress, results table with one row per strategy and columns for every `Metrics` field plus a pass/fail gate badge listing failures, **Download JSON** of the `BenchReport`).

- [ ] **Step 1: Write failing tests** (mock `probeNano` available, `createNanoEngine` → fake engine):
  - typing `"amount is a decimal"` after `"add amount"` shows `amount` with type `decimal`; Undo removes the type change only.
  - Run with two strategies shows two rows and a gate badge; Download produces a Blob whose JSON has `results.length === 2`.
  - probe `unsupported-browser` → Run disabled, playground still accepts rule phrases.
- [ ] **Step 2:** `npx vitest run tests/unit/components/ai-bench.test.tsx` — FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command, then `npx vitest run && npx tsc --noEmit && npm run lint` — PASS (pre-existing failures noted in `docs/testing/ci-status.md` are not regressions; list any others).
- [ ] **Step 5:** Commit `feat(admin): AI bench and playground`.

---

### Task 11: Run the bench and decide the ship gate

**Files:**
- Create: `docs/ai-bench/README.md`, `docs/ai-bench/2026-12-<dd>-entity.json`
- Modify: `src/lib/ai/pipeline/strategy.ts` (`DEFAULT_STRATEGY` = winner)

- [ ] **Step 1:** `npm run dev`; open `http://localhost:3000/admin/ai/bench` in desktop Chrome ≥ 148 with the model available (`chrome://on-device-internals`); run all strategies; download the report into `docs/ai-bench/`.
- [ ] **Step 2:** Pick the winner: among strategies that pass the gate, highest `opExactMatch`, ties broken by lower `latencyP50Ms`. If none pass, keep the best-scoring one and record **NO-GO**.
- [ ] **Step 3:** Write `docs/ai-bench/README.md`: date, Chrome version, device, table of strategies × gate metrics, winner, GO/NO-GO, and — on NO-GO — the spec's fallback (matcher moves before phase 2; voice ships as "Preview").
- [ ] **Step 4:** Set `DEFAULT_STRATEGY` to the winner; `npx vitest run tests/unit/lib/ai` — PASS.
- [ ] **Step 5:** Commit `docs(ai-bench): phase 1 bench results and ship gate decision`; report GO/NO-GO to the product owner before phase 2 starts.

---

## Later phases (outline; each gets its own plan)

- **Phase 2 — AI bar and voice on the event builder.** Event adapter (ops over `EventDocument`: info, payload properties, headers, channel/operation basics; section scope narrows the op set); `AiBar` component (mic, transcript, change list, undo); Web Speech `SpeechRecognition` with on-device processing only, phrase close on `final` or ~700 ms pause; edits flow through `use-event-draft.ts` `update()`. Bench gains event golden cases and the Nano audio-input variant.
- **Phase 3 — Staged entity editing.** Entity adapter over saved fields + staged changes (`replay` on reload); AI icon on entity header and field rows (scope); inline staged rendering in `FieldEditor`; batch Apply via `applyTypeSpecAction` if TypeSpec carries required/description/classification, else a new transactional action; pack accepts `entityId`.
- **Phase 4 — Live builder in the create wizard.** Replace `NaturalLanguageInput` with the AI bar over an empty draft; Apply creates entity + fields through the existing creation path; `suggestFields` op wired to `getFieldSuggestions` with Nano as its AI source.
- **Phase 5 — Server matcher fallback (Approach A).** Rules + small embedding model (Apache/MIT, weights served from our app) answering `runPhrase` when no Nano and no server provider; replaces the "Needs Chrome's on-device AI" state for typed input.
