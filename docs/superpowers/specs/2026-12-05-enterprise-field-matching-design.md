# Enterprise field matching for AI entity authoring

## Intent

When someone builds an entity by phrase or description ("create a user", "add email, first name and created at"), the field
**names come from what they say**, but the **type, classification and description should come from the tenant's enterprise
model** when a field there means the same thing. Today no AI path reads the enterprise model: the wizard prompt has only type
names and the domain's entity names, and the on-device pipeline's candidates come from a small bundled set (schema.org, FHIR,
financial). A tenant's enterprise model can be large (the reference tenant: 733 entities, 10,224 fields, ~3,700 distinct
concepts), far too large to put in a prompt, so it has to be searched.

## Goals

- Field names stay what the person said (camelCased). The enterprise match supplies type, classification, description and a
  reference to the matched enterprise field.
- Type precedence: a type the person states > the matched enterprise field's type (read through naming conventions, below) >
  an LLM guess.
- When two enterprise fields match about equally well (e.g. "device type" → `Device Type Code` and `Device Type Name`), add
  **both**, up to two fields per spoken field.
- Works on both paths: the on-device phrase pipeline (Nano, or the server provider through `/api/ai/complete`) and the
  server-side create-entity wizard (`/api/ai/generate-entity`).
- On the on-device path nothing the person types or says leaves the browser.
- Measured: the bench scores enterprise matching so thresholds and choices come from numbers.

## Non-goals

- Changing the AI type vocabulary (`SUPPORTED_TYPES`) to the app's full logical types. Enterprise types are mapped into the
  existing vocabulary (below). Aligning the vocabulary is a separate change.
- Voice input (phase 2 of the on-device plan).
- Renaming fields to enterprise names when there is a single match.

## Anti-goals

- Grabbing a near neighbour of a different meaning or type ("overdraft limit" → `Credit Limit`, "gift wrap" yes/no →
  `Gift Wrap Amount`). A wrong confident match is worse than no match.
- Committing enterprise data to this repository. The repo is public (Apache-2.0); a tenant's enterprise model lives only in
  that tenant's database.
- New npm dependencies. The corporate registry may refuse packages; the embedding code is our own.

## Evidence (spike, 2026-12-05, kept outside the repo)

75 hand-labelled phrases over 7 entity contexts (8 deliberately not in the model), against the reference tenant's model:

| Retrieval | right first | in top 5 | in top 10 |
|---|---|---|---|
| Token overlap (today) | 0.35 | 0.74 | – |
| BM25 | 0.70 | 0.83 | – |
| Static embeddings on name + description | ~0.30 | 0.64 | – |
| **Static embeddings on name, Encrypt/Hashed folded, light entity boost** | **0.78** | **0.93** | **0.96** |
| BM25 + embeddings (RRF) | ~0.72 | ~0.86 | ~0.90 |

| Pick + type | field right | says "none" correctly | type right |
|---|---|---|---|
| Retrieval only (threshold) | 0.78 | 0.75 | 0.91 |
| LLM picks from top 10 (server, Claude) | 0.88 strict (>0.9 counting Code/Name siblings) | 0.62 | 0.97 |
| LLM alone, no enterprise data | – | – | 0.93 |

Server LLM pick p50 ≈ 1.3 s. potion-base-8M ≈ potion-base-32M; int8 copy scores the same as float32. Nano not measured.

## Approaches

1. **Static embeddings + entity boost, LLM only when unsure (picked).** Fast (≈1 ms per lookup), runs in the browser, best
   retrieval in the spike; the LLM step fixes the picks retrieval gets wrong.
2. BM25 only. Simple, but misses synonyms ("zip" → postal area code, "last name" → surname) and scored lower.
3. LLM with the whole matched entity in the prompt, no retrieval. Works on the server with a big context, impossible on Nano,
   and the wizard result would still depend on guessing which entity.

Hybrid BM25 + embeddings was tried and did not beat embeddings alone; descriptions in the embedded text hurt.

## Design

### 1. Embedding core (`src/lib/ai/embed/`, browser-safe, no dependencies)

