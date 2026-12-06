/**
 * Super Schema MCP: every step of entity authoring as a named Super Schema operation over the page's own state (taxonomy pack, enterprise
 * index, draft, model). The pipeline calls these in a fixed order and reaches the model only through `modelChoose`, whose answers are
 * constrained to values the other operations returned. Each call is appended to `trace`. In-process and browser-safe: nothing here touches
 * the network. The operations are MCP-shaped (`MCP_OPERATIONS`: a name and a zod input each) so they can be served to external agents later.
 */
import { z } from "zod";
import { applyEntityOps, summarizeEntity, type EntityDraft, type EntityOp } from "@/lib/ai/edit/entity-ops";
import type { JsonSchema } from "@/lib/ai/engine/types";
import type { EnterpriseOptions } from "@/lib/ai/pipeline/enrich";
import type { TaskKind } from "@/lib/ai/pipeline/prompts";
import { selectCandidates } from "@/lib/ai/taxonomy/candidates";
import { decideField, type FieldDecision } from "@/lib/ai/taxonomy/decide";
import { conceptUsage, retrieveFields, searchEntities, type EnterpriseConcept } from "@/lib/ai/taxonomy/enterprise";
import type { TaxonomyField, TaxonomyPack } from "@/lib/ai/taxonomy/types";

export interface TraceEntry {
  op: string;
  input: string;
  output: string;
  ms: number;
}

/** The one way the model is called: a task kind, its input, and the JSON Schema its answer must follow. */
export type ModelChoose = (kind: TaskKind, input: string, schema: JsonSchema) => Promise<string>;

export interface SuperSchemaMcp {
  readonly trace: TraceEntry[];
  readonly pack: TaxonomyPack;
  readonly enterprise: EnterpriseOptions | undefined;
  readonly canChoose: boolean;
  entityGet(draft: EntityDraft): { draft: EntityDraft; summary: string };
  typesAllowed(): { types: string[]; classifications: string[] };
  dictionaryLookup(name: string): TaxonomyField | null;
  taxonomyCandidates(phrase: string, draft: EntityDraft, k: number): TaxonomyField[];
  enterpriseSearchFields(query: string, entityTerm: string | null, k?: number): { concept: EnterpriseConcept; score: number; usageCount: number }[];
  enterpriseSearchEntities(query: string, opts?: { k?: number; lexical?: boolean }): ReturnType<typeof searchEntities>;
  enterpriseFieldUsage(conceptName: string): ReturnType<typeof conceptUsage>;
  enterpriseDecideField(spoken: string, entityTerm: string | null, opts: { statedType?: boolean }): FieldDecision;
  entityApplyOps(draft: EntityDraft, ops: readonly EntityOp[]): ReturnType<typeof applyEntityOps>;
  modelChoose(kind: TaskKind, input: string, schema: JsonSchema): Promise<string>;
}

const Str = z.string();

/** The operation catalogue: name, what it does, and its input. */
export const MCP_OPERATIONS: Record<string, { description: string; input: z.ZodTypeAny }> = {
  "entity.get": { description: "The entity being built and a compact summary of it", input: z.object({}) },
  "types.allowed": { description: "The preferred types and classifications", input: z.object({}) },
  "dictionary.lookup": { description: "The domain dictionary entry of a name", input: z.object({ name: Str }) },
  "taxonomy.candidates": { description: "Standard and dictionary fields relevant to a phrase", input: z.object({ phrase: Str, k: z.number().int().positive() }) },
  "enterprise.searchFields": {
    description: "Enterprise fields closest to a query, with scores and usage",
    input: z.object({ query: Str, entityTerm: Str.nullable(), k: z.number().int().positive().optional() }),
  },
  "enterprise.searchEntities": {
    description: "Enterprise entities closest to a query, with scores",
    input: z.object({ query: Str, k: z.number().int().positive().optional(), lexical: z.boolean().optional() }),
  },
  "enterprise.fieldUsage": { description: "Where an enterprise field is used", input: z.object({ conceptName: Str }) },
  "enterprise.decideField": {
    description: "Strong, pair, unsure or no enterprise match for a field a person names",
    input: z.object({ spoken: Str, entityTerm: Str.nullable(), statedType: z.boolean().optional() }),
  },
  "entity.applyOps": { description: "Validate and apply edit operations to the entity", input: z.object({ ops: z.array(z.unknown()) }) },
  "model.choose": { description: "Ask the model to choose among given values", input: z.object({ kind: Str, input: Str }) },
};

