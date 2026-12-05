/**
 * What to do with one field a person names, given the enterprise index: take one strong match, add two equally strong matches
 * (e.g. a Code and a Name), ask the model to pick among the candidates, or leave the field alone. Pure and browser-safe.
 */
import type { SupportedType } from "@/lib/ai/vocabulary";
import { retrieveFields, type EnterpriseConcept, type EnterpriseIndex } from "./enterprise";

/** Scores are cosine plus the entity boost (they can exceed 1). Defaults from the 2026-12-05 spike; the bench varies them. */
export const MATCH_DEFAULTS = { strong: 0.9, gap: 0.08, low: 0.55, k: 10 };
export type MatchThresholds = typeof MATCH_DEFAULTS;

export type FieldDecision =
  | { kind: "strong"; concept: EnterpriseConcept }
  | { kind: "pair"; concepts: [EnterpriseConcept, EnterpriseConcept] }
  | { kind: "unsure"; candidates: { concept: EnterpriseConcept; score: number }[] }
  | { kind: "none" };

/**
 * The types a spoken name implies on its own ("is active" -> boolean, "created at" -> timestamp/date, "shipping cost" -> a number), or null
 * when it implies none. A match of another type is not taken without the model ("is business account" is not "Account Name").
 */
export function typeCue(spoken: string): SupportedType[] | null {
  const s = spoken.toLowerCase().trim();
  if (/^(is|has|was|can|should) /.test(s)) return ["boolean"];
  if (/(\bat|\btime|\bdate|\bdeadline|\bwhen)$/.test(s)) return ["timestamp", "date"];
  if (/\b(amount|cost|price|fee|balance|total)$/.test(s)) return ["decimal", "integer"];
  return null;
}

/** Two enterprise names that are siblings: the same number of words, differing in exactly one ("Device Type Code" / "Device Type Name"). */
export function areSiblings(a: string, b: string): boolean {
  const x = a.toLowerCase().split(/\s+/);
  const y = b.toLowerCase().split(/\s+/);
  return x.length === y.length && x.filter((w, i) => w !== y[i]).length === 1;
}

export function decideField(
  index: EnterpriseIndex,
  spoken: string,
  entityTerm: string | null,
  opts: { statedType?: boolean; thresholds?: Partial<MatchThresholds> } = {},
): FieldDecision {
  const t = { ...MATCH_DEFAULTS, ...opts.thresholds };
  if (index.embedder.embed(spoken).every((x) => x === 0)) return { kind: "none" };
  const ranked = retrieveFields(index, spoken, entityTerm, t.k);
  const [first, second] = ranked;
  if (!first || first.score < t.low) return { kind: "none" };
  if (first.score < t.strong) return { kind: "unsure", candidates: ranked };
  const cue = typeCue(spoken);
  const fits = (type: SupportedType | null) => !cue || type === null || cue.includes(type);
  if (!fits(first.concept.type)) return { kind: "unsure", candidates: ranked };
  if (!opts.statedType && second && second.score >= t.strong && first.score - second.score <= t.gap && areSiblings(first.concept.name, second.concept.name) && fits(second.concept.type)) {
    return { kind: "pair", concepts: [first.concept, second.concept] };
  }
  return { kind: "strong", concept: first.concept };
}
