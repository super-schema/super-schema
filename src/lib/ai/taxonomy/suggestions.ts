/**
 * Enterprise grounding for the server-side entity wizard: the enterprise entity a description most likely means (its fields go into the
 * prompt), and the provider's suggested fields matched to the enterprise model afterwards. No model call here: an unsure field keeps
 * the provider's values. Pure and browser-safe.
 */
import { spokenName } from "@/lib/ai/pipeline/enrich";
import { toFieldName } from "@/lib/ai/edit/entity-ops";
import { extractJsonFromResponse, type Classification } from "@/lib/ai/vocabulary";
import { decideField, type MatchThresholds } from "./decide";
import { matchEntities, type EnterpriseConcept, type EnterpriseIndex } from "./enterprise";

export const PROMPT_FIELD_CAP = 40;

/** The enterprise entity closest to a description and its first fields (name and mapped type), or null without one. */
export function enterpriseContext(index: EnterpriseIndex, description: string, cap = PROMPT_FIELD_CAP): { entityName: string; fields: { name: string; type: string }[] } | null {
  const [best] = matchEntities(index, description, 1);
  if (best === undefined) return null;
  const entity = index.taxonomy.entities[best];
  return { entityName: entity.name, fields: entity.concepts.slice(0, cap).map((i) => ({ name: index.taxonomy.concepts[i].name, type: index.taxonomy.concepts[i].type ?? "custom" })) };
}

interface SuggestedField { name: string; type: string; classification?: Classification; dictionaryEntryName?: string }

function withConcept<F extends SuggestedField>(field: F, concept: EnterpriseConcept): F {
  const out: F = { ...field, type: concept.type ?? field.type };
  if (concept.classification && field.classification === undefined) out.classification = concept.classification;
  if (concept.dictionaryEntryName) out.dictionaryEntryName = concept.dictionaryEntryName;
  return out;
}

/** A suggested field no match was strong enough for: its position in the planned fields and its best enterprise candidates. */
export interface UnsureField { position: number; field: string; type: string; candidates: EnterpriseConcept[] }

/** Candidates per unsure field in the wizard's pick prompt. */
export const PICK_CANDIDATES = 5;

/**
 * The provider's fields with enterprise matches applied: strong fills type, classification and link; a pair becomes both fields. The fields
 * left unsure are listed for one batched pick by the provider (`buildPickPrompt` / `applyPicks`).
 */
export function planSuggestedFields<F extends SuggestedField>(fields: readonly F[], index: EnterpriseIndex, entityName: string | null, thresholds?: Partial<MatchThresholds>): { fields: F[]; unsure: UnsureField[] } {
  // The prompt shows enterprise names ("Payment Status Code"); a provider that copies one verbatim gets a field name ("paymentStatusCode").
  const named = fields.map((f) => (/\s/.test(f.name.trim()) ? { ...f, name: toFieldName(f.name) } : f));
  const taken = new Set(named.map((f) => f.name.toLowerCase()));
  const out: F[] = [];
  const unsure: UnsureField[] = [];
  for (const field of named) {
    const decision = decideField(index, spokenName(field.name), entityName, { thresholds });
    if (decision.kind === "strong") out.push(withConcept(field, decision.concept));
    else if (decision.kind === "pair") {
      // Each enterprise field once: a name another field already has is skipped; when both are taken the field stays, with the top match.
      taken.delete(field.name.toLowerCase());
      const added = decision.concepts.filter((concept) => !taken.has(toFieldName(concept.name).toLowerCase()));
      for (const concept of added) {
        const name = toFieldName(concept.name);
        taken.add(name.toLowerCase());
        out.push(withConcept({ ...field, name }, concept));
      }
      if (added.length === 0) {
        taken.add(field.name.toLowerCase());
        out.push(withConcept(field, decision.concepts[0]));
      }
    } else {
      if (decision.kind === "unsure") unsure.push({ position: out.length, field: field.name, type: field.type, candidates: decision.candidates.slice(0, PICK_CANDIDATES).map((c) => c.concept) });
      out.push(field);
    }
  }
  return { fields: out, unsure };
}

export function enrichSuggestedFields<F extends SuggestedField>(fields: readonly F[], index: EnterpriseIndex, entityName: string | null, thresholds?: Partial<MatchThresholds>): F[] {
  return planSuggestedFields(fields, index, entityName, thresholds).fields;
}

/** One prompt asking the provider to pick, for every unsure field, the enterprise candidate that means the same thing, or null. */
export function buildPickPrompt(entityName: string, unsure: readonly UnsureField[]): string {
  const lines = unsure.map((u) => `- ${u.field} (${u.type}): ${u.candidates.map((c) => `${c.name} (${c.type ?? "custom"})`).join("; ")}`);
  return [
    "You match the fields of a data entity to the tenant's enterprise data dictionary.",
    "For each field, choose the candidate that means the same thing, or null when none does. A candidate whose meaning or type differs from the field is not a match.",
    `Entity: ${entityName}`,
    "Fields:",
    ...lines,
    'Respond ONLY with JSON {"picks":[{"field":"<field>","match":<candidate name or null>}]}.',
  ].join("\n");
}

/** `fields` with the provider's picks applied; a pick naming no candidate of its field, and an answer that does not parse, change nothing. */
export function applyPicks<F extends SuggestedField>(fields: readonly F[], unsure: readonly UnsureField[], raw: string): F[] {
  let picks: unknown;
  try {
    picks = (JSON.parse(extractJsonFromResponse(raw)) as { picks?: unknown }).picks;
  } catch {
    return [...fields];
  }
  if (!Array.isArray(picks)) return [...fields];
  const out = [...fields];
  for (const u of unsure) {
    const pick = picks.find((p): p is { field: string; match: unknown } => typeof p === "object" && p !== null && (p as { field?: unknown }).field === u.field);
    const concept = typeof pick?.match === "string" ? u.candidates.find((c) => c.name === pick.match) : undefined;
    if (concept) out[u.position] = withConcept(out[u.position], concept);
  }
  return out;
}
