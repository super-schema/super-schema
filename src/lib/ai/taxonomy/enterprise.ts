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
  /** Per concept: how many enterprise entities use it. */
  usage: number[];
  /** Per concept: the indexes of the entities that use it, in taxonomy order. */
  conceptEntities: number[][];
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

/**
 * Whole-entity proposals from the enterprise model: an entity is close when it shares a word with the entity name or its cosine is at least
 * `min`; at most `k` entities are kept and `cap` candidate fields offered. Defaults until the bench tunes them.
 */
export const ENTITY_MATCH_DEFAULTS = { min: 0.6, k: 3, cap: 20 };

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
  const conceptEntities: number[][] = taxonomy.concepts.map(() => []);
  taxonomy.entities.forEach((e, ei) => {
    for (const ci of new Set(e.concepts)) conceptEntities[ci]?.push(ei);
  });
  return {
    taxonomy,
    embedder,
    conceptVectors: taxonomy.concepts.map((c) => embedder.embed(c.name)),
    entityVectors: taxonomy.entities.map((e) => embedder.embed(e.name)),
    usage: conceptEntities.map((list) => list.length),
    conceptEntities,
  };
}

/** Where an enterprise field is used: the number of entities and their names (taxonomy order); null for a name that is not a concept. */
export function conceptUsage(index: EnterpriseIndex, conceptName: string): { name: string; usageCount: number; entities: string[] } | null {
  const i = index.taxonomy.concepts.findIndex((c) => c.name === conceptName);
  if (i < 0) return null;
  const entities = index.conceptEntities[i].map((ei) => index.taxonomy.entities[ei].name);
  return { name: conceptName, usageCount: entities.length, entities };
}

const dot = (a: Float32Array, b: Float32Array): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
const words = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w));

/**
 * The enterprise entities closest to a query, with a score each (cosine of the query against the entity name). Entities sharing a word with the
 * query come first (`lexical`, by overlap then shorter name), then the rest by score. `lexical: false` ranks by score only.
 */
export function searchEntities(index: EnterpriseIndex, query: string, opts: { k?: number; lexical?: boolean } = {}): { index: number; name: string; score: number; lexical: boolean }[] {
  const k = opts.k ?? BOOSTED_ENTITIES;
  const term = new Set(opts.lexical === false ? [] : words(query));
  const q = index.embedder.embed(query);
  return index.taxonomy.entities
    .map((e, i) => ({ index: i, name: e.name, score: dot(index.entityVectors[i], q), overlap: words(e.name).filter((w) => term.has(w)).length }))
    .sort((a, b) => {
      if ((a.overlap > 0) !== (b.overlap > 0)) return a.overlap > 0 ? -1 : 1;
      if (a.overlap > 0) return b.overlap - a.overlap || a.name.length - b.name.length;
      return b.score - a.score || a.index - b.index;
    })
    .slice(0, Math.max(0, k))
    .map(({ index: i, name, score, overlap }) => ({ index: i, name, score, lexical: overlap > 0 }));
}

/** The enterprise entities closest to the entity being built: shared words first, then embedding similarity. */
export function matchEntities(index: EnterpriseIndex, entityTerm: string, top = BOOSTED_ENTITIES): number[] {
  return searchEntities(index, entityTerm, { k: top }).map((r) => r.index);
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
