import { applyEntityOp, EntityOpSchema, resolveFieldRef, summarizeEntity, validateEntityOp, type EntityDraft, type EntityOp } from "@/lib/ai/edit/entity-ops";
import type { AiEngine, AiTask, JsonSchema } from "@/lib/ai/engine/types";
import { matchRules } from "@/lib/ai/rules/entity-rules";
import { selectCandidates } from "@/lib/ai/taxonomy/candidates";
import type { TaxonomyPack } from "@/lib/ai/taxonomy/types";
import { extractJsonFromResponse } from "@/lib/ai/vocabulary";
import { enrichOps, type EnterpriseOptions } from "./enrich";
import { formatCandidates, opsInput, repairInput, TASK_SPECS, type TaskKind } from "./prompts";
import { INTENTS, intentSchema, matchSchema, opsSchema, typeSchema, type Intent } from "./schemas";
import type { Strategy } from "./strategy";

export interface PhraseResult {
  ops: EntityOp[];
  command?: "undo" | "apply" | "cancel";
  needsLook: { text: string; reason: string }[];
  /** Every `type` the model wrote on an addField/setType op, before validation and repair (empty for rules/none); the ship gate's compliance input. */
  rawTypes: string[];
  via: "rules" | "model" | "none";
  repairs: number;
  modelMs: number;
  totalMs: number;
}

export interface TaskCache {
  get(kind: TaskKind): Promise<AiTask>;
  dispose(): void;
}

/** Creates each task once (examples sliced to the strategy) so phrases reuse the engine's sessions. */
export function createTaskCache(engine: AiEngine, strategy: Strategy): TaskCache {
  const tasks = new Map<TaskKind, Promise<AiTask>>();
  return {
    get(kind) {
      let task = tasks.get(kind);
      if (!task) {
        const spec = TASK_SPECS[kind];
        task = engine.createTask({ ...spec, examples: spec.examples.slice(0, strategy.fewShot) });
        tasks.set(kind, task);
      }
      return task;
    },
    dispose() {
      for (const task of tasks.values()) task.then((t) => t.dispose(), () => undefined);
      tasks.clear();
    },
  };
}

interface Attempt { ops: EntityOp[]; problems: string[]; rawTypes: string[] }

/** Parses a model answer into ops, resolves spoken field refs and validates each op against the draft as earlier ops leave it. */
function check(raw: string, draft: EntityDraft, pack: TaxonomyPack): Attempt {
  let list: unknown;
  try {
    const parsed: unknown = JSON.parse(extractJsonFromResponse(raw));
    list = Array.isArray(parsed) ? parsed : (parsed as { ops?: unknown } | null)?.ops;
  } catch {
    return { ops: [], problems: ["The answer is not valid JSON."], rawTypes: [] };
  }
  if (!Array.isArray(list)) return { ops: [], problems: ['The answer has no "ops" list.'], rawTypes: [] };
  const ops: EntityOp[] = [];
  const rawTypes: string[] = [];
  const problems: string[] = [];
  let working = draft;
  for (const item of list) {
    const rawOp = item as { op?: unknown; type?: unknown } | null;
    if ((rawOp?.op === "addField" || rawOp?.op === "setType") && typeof rawOp.type === "string") rawTypes.push(rawOp.type);
    const shaped = EntityOpSchema.safeParse(item);
    if (!shaped.success) {
      problems.push(`The operation ${JSON.stringify(item)} does not match the operation shape.`);
      continue;
    }
    let op = shaped.data;
    if ("field" in op) {
      const field = resolveFieldRef(working, op.field);
      if (field !== null) op = { ...op, field };
    }
    const problem = validateEntityOp(working, op, pack.preferredTypes);
    if (problem) {
      problems.push(problem);
      continue;
    }
    working = applyEntityOp(working, op);
    ops.push(op);
  }
  return { ops, problems, rawTypes };
}

const parseIntents = (raw: string): Intent[] => {
  try {
    const list = (JSON.parse(extractJsonFromResponse(raw)) as { intents?: unknown }).intents;
    return Array.isArray(list) ? list.filter((i): i is Intent => INTENTS.includes(i as Intent)) : [];
  } catch {
    return [];
  }
};