- Model: **potion-base-8M** (model2vec static embeddings, MIT): BERT WordPiece vocab (29,528 tokens, lowercase, BERT
  pre-tokenizer), one 256-d vector per token. A text's embedding is the mean of its token vectors, L2-normalised (verified
  identical to the library's output).
- Assets under `public/ai/potion-base-8M/` (the build is `output: "standalone"`, so the server's read of them needs an
  `outputFileTracingIncludes` entry, like the parser worker's): `vocab.txt`, `vectors.i8` (int8, 7.5 MB), `scales.f32` (per-row scale), `LICENSE`
  and a `README.md` naming the source and revision. Produced by a committed script from the published model; the assets are
  committed (the model is public and MIT; no tenant data).
- `loadEmbedder(fetchAsset)` → `{ embed(text): Float32Array }`; the browser fetches assets (cached by the browser), the server
  reads them from disk.

### 2. Enterprise index (`src/lib/ai/taxonomy/enterprise-index.ts`)

- Built from **all** of the tenant's standard libraries (`StandardLibrary` / `StandardLibraryEntity.fields`) and its field
  dictionary (`FieldDictionaryEntry`). Every library field names its dictionary entry (`dictionaryEntryName`; all 10,224 do in
  the reference tenant). Where a dictionary entry exists, **it wins** for type, classification and description; library-only
  names use the library data, libraries taken in name order.
- The bundled standards (schema.org, FHIR, financial) are used only when the tenant has no enterprise concepts (today's
  behaviour); they are not mixed into the enterprise index.
- **Concepts**: one per field name, with `X Encrypt` / `X Hashed` folded into `X`. Each concept keeps its enterprise name, its
  most common enterprise type, classification, the first description, and the entities it appears in.
- Embedded text = the enterprise name only.
- **Type mapping** into `SUPPORTED_TYPES`, applying the enterprise naming conventions:
  - `numeric` named `… MS` → `timestamp` (epoch milliseconds)
  - `string` named `Is …` / `Has …` → `boolean` (Y/N flag)
  - name ending `Date Value`, or `plainDate` → `date`
  - other `numeric` named `… Key` / `… Number` / `… Count` / `… Digits` → `integer`; remaining `numeric` / `decimal` → `decimal`
  - `integer` → `integer`; `string` → `string`; `bytes` → `string`; `utcDateTime` → `timestamp`; `plainTime` → `string`;
    `boolean` → `boolean`
  The exact enterprise logical type and limits (precision, scale, maxLength) are not carried through the AI vocabulary; they
  come with the dictionary link (below).
- **Classification**: the dictionary entry's classification when it is one of `CLASSIFICATION_OPTIONS`; other levels
  (`NEVER_STORED`, unset) leave the field unclassified (the app already treats unclassified as SENSITIVE).
- **Reference**: the matched concept's dictionary entry name travels on the draft field (`dictionaryEntryName`). On save the
  existing link step (`src/services/field-dictionary-links.ts`, used today by wizard template fields) resolves it inside the
  tenant and sets `Field.dictionaryEntryId`. `addField` ops and draft fields gain an optional `dictionaryEntryName`.
  (Converting rather than keeping raw `numeric`/`string` is the designer's call; see "Calls to check".)
- The taxonomy pack (`buildTaxonomyPack`, `GET /api/ai/taxonomy-pack`) carries the concepts (name, mapped type,
  classification, dictionary entry name; no descriptions) and the enterprise entities as `{name, conceptIndexes[]}`. Standard
  libraries are readable by any tenant member (`tenant.access`), and the pack is already limited to tenant members with
  `ai.generate` in that domain, so this exposes nothing new. Vectors are **not** shipped: each side embeds the ~3,700
  names itself with the same model (well under a second).
- Server: the index is computed on demand and cached in memory per tenant, keyed by the libraries' and dictionary's latest
  `updatedAt`. No new table.

### 3. Retrieval (`retrieveFields(index, embedder, spoken, entityTerm, k = 10)`)

- Cosine similarity of the spoken field name against every concept.
- **Entity boost**: the top 3 enterprise entities for the entity being built (lexical match on entity names first, then
  embedding similarity) add `0.2 × (score range)` to the concepts they contain. (0.5 was too strong in the spike.)
- Returns the top k concepts with scores.

### 4. Deciding each field

For each field the person adds (rules path or model ops path):

1. Retrieve the top 10 for the spoken name. If the top score is below `T_LOW`, there is no match: no LLM pick; the type is
   the person's, else the model's type from the ops step.
2. **Strong single match**: top score ≥ `T_STRONG` and the second is below it or more than `GAP` behind → keep the person's
   name; take type, classification, description and the enterprise reference from the match. No LLM call.
3. **Two strong matches**: top two both ≥ `T_STRONG` within `GAP` of each other → add both fields, named after the two
   enterprise fields (camelCased: `deviceTypeCode`, `deviceTypeName`). At most two.
4. **Otherwise**: one LLM step (`match` task: on Nano, or the server through `/api/ai/complete`) gets the spoken name, the
   entity and the top 10 as `name (type)`, and answers `{"match": <name or null>, "type": <type>}` with the rule *"a
   candidate whose meaning or type differs from the person's field is not a match"*. A match fills type etc.; null keeps the
   LLM's type.
- **"Person stated the type"**: the phrase carries a known type word (`isKnownTypeWord`) for that field, or the rules grammar
  parsed one. That type always wins, but matching still runs: a strong single match still supplies classification,
  description and the dictionary link (the meaning matched; the type is the person's choice). With a stated type, the
  two-match rule does not add a second field.
- **Defaults** (from the spike; scores are cosine plus the entity boost, so they can exceed 1): `T_STRONG = 0.90` (46 of 75
  phrases decided without an LLM, 0.89 precision), `GAP = 0.08` (acceptable Code/Name siblings sat a median 0.07 apart; a
  right match led a wrong second by a median 0.16), `T_LOW = 0.55` (stops half the out-of-schema phrases before the LLM, loses
  2 of 67 in-schema). Same defaults on Nano and server; the bench varies them and LLM-pick on/off.
- The ops prompt's candidate list comes from this retrieval instead of today's token overlap, so the model sees enterprise
  names too.

### 5. Wizard (server path)

- Before the provider call: retrieve the top 3 enterprise entities for the description, and include the best one's fields
  (name and mapped type, capped at 40) as *"Enterprise standard fields: reuse these names and types when the person's field
  means the same."*
- After the provider call: each suggested field goes through step 4 (strong match fills type/classification/description;
  unsure ones keep the provider's type: no second LLM call in the wizard).

### 6. Bench

- New metric set for enterprise matching: field right, "none" right, type right, LLM-call rate, latency.
- Enterprise golden phrases **cannot be committed** (tenant data). The bench page accepts an uploaded JSON eval set
  (`[{entity, said, expect: [enterprise names], type}]`) and runs it against the tenant's live taxonomy pack; nothing is
  stored. A small synthetic enterprise-like fixture is committed for unit tests.
- The bench varies `T_STRONG`, `GAP`, boost weight and LLM-pick on/off.

## Constraints

- Beta: no compatibility shims; existing golden sets keep working (bundled standards stay in the pack beside the enterprise
  concepts).
- Browser modules under `src/lib/ai/` never import server-only code.
- Dual database provider: no SQL beyond Prisma; no vector extension.

## Calls to check (made by the designer)

- Convention-based type conversion (`… MS` → timestamp, `Is …` → boolean) instead of raw enterprise types.
- Two strong matches are named after the enterprise fields; a single match keeps the person's name. (The person asked for up
  to two fields when both match well.)
- A match is saved as a dictionary link (`Field.dictionaryEntryId`) through the existing link-by-name step.
- A stated type still takes classification, description and the link from a strong match.
- The `T_LOW` floor: below it, no LLM pick (the LLM was worse than retrieval at saying "none" in the spike).
- Dictionary entry wins over library data; bundled standards only for tenants without enterprise concepts.
- Model assets committed to `public/` (7.5 MB) rather than downloaded at build time.
- Wizard runs no second LLM call per field.

## Left to the builder

- File layout inside `src/lib/ai/embed/` and `taxonomy/`, cache mechanics, UI copy for the matched-field hint.
