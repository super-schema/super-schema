"use client";

import { useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { runBench } from "@/lib/ai/bench/run";
import type { BenchReport, Metrics } from "@/lib/ai/bench/types";
import type { AiEngine } from "@/lib/ai/engine/types";
import { BENCH_STRATEGIES } from "@/lib/ai/pipeline/strategy";
import goldenCreate from "@/lib/ai/bench/golden-create.json";
import goldenEdit from "@/lib/ai/bench/golden-edit.json";
import type { GoldenCase } from "@/lib/ai/bench/types";
import { phraseCount, selectCases } from "@/lib/ai/bench/subset";

const CASES = [...goldenCreate, ...goldenEdit] as unknown as GoldenCase[];
const PER_STRATEGY = phraseCount(CASES);
const FIELD_CLASS = "w-28 rounded-md border border-input bg-background px-space-2 py-1 text-body-small text-foreground focus-visible:outline-2 focus-visible:outline-ring";
const METRIC_KEYS: (keyof Metrics)[] = ["opExactMatch", "fieldF1", "typeAccuracy", "preferredTypeCompliance", "taxonomyReuse", "repairRate", "needsLookRate", "latencyP50Ms", "latencyP95Ms", "warmupMs", "phrases"];
const CELL = "px-space-2 py-1 text-left";
const fmt = (key: keyof Metrics, v: number) => (key.endsWith("Ms") || key === "phrases" ? String(Math.round(v)) : v.toFixed(2));

/** Scores the chosen strategies against the golden set on the on-device engine and offers the report as a JSON download. */
export function AiBenchRunner({ engine }: { engine: AiEngine | null }) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(BENCH_STRATEGIES.map((s) => s.id)));
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [report, setReport] = useState<BenchReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** What the person typed in "Phrases to run"; null follows the full count for the selected strategies. */
  const [countText, setCountText] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const running = progress !== null;
  const strategyCount = selected.size;
  const maxPhrases = strategyCount * PER_STRATEGY;
  const typed = countText === null ? NaN : Number.parseInt(countText, 10);
  const phraseLimit = Number.isFinite(typed) && typed > 0 ? Math.min(typed, maxPhrases) : maxPhrases;
  const cases = selectCases(CASES, Math.floor(phraseLimit / Math.max(1, strategyCount)));
  const subset = cases.length < CASES.length;

  function toggle(id: string) {
    setSelected((cur) => { const next = new Set(cur); if (!next.delete(id)) next.add(id); return next; });
  }
  async function run() {
    if (!engine) return;
    const abort = new AbortController();
    controller.current = abort;
    setError(null); setReport(null); setProgress({ done: 0, total: 0 });
    try {
      setReport(await runBench({
        strategies: BENCH_STRATEGIES.filter((s) => selected.has(s.id)), cases, engine, signal: abort.signal,
        onProgress: (done, total) => setProgress({ done, total }),
      }).then((r) => ({ ...r, subset: { cases: cases.length, totalCases: CASES.length } })));
    } catch (e) {
      setError(abort.signal.aborted ? "Stopped." : `The benchmark failed: ${e instanceof Error ? e.message : "unknown error"}`);
    } finally { controller.current = null; setProgress(null); }
  }
  function download() {
    if (!report) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `ai-bench-${new Date().toISOString()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section aria-label="Bench" className="space-y-space-3 rounded-lg border border-border p-space-4">
      <h3 className="text-heading-4 text-foreground">Bench</h3>
      {!engine && <p className="text-body-small text-muted-foreground">Needs Chrome&apos;s on-device AI to run the benchmark.</p>}
      <fieldset className="flex flex-wrap gap-x-space-4 gap-y-space-2" disabled={running}>
        <legend className="sr-only">Strategies</legend>
        {BENCH_STRATEGIES.map((s) => (
          <label key={s.id} className="flex items-center gap-space-2 text-body-small text-foreground">
            <input type="checkbox" checked={selected.has(s.id)} onChange={() => toggle(s.id)} />{s.id}
          </label>
        ))}
      </fieldset>
      <div className="flex flex-wrap items-center gap-space-2">
        <label htmlFor="bench-phrase-count" className="text-body-small text-foreground">Phrases to run</label>
        <input id="bench-phrase-count" type="number" min={1} max={maxPhrases} step={1} disabled={running} className={FIELD_CLASS}
          value={countText ?? String(maxPhrases)} onChange={(e) => setCountText(e.target.value)} />
        {countText !== null && <Button type="button" variant="ghost" size="sm" disabled={running} onClick={() => setCountText(null)}>All</Button>}
        <span data-testid="bench-subset-hint" className="text-caption text-muted-foreground">
          {phraseCount(cases) * strategyCount} phrases: {cases.length} of {CASES.length} cases × {strategyCount} {strategyCount === 1 ? "strategy" : "strategies"}
        </span>
      </div>
      {subset && <p className="text-caption text-muted-foreground">A subset gives a quick read. Decide the ship gate on all cases.</p>}
      <div className="flex items-center gap-space-3">
        <Button type="button" disabled={!engine || running || selected.size === 0} onClick={() => void run()}>Run</Button>
        <Button type="button" variant="outline" disabled={!running} onClick={() => controller.current?.abort()}>Stop</Button>
        {running && (
          <span role="status" className="inline-flex items-center gap-space-2 text-body-small text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />{progress?.done} of {progress?.total || "…"} phrases
          </span>
        )}
        {report && <Button type="button" variant="outline" onClick={download}>Download JSON</Button>}
      </div>
      {error && <p role="alert" className="text-body-small text-destructive">{error}</p>}
      {report?.subset && report.subset.cases < report.subset.totalCases && (
        <p className="text-caption text-muted-foreground">Ran {report.subset.cases} of {report.subset.totalCases} cases: the gate below is indicative only.</p>
      )}
      {report && (
        <div className="overflow-x-auto">
          <table className="w-full text-body-small text-foreground">
            <thead><tr><th className={CELL}>Strategy</th>{METRIC_KEYS.map((k) => <th key={k} className={CELL}>{k}</th>)}<th className={CELL}>Gate</th></tr></thead>
            <tbody>
              {report.results.map((r) => (
                <tr key={r.strategy.id} data-testid="bench-row">
                  <td className={CELL}>{r.strategy.id}</td>
                  {METRIC_KEYS.map((k) => <td key={k} className={CELL}>{fmt(k, r.metrics[k])}</td>)}
                  <td className={CELL}><span data-testid="gate-badge" className={r.gate.pass ? "text-foreground" : "text-destructive"}>{r.gate.pass ? "Pass" : `Fail: ${r.gate.failures.join(", ")}`}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
