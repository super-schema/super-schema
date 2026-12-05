/**
 * The tenant's enterprise model as matching concepts, and retrieval over them. A concept is one enterprise field name (its
 * `… Encrypt` / `… Hashed` storage variants folded in), with its type mapped into the AI vocabulary through the enterprise naming
 * conventions, its dictionary classification and the dictionary entry it links to. Pure and browser-safe.
 */
import type { Embedder } from "@/lib/ai/embed/embedder";
import { CLASSIFICATION_OPTIONS, isKnownTypeWord, normalizeType, type Classification, type SupportedType } from "@/lib/ai/vocabulary";

export interface EnterpriseConcept {
  name: string;
  /** Null when the enterprise type has no AI equivalent (a custom scalar or enum): a match then keeps the field's own type. */
  type: SupportedType | null;
  classification: Classification | null;
  dictionaryEntryName: string | null;
}

export interface EnterpriseTaxonomy {
  concepts: EnterpriseConcept[];
  /** Each enterprise entity with the indexes of its concepts. */
  entities: { name: string; concepts: number[] }[];
}

export interface EnterpriseIndex {
  taxonomy: EnterpriseTaxonomy;
  embedder: Embedder;
  conceptVectors: Float32Array[];
  entityVectors: Float32Array[];
}

export interface LibraryInput {
  name: string;
  entities: { name: string; fields: { name: string; type: string; dictionaryEntryName?: string }[] }[];
}
export interface DictionaryInput {
  name: string;
  type: string;
  classification: string | null;
}

/** Entity boost: the top entities for the entity being built raise their fields by this share of the query's score range. */
export const ENTITY_BOOST = 0.2;
export const BOOSTED_ENTITIES = 3;

const VARIANT = / (Encrypt|Hashed)$/;

/** An enterprise logical type read as the AI vocabulary, using the enterprise naming conventions; null for a type it has no word for. */
export function mapEnterpriseType(name: string, logicalType: string): SupportedType | null {
  const n = name.trim();
  const t = logicalType.trim();
  const numeric = t === "numeric" || t === "integer";
  if (numeric && /\bMS$/.test(n)) return "timestamp";
  if (t === "string" && /^(Is|Has) /.test(n)) return "boolean";
  if (t === "plainDate" || /\bDate Value$/.test(n)) return "date";
  if (t === "numeric" && /\b(Key|Number|Count|Digits)$/.test(n)) return "integer";
  switch (t) {
    case "numeric":
    case "decimal":
      return "decimal";
    case "integer":
      return "integer";
    case "boolean":
      return "boolean";
    case "utcDateTime":
      return "timestamp";
    case "string":
    case "bytes":
    case "plainTime":
      return "string";
    default:
      return isKnownTypeWord(t) ? (normalizeType(t) as SupportedType) : null;
  }
}

const asClassification = (value: string | null | undefined): Classification | null =>
  value && (CLASSIFICATION_OPTIONS as readonly string[]).includes(value) ? (value as Classification) : null;

const mostCommon = (counts: Map<string, number>): string | undefined => [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];