export async function runPhrase(args: {
  phrase: string;
  draft: EntityDraft;
  pack: TaxonomyPack;
  engine: AiEngine | null;
  strategy: Strategy;
  signal?: AbortSignal;
  tasks?: TaskCache;
  /** The tenant's enterprise index: added fields are matched to it after the rules or the model produced them. */
  enterprise?: EnterpriseOptions;
}): Promise<PhraseResult> {
  const { phrase, draft, pack, engine, strategy, signal } = args;
  const started = performance.now();
  let ownTasks = null as TaskCache | null;
  const taskCache = (live: AiEngine): TaskCache => args.tasks ?? (ownTasks ??= createTaskCache(live, strategy));
  let modelMs = 0;
  const pick = engine && args.enterprise?.llmPick
    ? async (input: string, candidates: string[]): Promise<string> => {
        const task = await taskCache(engine).get("match");
        const t0 = performance.now();
        try {
          return await task.run(input, matchSchema(pack, candidates), { inlineSchema: strategy.inlineSchema, signal });
        } finally {
          modelMs += performance.now() - t0;
        }
      }
    : null;
  const enrich = (ops: EntityOp[]): Promise<EntityOp[]> => (args.enterprise ? enrichOps(ops, phrase, draft, args.enterprise, pick) : Promise.resolve(ops));
  try {
    return await phraseResult();
  } finally {
    ownTasks?.dispose();
  }

  async function phraseResult(): Promise<PhraseResult> {
    const result = (r: Pick<PhraseResult, "ops" | "needsLook" | "via"> & Partial<PhraseResult>): PhraseResult => ({
      repairs: 0,
      rawTypes: [],
      modelMs: 0,
      totalMs: performance.now() - started,
      ...r,
    });

    if (strategy.rules) {
      const rule = matchRules(phrase, draft, pack.preferredTypes);
      if (rule?.kind === "command") return result({ ops: [], command: rule.command, needsLook: [], via: "rules" });
      if (rule?.kind === "ops") return result({ ops: await enrich(rule.ops), needsLook: [], via: "rules", modelMs });
    }
    if (!engine) return result({ ops: [], needsLook: [{ text: phrase, reason: "Needs Chrome's on-device AI" }], via: "none" });

    const tasks = taskCache(engine);
    const run = async (kind: TaskKind, input: string, schema: JsonSchema): Promise<string> => {
      const task = await tasks.get(kind);
      const t0 = performance.now();
      try {
        return await task.run(input, schema, { inlineSchema: strategy.inlineSchema, signal });
      } finally {
        modelMs += performance.now() - t0;
      }
    };

    try {
      const entity = summarizeEntity(draft);
      const input = opsInput(entity, formatCandidates(selectCandidates(pack, phrase, draft, strategy.topK)), phrase);
      let raw: string;
      if (strategy.decomposed) {
        const intents = parseIntents(await run("intent", `Entity: ${entity}\nPhrase: ${phrase}`, intentSchema()));
        raw = await run("ops", input, opsSchema(pack, intents));
      } else {
        raw = await run("single", input, opsSchema(pack));
      }

      let attempt = check(raw, draft, pack);
      if (strategy.typeStep) attempt = await retype(attempt, phrase, pack, run);
      let repairs = 0;
      const rawTypes = [...attempt.rawTypes];
      if (attempt.problems.length > 0) {
        repairs = 1;
        raw = await run("repair", repairInput(entity, phrase, raw, attempt.problems), opsSchema(pack));
        attempt = check(raw, draft, pack);
        rawTypes.push(...attempt.rawTypes);
      }
      const needsLook = attempt.problems.map((reason) => ({ text: phrase, reason }));
      if (attempt.ops.length === 0 && needsLook.length === 0) needsLook.push({ text: phrase, reason: "No edit was understood." });
      const ops = await enrich(attempt.ops);
      return result({ ops, needsLook, via: "model", repairs, rawTypes, modelMs });
    } catch (error) {
      const reason = error instanceof Error && error.name === "ContextOverflow" ? "The phrase was too long for the on-device model." : "The model could not answer.";
      return result({ ops: [], needsLook: [{ text: phrase, reason }], via: "model", modelMs });
    }
  }
}

/** Replaces the type of each addField/setType op with the answer of a dedicated type task. */
async function retype(
  attempt: Attempt,
  phrase: string,
  pack: TaxonomyPack,
  run: (kind: TaskKind, input: string, schema: JsonSchema) => Promise<string>,
): Promise<Attempt> {
  const ops: EntityOp[] = [];
  for (const op of attempt.ops) {
    if (op.op !== "addField" && op.op !== "setType") {
      ops.push(op);
      continue;
    }
    const field = op.op === "addField" ? op.name : op.field;
    try {
      const answer = JSON.parse(extractJsonFromResponse(await run("type", `Field: ${field}\nPhrase: ${phrase}`, typeSchema(pack)))) as { type?: unknown };
      const type = pack.preferredTypes.includes(answer.type as string) ? (answer.type as typeof op.type) : op.type;
      ops.push({ ...op, type });
    } catch {
      ops.push(op);
    }
  }
  return { ops, problems: attempt.problems, rawTypes: attempt.rawTypes };
}
