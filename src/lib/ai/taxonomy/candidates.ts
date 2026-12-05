import type { EntityDraft } from "@/lib/ai/edit/entity-ops";
import { findStandardForEntity } from "@/lib/schema-standards";
import type { TaxonomyField, TaxonomyPack } from "./types";

const STANDARD_BOOST = 1.5;
const DICTIONARY_TIEBREAK = 0.01;

/** Lowercased word tokens; camelCase and snake_case names split into their words, and a trailing "s"/"es" is dropped ("tiers" matches "tier"). */
function tokens(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((t) => (t.length > 3 ? t.replace(/(es|s)$/, "") : t));
}

function tokenSet(field: TaxonomyField): Set<string> {
  return new Set([...tokens(field.name), ...(field.aliases ?? []).flatMap(tokens), ...tokens(field.description ?? "")]);
}

/**
 * The top-k taxonomy fields for a spoken phrase. Fields with token overlap with the phrase (name, aliases, description) rank first; a dictionary
 * field ranks above a standard one at equal score, and the standard matching the draft's entity name (as `suggestFieldsFromStandard` matches it)
 * gets a boost. Slots still free after that are filled with the fields of that matched standard, in the standard's order, so a draft of a known
 * entity gets its standard's fields even when the phrase shares no word with them. Fields already in the draft are left out.
 */
export function selectCandidates(pack: TaxonomyPack, phrase: string, draft: EntityDraft, k: number): TaxonomyField[] {
  const words = new Set(tokens(phrase));
  const taken = new Set(draft.fields.map((f) => f.name.toLowerCase()));
  const matched = draft.name ? findStandardForEntity(draft.name) : undefined;
  const boosted = matched ? pack.standards.find((s) => s.entityName.toLowerCase() === matched.entityName.toLowerCase()) : undefined;

  const scored: { field: TaxonomyField; score: number; order: number }[] = [];
  const consider = (field: TaxonomyField, boost: number) => {
    if (taken.has(field.name.toLowerCase())) return;
    let overlap = 0;
    for (const t of tokenSet(field)) if (words.has(t)) overlap += 1;
    if (overlap === 0) return;
    scored.push({ field, score: overlap + boost + (field.origin === "dictionary" ? DICTIONARY_TIEBREAK : 0), order: scored.length });
  };
  for (const f of pack.dictionary) consider(f, 0);
  for (const s of pack.standards) for (const f of s.fields) consider(f, s === boosted ? STANDARD_BOOST : 0);

  const ranked = scored.sort((a, b) => b.score - a.score || a.order - b.order).map((s) => s.field);
  const chosen = new Set(ranked);
  const backfill = boosted ? boosted.fields.filter((f) => !taken.has(f.name.toLowerCase()) && !chosen.has(f)) : [];
  return [...ranked, ...backfill].slice(0, Math.max(0, k));
}
