import { applyEntityOp, validateEntityOp, type EntityDraft, type EntityOp } from "@/lib/ai/edit/entity-ops";
import type { AiEngine } from "@/lib/ai/engine/types";
import type { TaskKind } from "@/lib/ai/pipeline/prompts";
import { createTaskCache, runPhrase, type PhraseResult } from "@/lib/ai/pipeline/run-phrase";
import type { Strategy } from "@/lib/ai/pipeline/strategy";
import type { TaxonomyPack } from "@/lib/ai/taxonomy/types";
import { benchPack } from "./pack";
import { scoreCase, summarize, passesShipGate } from "./score";
import type { BenchReport, CaseScore, GoldenCase } from "./types";

const EMPTY: EntityDraft = { name: null, description: null, fields: [] };

const kindsOf = (s: Strategy): TaskKind[] => [...(s.decomposed ? (["intent", "ops"] as const) : (["single"] as const)), "repair", ...(s.typeStep ? (["type"] as const) : [])];

/** `draft` with each op applied; an op that does not validate is skipped. */
function advance(draft: EntityDraft, ops: EntityOp[], pack: TaxonomyPack): EntityDraft {
  return ops.reduce((d, op) => (validateEntityOp(d, op, pack.preferredTypes) === null ? applyEntityOp(d, op) : d), draft);
}

/**
 * Runs every strategy over every golden case with one warm task cache per strategy. Create cases thread the produced ops through all phrases;
 * edit cases score each step on its own and advance with the expected ops (teacher forcing) so one miss does not cascade.
 */
export async function runBench(args: {
  strategies: Strategy[];
  cases: GoldenCase[];
  engine: AiEngine;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}): Promise<BenchReport> {
  const { strategies, cases, engine, onProgress, signal } = args;
  const pack = benchPack();
  const perStrategy = cases.reduce((n, c) => n + (c.kind === "create" ? c.phrases.length : c.steps.length), 0);
  const total = strategies.length * perStrategy;
  let done = 0;
  const report: BenchReport = {
    startedAt: new Date().toISOString(),
    userAgent: typeof navigator === "undefined" ? "node" : navigator.userAgent,
    engine: `${engine.id}: ${engine.label}`,
    results: [],
  };

  for (const strategy of strategies) {
    const tasks = createTaskCache(engine, strategy);
    try {
      const warmStart = performance.now();
      for (const kind of kindsOf(strategy)) await tasks.get(kind);
      const warmupMs = performance.now() - warmStart;

      const run = async (phrase: string, draft: EntityDraft): Promise<PhraseResult> => {
        signal?.throwIfAborted();
        const result = await runPhrase({ phrase, draft, pack, engine, strategy, signal, tasks });
        done += 1;
        onProgress?.(done, total);
        return result;
      };

      const scores: CaseScore[] = [];
      for (const c of cases) {
        const perPhrase: PhraseResult[] = [];
        let draft = c.kind === "create" ? EMPTY : c.start;
        if (c.kind === "create") {
          for (const phrase of c.phrases) {
            const result = await run(phrase, draft);
            perPhrase.push(result);
            draft = advance(draft, result.ops, pack);
          }
        } else {
          for (const step of c.steps) {
            perPhrase.push(await run(step.phrase, draft));
            draft = advance(draft, step.ops, pack);
          }
        }
        scores.push(scoreCase(c, { draft, perPhrase }, pack));
      }
      const metrics = summarize(scores, warmupMs);
      report.results.push({ strategy, metrics, gate: passesShipGate(metrics), cases: scores });
    } finally {
      tasks.dispose();
    }
  }
  return report;
}
