"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { parseEnterpriseEval, scoreEnterpriseEval, type EnterpriseEvalCase, type EnterpriseEvalReport } from "@/lib/ai/bench/enterprise-eval";
import { MATCH_DEFAULTS, type MatchThresholds } from "@/lib/ai/taxonomy/decide";
import type { EnterpriseIndex } from "@/lib/ai/taxonomy/enterprise";

const CELL = "px-space-2 py-1 text-left";
const FIELD_CLASS = "w-20 rounded-md border border-input bg-background px-space-2 py-1 text-body-small text-foreground focus-visible:outline-2 focus-visible:outline-ring";
const pct = (v: number) => `${Math.round(v * 100)}%`;

/** Scores enterprise field matching on an uploaded eval set against the tenant's model. Nothing uploaded here is stored or sent. */
export function EnterpriseMatchBench({ index, loading }: { index: EnterpriseIndex | null; loading: boolean }) {
  const [cases, setCases] = useState<EnterpriseEvalCase[] | null>(null);
  const [thresholds, setThresholds] = useState<MatchThresholds>(MATCH_DEFAULTS);
  const [report, setReport] = useState<EnterpriseEvalReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load(file: File | undefined) {
    setError(null); setReport(null); setCases(null);
    if (!file) return;
    try {
      setCases(parseEnterpriseEval(JSON.parse(await file.text())));
    } catch (e) {
      setError(e instanceof SyntaxError ? "The file is not valid JSON." : e instanceof Error ? e.message : "The file could not be read.");
    }
  }
  const setThreshold = (key: keyof MatchThresholds, value: string) => {
    const n = Number(value);
    if (Number.isFinite(n)) setThresholds((t) => ({ ...t, [key]: n }));
  };

  return (
    <section aria-label="Enterprise matching" className="space-y-space-3 rounded-lg border border-border p-space-4">
      <h3 className="text-heading-4 text-foreground">Enterprise matching</h3>
      <p className="text-body-small text-muted-foreground">
        {loading ? "Loading the enterprise model…" : index ? `${index.taxonomy.concepts.length} enterprise fields in ${index.taxonomy.entities.length} entities.` : "This tenant has no enterprise model (standard libraries or field dictionary)."}
        {" "}Upload a JSON array of {"{"}&quot;entity&quot;, &quot;said&quot;, &quot;expect&quot;: [enterprise field names], &quot;type&quot;?{"}"}. Nothing is stored.
      </p>
      <div className="flex flex-wrap items-center gap-space-3 text-body-small text-foreground">
        <label className="flex items-center gap-space-2">Enterprise eval (JSON)
          <input type="file" accept="application/json,.json" disabled={!index} onChange={(e) => void load(e.target.files?.[0])} />
        </label>
        {(["strong", "gap", "low"] as const).map((key) => (
          <label key={key} className="flex items-center gap-space-1">{key}
            <input type="number" step="0.01" className={FIELD_CLASS} value={thresholds[key]} onChange={(e) => setThreshold(key, e.target.value)} />
          </label>
        ))}
        <Button type="button" disabled={!index || !cases} onClick={() => index && cases && setReport(scoreEnterpriseEval(cases, index, { thresholds }))}>Score</Button>
      </div>
      {error && <p role="alert" className="text-body-small text-destructive">{error}</p>}
      {cases && !report && <p className="text-body-small text-muted-foreground">{cases.length} cases loaded.</p>}
      {report && (
        <>
          <p data-testid="enterprise-metrics" className="text-body-small text-foreground">
            Field right {pct(report.fieldRight)} · none right {pct(report.noneRight)} · type right {report.typeRight === null ? "–" : pct(report.typeRight)} · left to the model {pct(report.llmRate)}
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-body-small text-foreground">
              <thead><tr><th className={CELL}>Entity</th><th className={CELL}>Said</th><th className={CELL}>Decision</th><th className={CELL}>Top 3</th><th className={CELL}>OK</th></tr></thead>
              <tbody>
                {report.perCase.map((c, i) => (
                  <tr key={i}><td className={CELL}>{c.entity}</td><td className={CELL}>{c.said}</td><td className={CELL}>{c.decision}</td><td className={CELL}>{c.top.join(", ")}</td><td className={CELL}>{c.ok ? "yes" : "no"}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
