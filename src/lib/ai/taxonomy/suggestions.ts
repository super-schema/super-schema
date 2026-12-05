/**
 * Enterprise grounding for the server-side entity wizard: the enterprise entity a description most likely means (its fields go into the
 * prompt), and the provider's suggested fields matched to the enterprise model afterwards. No model call here: an unsure field keeps
 * the provider's values. Pure and browser-safe.
 */
import { spokenName } from "@/lib/ai/pipeline/enrich";
import { toFieldName } from "@/lib/ai/edit/entity-ops";
import type { Classification } from "@/lib/ai/vocabulary";
import { decideField, type MatchThresholds } from "./decide";
import { matchEntities, type EnterpriseConcept, type EnterpriseIndex } from "./enterprise";

export const PROMPT_FIELD_CAP = 40;

/** The enterprise entity closest to a description and its first fields (name and mapped type), or null without one. */
export function enterpriseContext(index: EnterpriseIndex, description: string, cap = PROMPT_FIELD_CAP): { entityName: string; fields: { name: string; type: string }[] } | null {
  const [best] = matchEntities(index, description, 1);
  if (best === undefined) return null;
  const entity = index.taxonomy.entities[best];
  return { entityName: entity.name, fields: entity.concepts.slice(0, cap).map((i) => ({ name: index.taxonomy.concepts[i].name, type: index.taxonomy.concepts[i].type })) };
}

interface SuggestedField { name: string; type: string; classification?: Classification; dictionaryEntryName?: string }

function withConcept<F extends SuggestedField>(field: F, concept: EnterpriseConcept): F {
  const out: F = { ...field, type: concept.type };
  if (concept.classification && field.classification === undefined) out.classification = concept.classification;
  if (concept.dictionaryEntryName) out.dictionaryEntryName = concept.dictionaryEntryName;
  return out;
}

/** The provider's fields with enterprise matches applied: strong fills type, classification and link; a pair becomes both fields. */
export function enrichSuggestedFields<F extends SuggestedField>(fields: readonly F[], index: EnterpriseIndex, entityName: string | null, thresholds?: Partial<MatchThresholds>): F[] {
  const taken = new Set(fields.map((f) => f.name.toLowerCase()));
  const out: F[] = [];
  for (const field of fields) {
    const decision = decideField(index, spokenName(field.name), entityName, { thresholds });
    if (decision.kind === "strong") out.push(withConcept(field, decision.concept));
    else if (decision.kind === "pair") {
      decision.concepts.forEach((concept, i) => {
        const name = toFieldName(concept.name);
        if (i > 0 && taken.has(name.toLowerCase())) return;
        taken.add(name.toLowerCase());
        out.push(withConcept({ ...field, name }, concept));
      });
    } else out.push(field);
  }
  return out;
}
