/**
 * A whole entity from a description that names no fields, in two modes the person chooses between:
 * - enterprise: Super Schema proposes the fields of the nearest enterprise entities and the model only drops ones that do not fit;
 * - ai: the model proposes field concepts and Super Schema grounds each one in the enterprise model (name, type, links).
 * Every step runs through the Super Schema MCP. Browser-safe.
 */
import { toFieldName, type EntityDraft, type EntityOp } from "@/lib/ai/edit/entity-ops";
import type { SuperSchemaMcp } from "@/lib/ai/mcp/superschema-mcp";
import { ENTITY_MATCH_DEFAULTS, type EnterpriseConcept } from "@/lib/ai/taxonomy/enterprise";
import { extractJsonFromResponse, type SupportedType } from "@/lib/ai/vocabulary";
import { enrichOps } from "./enrich";
import { conceptsInput, trimInput } from "./prompts";
import { conceptsSchema, trimSchema } from "./schemas";

export type ProposalMode = "enterprise" | "ai";

interface ProposalArgs {
  entityName: string | null;
  description: string;
  /** The largest number of fields offered (enterprise: before the model trims; ai: the model's list). */
  cap?: number;
  /** The entity cosine a non-lexical match needs (defaults to `ENTITY_MATCH_DEFAULTS.min`). */
  min?: number;
}

type AddField = Extract<EntityOp, { op: "addField" }>;

/**
 * The enterprise entities close to what the person describes: searched by the entity name when there is one (shared words count), otherwise
 * by the raw description (embedding only, as a sentence shares words with too many names). Kept when lexical or at least `min`.
 */
export function nearestEnterpriseEntities(mcp: SuperSchemaMcp, args: Pick<ProposalArgs, "entityName" | "description" | "min">): { name: string; index: number; score: number }[] {
  const min = args.min ?? ENTITY_MATCH_DEFAULTS.min;
  const query = args.entityName?.trim() || args.description.trim();
  if (!query) return [];
  return mcp
    .enterpriseSearchEntities(query, { k: ENTITY_MATCH_DEFAULTS.k, lexical: Boolean(args.entityName?.trim()) })
    .filter((e) => e.lexical || e.score >= min)
    .map(({ name, index, score }) => ({ name, index, score }));
}

const emptyDraft = (args: ProposalArgs): EntityDraft => ({ name: args.entityName, description: args.description || null, fields: [] });

function parseList(raw: string): unknown[] {
  try {
    const fields = (JSON.parse(extractJsonFromResponse(raw)) as { fields?: unknown }).fields;
    return Array.isArray(fields) ? fields : [];
  } catch {
    return [];
  }
}

export async function proposeFromEnterprise(mcp: SuperSchemaMcp, args: ProposalArgs): Promise<{ draft: EntityDraft; entities: string[] }> {
  const index = mcp.enterprise?.index;
  const kept = index ? nearestEnterpriseEntities(mcp, args) : [];
  if (!index || kept.length === 0) return { draft: emptyDraft(args), entities: [] };

  // Each concept once: how many kept entities hold it, its usage, the highest-scoring kept entity holding it, first appearance.
  const byScore = [...kept].sort((a, b) => b.score - a.score);
  const seen = new Map<number, { count: number; from: string; order: number }>();
  for (const entity of byScore) {
    for (const ci of new Set(index.taxonomy.entities[entity.index].concepts)) {
      const s = seen.get(ci);
      if (s) s.count += 1;
      else seen.set(ci, { count: 1, from: entity.name, order: seen.size });
    }
  }
  const ranked = [...seen.entries()]
    .sort(([a, x], [b, y]) => y.count - x.count || (index.usage[b] ?? 0) - (index.usage[a] ?? 0) || x.order - y.order)
    .slice(0, args.cap ?? ENTITY_MATCH_DEFAULTS.cap);
  const candidates = ranked.map(([ci, s]) => ({ concept: index.taxonomy.concepts[ci], ...s }));
  const names = candidates.map((c) => c.concept.name);

  let chosen: string[] | null = null;
  if (mcp.canChoose) {
    try {
      const raw = await mcp.modelChoose("trim", trimInput(args.entityName ?? "(unnamed)", args.description, names), trimSchema(names));
      chosen = parseList(raw).filter((n): n is string => typeof n === "string" && names.includes(n));
    } catch {
      chosen = null;
    }
  }
  if (chosen === null) {
    // No model: what every kept entity shares; when they share nothing, the closest entity's fields.
    const shared = candidates.filter((c) => c.count === kept.length).map((c) => c.concept.name);
    chosen = shared.length > 0 ? shared : candidates.filter((c) => c.from === byScore[0].name).map((c) => c.concept.name);
  }
  const keep = new Set(chosen);
  const ops: AddField[] = candidates.filter((c) => keep.has(c.concept.name)).map((c) => conceptOp(mcp, c.concept, c.from));
  return { draft: mcp.entityApplyOps(emptyDraft(args), ops).draft, entities: kept.map((e) => e.name) };
}

function conceptOp(mcp: SuperSchemaMcp, concept: EnterpriseConcept, fromEntity: string): AddField {
  const usage = mcp.enterpriseFieldUsage(concept.name);
  return {
    op: "addField",
    name: toFieldName(concept.name),
    type: concept.type ?? "string",
    ...(concept.classification ? { classification: concept.classification } : {}),
    ...(concept.dictionaryEntryName ? { dictionaryEntryName: concept.dictionaryEntryName } : {}),
    origin: { source: "enterprise", ...(usage ? { enterprise: usage } : {}), fromEntity },
  };
}

export async function proposeFromAi(mcp: SuperSchemaMcp, args: ProposalArgs): Promise<EntityDraft> {
  if (!mcp.canChoose) throw new Error("No model");
  const pack = mcp.pack;
  const raw = await mcp.modelChoose("concepts", conceptsInput(args.entityName ?? "(unnamed)", args.description), conceptsSchema(pack, args.cap ?? 12));
  const ops: AddField[] = [];
  for (const item of parseList(raw)) {
    const { name, type } = (item ?? {}) as { name?: unknown; type?: unknown };
    if (typeof name !== "string" || !name.trim() || typeof type !== "string" || !pack.preferredTypes.includes(type)) continue;
    ops.push({ op: "addField", name: toFieldName(name), type: type as SupportedType, origin: { source: "ai" } });
  }
  const base = emptyDraft(args);
  const grounded = await enrichOps(ops, "", base, mcp);
  return mcp.entityApplyOps(base, grounded).draft;
}
