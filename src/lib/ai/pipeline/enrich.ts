/**
 * Enterprise matching for the fields a phrase adds: after the rules or the model produced `addField` ops, each field the person named is
 * matched to the tenant's enterprise model (`decideField`). A strong match keeps the person's name and supplies type (unless the person
 * stated one), classification and the dictionary link; a pair adds both enterprise fields; an unsure field goes to the model's match task
 * when allowed (it may ask for one more search first); anything else is left as it was. Every step runs through the Super Schema MCP.
 */
import { toFieldName, type EntityDraft, type EntityOp } from "@/lib/ai/edit/entity-ops";
import type { SuperSchemaMcp } from "@/lib/ai/mcp/superschema-mcp";
import { MATCH_DEFAULTS, type MatchThresholds } from "@/lib/ai/taxonomy/decide";
import type { EnterpriseConcept, EnterpriseIndex } from "@/lib/ai/taxonomy/enterprise";
import { extractJsonFromResponse, isKnownTypeWord, normalizeType, SUPPORTED_TYPES, type SupportedType } from "@/lib/ai/vocabulary";
import { matchInput } from "./prompts";
import { matchSchema } from "./schemas";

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

function applyConcept(mcp: SuperSchemaMcp, op: AddField, concept: EnterpriseConcept, keepType: boolean): AddField {
  const out: AddField = { ...op, type: keepType || concept.type === null ? op.type : concept.type };
  if (concept.classification && op.classification === undefined) out.classification = concept.classification;
  if (concept.dictionaryEntryName) out.dictionaryEntryName = concept.dictionaryEntryName;
  const usage = mcp.enterpriseFieldUsage(concept.name);
  out.origin = { source: "enterprise", ...(usage ? { enterprise: usage } : {}), ...(op.origin?.fromEntity ? { fromEntity: op.origin.fromEntity } : {}) };
  return out;
}

interface Pick { match: string | null; type: string | null; lookup: string | null }

function parsePick(raw: string, allowLookup: boolean): Pick {
  try {
    const parsed = JSON.parse(extractJsonFromResponse(raw)) as { match?: unknown; type?: unknown; lookup?: unknown };
    const lookup = allowLookup && typeof parsed.lookup === "string" && parsed.lookup.trim() ? parsed.lookup.trim() : null;
    return { match: typeof parsed.match === "string" ? parsed.match : null, type: typeof parsed.type === "string" ? parsed.type : null, lookup };
  } catch {
    return { match: null, type: null, lookup: null };
  }
}

type Candidate = { concept: EnterpriseConcept; score: number };

/**
 * The model's pick among unsure candidates. It may answer with a search term once (when the lookup is on): Super Schema searches, merges the
 * results into the candidates and asks again without the lookup. `searched: "empty"` when the search found nothing.
 */
async function pickCandidate(mcp: SuperSchemaMcp, entityTerm: string | null, spoken: string, candidates: Candidate[]): Promise<{ answer: Pick; candidates: Candidate[]; searched?: "empty" }> {
  const allowLookup = mcp.enterprise?.lookup !== false;
  const ask = async (list: Candidate[], lookup: boolean): Promise<Pick> =>
    parsePick(await mcp.modelChoose("match", matchInput(entityTerm ?? "(unnamed)", spoken, list.map((c) => c.concept)), matchSchema(mcp.pack, list.map((c) => c.concept.name), lookup)), lookup);
  const first = await ask(candidates, allowLookup);
  if (!first.lookup || first.match !== null) return { answer: first, candidates };
  const k = mcp.enterprise?.thresholds?.k ?? MATCH_DEFAULTS.k;
  const found = mcp.enterpriseSearchFields(first.lookup, entityTerm, k);
  if (found.length === 0) return { answer: first, candidates, searched: "empty" };
  const byName = new Map<string, Candidate>();
  for (const c of [...candidates, ...found.map(({ concept, score }) => ({ concept, score }))]) {
    const seen = byName.get(c.concept.name);
    if (!seen || c.score > seen.score) byName.set(c.concept.name, c);
  }
  const merged = [...byName.values()].sort((a, b) => b.score - a.score).slice(0, k);
  return { answer: await ask(merged, false), candidates: merged };
}

export async function enrichOps(ops: EntityOp[], phrase: string, draft: EntityDraft, mcp: SuperSchemaMcp): Promise<EntityOp[]> {
  if (!mcp.enterprise) return ops;
  const named = ops.find((o): o is Extract<EntityOp, { op: "setEntityName" }> => o.op === "setEntityName");
  const entityTerm = draft.name ?? named?.name ?? null;
  // The draft's fields and every field this phrase adds, so a pair never duplicates one of them.
  const taken = new Set([...draft.fields.map((f) => f.name.toLowerCase()), ...ops.flatMap((o) => (o.op === "addField" ? [toFieldName(o.name).toLowerCase()] : []))]);
  const canPick = mcp.enterprise.llmPick && mcp.canChoose;
  const out: EntityOp[] = [];

  for (const op of ops) {
    if (op.op !== "addField") {
      out.push(op);
      continue;
    }
    const stated = statedType(phrase, op);
    const spoken = spokenName(op.name);
    const decision = mcp.enterpriseDecideField(spoken, entityTerm, { statedType: stated });
    if (decision.kind === "strong") {
      out.push(applyConcept(mcp, op, decision.concept, stated));
    } else if (decision.kind === "pair") {
      // Each enterprise field once; when both already exist the person's field stays, with the top match.
      taken.delete(toFieldName(op.name).toLowerCase());
      const added = decision.concepts.filter((concept) => !taken.has(toFieldName(concept.name).toLowerCase()));
      for (const concept of added) {
        taken.add(toFieldName(concept.name).toLowerCase());
        out.push(applyConcept(mcp, { ...op, name: toFieldName(concept.name) }, concept, false));
      }
      if (added.length === 0) {
        taken.add(toFieldName(op.name).toLowerCase());
        out.push(applyConcept(mcp, op, decision.concepts[0], stated));
      }
    } else if (decision.kind === "unsure" && canPick) {
      let picked: Awaited<ReturnType<typeof pickCandidate>> | null = null;
      try {
        picked = await pickCandidate(mcp, entityTerm, spoken, decision.candidates);
      } catch {
        // A failed pick leaves the field as the phrase produced it.
      }
      if (!picked || picked.searched === "empty") {
        out.push(op);
        continue;
      }
      const { answer, candidates } = picked;
      const concept = candidates.find((c) => c.concept.name === answer.match)?.concept;
      if (concept) out.push(applyConcept(mcp, op, concept, stated));
      else if (answer.match === null && !stated && answer.type && (SUPPORTED_TYPES as readonly string[]).includes(answer.type)) out.push({ ...op, type: answer.type as SupportedType });
      else out.push(op);
    } else {
      out.push(op);
    }
  }
  return out;
}
