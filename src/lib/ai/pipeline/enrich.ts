/**
 * Enterprise matching for the fields a phrase adds: after the rules or the model produced `addField` ops, each field the person named is
 * matched to the tenant's enterprise model (`decideField`). A strong match keeps the person's name and supplies type (unless the person
 * stated one), classification and the dictionary link; a pair adds both enterprise fields; an unsure field goes to the model's match task
 * when allowed; anything else is left as it was. Pure and browser-safe (the model call is injected).
 */
import { toFieldName, type EntityDraft, type EntityOp } from "@/lib/ai/edit/entity-ops";
import { decideField, type MatchThresholds } from "@/lib/ai/taxonomy/decide";
import type { EnterpriseConcept, EnterpriseIndex } from "@/lib/ai/taxonomy/enterprise";
import { extractJsonFromResponse, isKnownTypeWord, normalizeType, SUPPORTED_TYPES, type SupportedType } from "@/lib/ai/vocabulary";
import { matchInput } from "./prompts";

export interface EnterpriseOptions {
  index: EnterpriseIndex;
  /** Let the model pick among the candidates when no match is strong. */
  llmPick: boolean;
  thresholds?: Partial<MatchThresholds>;
  /** Break near-tie matches toward the field more enterprise entities use (default on). */
  usage?: boolean;
  /** Let the model ask for one more search when no candidate fits (default on). */
  lookup?: boolean;
}

type AddField = Extract<EntityOp, { op: "addField" }>;

/** A camelCase or snake_case field name as the words a person said: "firstName" -> "first name". */
export function spokenName(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase().trim();
}

const words = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** True when the phrase names the op's type itself ("add amount as integer"), not counting the words of the field's own name. */
export function statedType(phrase: string, op: AddField): boolean {
  const own = new Set(words(spokenName(op.name)));
  return words(phrase).some((w) => !own.has(w) && isKnownTypeWord(w) && normalizeType(w) === op.type);
}

function applyConcept(op: AddField, concept: EnterpriseConcept, keepType: boolean): AddField {
  const out: AddField = { ...op, type: keepType || concept.type === null ? op.type : concept.type };
  if (concept.classification && op.classification === undefined) out.classification = concept.classification;
  if (concept.dictionaryEntryName) out.dictionaryEntryName = concept.dictionaryEntryName;
  return out;
}

function parsePick(raw: string): { match: string | null; type: string | null } {
  try {
    const parsed = JSON.parse(extractJsonFromResponse(raw)) as { match?: unknown; type?: unknown };
    return { match: typeof parsed.match === "string" ? parsed.match : null, type: typeof parsed.type === "string" ? parsed.type : null };
  } catch {
    return { match: null, type: null };
  }
}

export async function enrichOps(
  ops: EntityOp[],
  phrase: string,
  draft: EntityDraft,
  enterprise: EnterpriseOptions,
  pick: ((input: string, candidates: string[]) => Promise<string>) | null,
): Promise<EntityOp[]> {
  const named = ops.find((o): o is Extract<EntityOp, { op: "setEntityName" }> => o.op === "setEntityName");
  const entityTerm = draft.name ?? named?.name ?? null;
  // The draft's fields and every field this phrase adds, so a pair never duplicates one of them.
  const taken = new Set([...draft.fields.map((f) => f.name.toLowerCase()), ...ops.flatMap((o) => (o.op === "addField" ? [toFieldName(o.name).toLowerCase()] : []))]);
  const out: EntityOp[] = [];

  for (const op of ops) {
    if (op.op !== "addField") {
      out.push(op);
      continue;
    }
    const stated = statedType(phrase, op);
    const spoken = spokenName(op.name);
    const decision = decideField(enterprise.index, spoken, entityTerm, { statedType: stated, thresholds: enterprise.thresholds });
    if (decision.kind === "strong") {
      out.push(applyConcept(op, decision.concept, stated));
    } else if (decision.kind === "pair") {
      // Each enterprise field once; when both already exist the person's field stays, with the top match.
      taken.delete(toFieldName(op.name).toLowerCase());
      const added = decision.concepts.filter((concept) => !taken.has(toFieldName(concept.name).toLowerCase()));
      for (const concept of added) {
        taken.add(toFieldName(concept.name).toLowerCase());
        out.push(applyConcept({ ...op, name: toFieldName(concept.name) }, concept, false));
      }
      if (added.length === 0) {
        taken.add(toFieldName(op.name).toLowerCase());
        out.push(applyConcept(op, decision.concepts[0], stated));
      }
    } else if (decision.kind === "unsure" && enterprise.llmPick && pick) {
      const names = decision.candidates.map((c) => c.concept.name);
      let answer: { match: string | null; type: string | null } = { match: null, type: null };
      try {
        answer = parsePick(await pick(matchInput(entityTerm ?? "(unnamed)", spoken, decision.candidates.map((c) => c.concept)), names));
      } catch {
        // A failed pick leaves the field as the phrase produced it.
      }
      const concept = decision.candidates.find((c) => c.concept.name === answer.match)?.concept;
      if (concept) out.push(applyConcept(op, concept, stated));
      else if (answer.match === null && !stated && answer.type && (SUPPORTED_TYPES as readonly string[]).includes(answer.type)) out.push({ ...op, type: answer.type as SupportedType });
      else out.push(op);
    } else {
      out.push(op);
    }
  }
  return out;
}