/** Concepts and entities from the tenant's standard libraries and dictionary; the dictionary entry wins for type and classification. */
export function buildEnterpriseTaxonomy(libraries: readonly LibraryInput[], dictionary: readonly DictionaryInput[]): EnterpriseTaxonomy {
  interface Draft { name: string; baseTypes: Map<string, number>; variantTypes: Map<string, number>; baseDictionary?: string; variantDictionary?: string }
  const drafts = new Map<string, Draft>();
  const order: string[] = [];
  const draftFor = (name: string): Draft => {
    let d = drafts.get(name);
    if (!d) {
      d = { name, baseTypes: new Map(), variantTypes: new Map() };
      drafts.set(name, d);
      order.push(name);
    }
    return d;
  };
  const entityConcepts: { name: string; concepts: string[] }[] = [];

  for (const library of [...libraries].sort((a, b) => a.name.localeCompare(b.name))) {
    for (const entity of library.entities) {
      const names: string[] = [];
      for (const field of entity.fields) {
        const variant = VARIANT.test(field.name);
        const name = field.name.replace(VARIANT, "");
        const d = draftFor(name);
        const counts = variant ? d.variantTypes : d.baseTypes;
        counts.set(field.type, (counts.get(field.type) ?? 0) + 1);
        const dict = field.dictionaryEntryName ?? field.name;
        if (variant) d.variantDictionary ??= dict;
        else d.baseDictionary ??= dict;
        if (!names.includes(name)) names.push(name);
      }
      entityConcepts.push({ name: entity.name, concepts: names });
    }
  }

  const byName = new Map(dictionary.map((e) => [e.name, e]));
  const used = new Set<string>();
  const concepts: EnterpriseConcept[] = order.map((name) => {
    const d = drafts.get(name)!;
    const named = d.baseDictionary ?? d.variantDictionary ?? null;
    const entry = (named && byName.get(named)) || byName.get(name);
    if (entry) used.add(entry.name);
    // Only an entry the tenant holds is a link: a name it does not hold would be dropped on create anyway.
    const dictionaryEntryName = entry?.name ?? null;
    const logical = entry?.type ?? mostCommon(d.baseTypes) ?? mostCommon(d.variantTypes) ?? "string";
    return { name, type: mapEnterpriseType(name, logical), classification: asClassification(entry?.classification), dictionaryEntryName };
  });
  for (const entry of dictionary) {
    // A storage variant ("X Encrypt") of a field already folded into "X" is that concept, not a new one.
    if (used.has(entry.name) || drafts.has(entry.name) || drafts.has(entry.name.replace(VARIANT, ""))) continue;
    concepts.push({ name: entry.name, type: mapEnterpriseType(entry.name, entry.type), classification: asClassification(entry.classification), dictionaryEntryName: entry.name });
  }

  const indexOf = new Map(concepts.map((c, i) => [c.name, i]));
  return { concepts, entities: entityConcepts.map((e) => ({ name: e.name, concepts: e.concepts.map((n) => indexOf.get(n)!) })) };
}

export function createEnterpriseIndex(taxonomy: EnterpriseTaxonomy, embedder: Embedder): EnterpriseIndex {
  return {
    taxonomy,
    embedder,
    conceptVectors: taxonomy.concepts.map((c) => embedder.embed(c.name)),
    entityVectors: taxonomy.entities.map((e) => embedder.embed(e.name)),
  };
}

const dot = (a: Float32Array, b: Float32Array): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
const words = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w));

/** The enterprise entities closest to the entity being built: shared words first, then embedding similarity. */
export function matchEntities(index: EnterpriseIndex, entityTerm: string, top = BOOSTED_ENTITIES): number[] {
  const term = new Set(words(entityTerm));
  const lexical = index.taxonomy.entities
    .map((e, i) => ({ i, overlap: words(e.name).filter((w) => term.has(w)).length, length: e.name.length }))
    .filter((e) => e.overlap > 0)
    .sort((a, b) => b.overlap - a.overlap || a.length - b.length)
    .map((e) => e.i);
  const picked = lexical.slice(0, top);
  if (picked.length < top) {
    const q = index.embedder.embed(entityTerm);
    const byEmbedding = index.entityVectors.map((v, i) => ({ i, s: dot(v, q) })).sort((a, b) => b.s - a.s);
    for (const { i } of byEmbedding) {
      if (picked.length >= top) break;
      if (!picked.includes(i)) picked.push(i);
    }
  }
  return picked;
}

/** The top `k` concepts for a spoken field name, the entity being built boosting its own fields. */
export function retrieveFields(index: EnterpriseIndex, spoken: string, entityTerm: string | null, k = 10): { concept: EnterpriseConcept; score: number }[] {
  const q = index.embedder.embed(spoken);
  const scores = index.conceptVectors.map((v) => dot(v, q));
  if (entityTerm && scores.length > 0) {
    let max = -Infinity;
    let min = Infinity;
    for (const s of scores) { if (s > max) max = s; if (s < min) min = s; }
    const boost = ENTITY_BOOST * (max - min);
    const boosted = new Set(matchEntities(index, entityTerm).flatMap((i) => index.taxonomy.entities[i].concepts));
    for (const i of boosted) scores[i] += boost;
  }
  return scores
    .map((score, i) => ({ score, i }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, Math.max(0, k))
    .map(({ score, i }) => ({ concept: index.taxonomy.concepts[i], score }));
}