const clip = (value: unknown): string => {
  const text = typeof value === "string" ? value : JSON.stringify(value) ?? String(value);
  return text.length > 200 ? `${text.slice(0, 197)}...` : text;
};

export function createSuperSchemaMcp(ctx: { pack: TaxonomyPack; enterprise?: EnterpriseOptions; choose?: ModelChoose | null }): SuperSchemaMcp {
  const trace: TraceEntry[] = [];
  const { pack, enterprise } = ctx;
  const index = enterprise?.index ?? null;
  const choose = ctx.choose ?? null;

  function traced<T>(op: string, input: unknown, run: () => T, summary: (out: T) => unknown = (out) => out): T {
    const t0 = performance.now();
    const out = run();
    trace.push({ op, input: clip(input), output: clip(summary(out)), ms: performance.now() - t0 });
    return out;
  }

  return {
    trace,
    pack,
    enterprise,
    canChoose: choose !== null,
    entityGet: (draft) => traced("entity.get", {}, () => ({ draft, summary: summarizeEntity(draft) }), (o) => o.summary),
    typesAllowed: () => traced("types.allowed", {}, () => ({ types: [...pack.preferredTypes], classifications: [...pack.classifications] }), (o) => o.types.length),
    dictionaryLookup: (name) =>
      traced("dictionary.lookup", { name }, () => {
        const key = name.toLowerCase();
        return pack.dictionary.find((f) => f.name.toLowerCase() === key || f.aliases?.some((a) => a.toLowerCase() === key)) ?? null;
      }, (o) => o?.name ?? null),
    taxonomyCandidates: (phrase, draft, k) =>
      traced("taxonomy.candidates", { phrase, k }, () => selectCandidates(pack, phrase, draft, k), (o) => o.map((f) => f.name)),
    enterpriseSearchFields: (query, entityTerm, k = 10) =>
      traced("enterprise.searchFields", { query, entityTerm, k }, () =>
        index ? retrieveFields(index, query, entityTerm, k).map((r) => ({ ...r, usageCount: index.usage[index.taxonomy.concepts.indexOf(r.concept)] ?? 0 })) : [],
      (o) => o.map((r) => r.concept.name)),
    enterpriseSearchEntities: (query, opts = {}) =>
      traced("enterprise.searchEntities", { query, ...opts }, () => (index ? searchEntities(index, query, opts) : []), (o) => o.map((r) => r.name)),
    enterpriseFieldUsage: (conceptName) =>
      traced("enterprise.fieldUsage", { conceptName }, () => (index ? conceptUsage(index, conceptName) : null), (o) => o?.usageCount ?? null),
    enterpriseDecideField: (spoken, entityTerm, opts) =>
      traced("enterprise.decideField", { spoken, entityTerm, ...opts }, (): FieldDecision =>
        index ? decideField(index, spoken, entityTerm, { statedType: opts.statedType, thresholds: enterprise?.thresholds, usage: enterprise?.usage !== false }) : { kind: "none" },
      (o) => o.kind),
    entityApplyOps: (draft, ops) =>
      traced("entity.applyOps", { ops: ops.length }, () => applyEntityOps(draft, ops, pack.preferredTypes), (o) => ({ applied: o.applied.length, problems: o.problems.length })),
    async modelChoose(kind, input, schema) {
      const t0 = performance.now();
      if (!choose) {
        trace.push({ op: "model.choose", input: clip({ kind, input }), output: "no model", ms: 0 });
        throw new Error("No model");
      }
      try {
        const answer = await choose(kind, input, schema);
        trace.push({ op: "model.choose", input: clip({ kind, input }), output: clip(answer), ms: performance.now() - t0 });
        return answer;
      } catch (error) {
        trace.push({ op: "model.choose", input: clip({ kind, input }), output: `error: ${error instanceof Error ? error.message : String(error)}`, ms: performance.now() - t0 });
        throw error;
      }
    },
  };
}
