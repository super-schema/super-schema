import { describe, expect, it, vi } from "vitest";
import { runBench } from "@/lib/ai/bench/run";
import type { CreateCase, EditCase } from "@/lib/ai/bench/types";
import { BENCH_STRATEGIES } from "@/lib/ai/pipeline/strategy";
import { fakeEngine } from "../pipeline/fixtures";

const answer = (task: string, input: string): string => {
  if (task === "intent") return JSON.stringify({ intents: ["addFields"] });
  if (input.includes("Phrase: add a total")) return JSON.stringify({ ops: [{ op: "addField", name: "total", type: "decimal" }] });
  return JSON.stringify({ ops: [] });
};

const create: CreateCase = { id: "c", kind: "create", phrases: ["please add a total there", "add a total"], expect: { entityName: "Order", fields: [{ name: "total", type: "decimal" }] } };
const edit: EditCase = { id: "e", kind: "edit", start: { name: "Order", description: null, fields: [] }, steps: [{ phrase: "add a total", ops: [{ op: "addField", name: "total", type: "decimal" }] }] };
const noop: EditCase = { id: "n", kind: "edit", start: { name: "Order", description: null, fields: [] }, steps: [{ phrase: "uh never mind", ops: [] }] };

describe("runBench", () => {
  it("runs every strategy over every case with one task cache per strategy", async () => {
    const { engine, created } = fakeEngine(answer);
    const strategies = BENCH_STRATEGIES.slice(0, 2);
    const onProgress = vi.fn();
    const report = await runBench({ strategies, cases: [create, edit, noop], engine, onProgress });
    expect(report.results.map((r) => r.strategy.id)).toEqual(strategies.map((s) => s.id));
    expect(onProgress).toHaveBeenCalledTimes(2 * 4);
    expect(onProgress).toHaveBeenLastCalledWith(8, 8);
    for (const r of report.results) {
      expect(r.metrics.phrases).toBe(4);
      expect(r.cases.map((c) => c.caseId)).toEqual(["c", "e", "n"]);
      expect(r.metrics.warmupMs).toBeGreaterThanOrEqual(0);
    }
    // default: intent, ops, repair created once; single-prompt: single, repair
    const ids = created.map((s) => s.id);
    expect(ids.filter((i) => i === "ops")).toHaveLength(1);
    expect(ids.filter((i) => i === "single")).toHaveLength(1);
    expect(report.results[0].cases[0].fieldTp).toBe(1);
  });

  it("disposes tasks and stops on abort", async () => {
    const { engine } = fakeEngine(answer);
    const ctl = new AbortController();
    ctl.abort();
    await expect(runBench({ strategies: BENCH_STRATEGIES.slice(0, 1), cases: [edit], engine, signal: ctl.signal })).rejects.toThrow();
  });
});
