import { toFieldName, type EntityDraft, type EntityOp } from "@/lib/ai/edit/entity-ops";
import type { PhraseResult } from "@/lib/ai/pipeline/run-phrase";
import type { TaxonomyPack } from "@/lib/ai/taxonomy/types";
import { generateSlug } from "@/lib/slug";
import type { CaseScore, GateResult, GoldenCase, Metrics } from "./types";

export const SHIP_GATE = { opExactMatch: 0.85, typeAccuracy: 0.9, preferredTypeCompliance: 1, latencyP50Ms: 1500 } as const;

/** Slug with hyphens removed: the comparison key for field names. */
const key = (name: string): string => generateSlug(name).replace(/-/g, "");

/**
 * A comparable form of an op. Names are camelCased; free text (descriptions) is not compared since only its presence is decided by the phrase;
 * an entity name compares by its slug; `required: false` on addField is the default and dropped.
 */
function canonical(op: EntityOp): string {
  const c: Record<string, unknown> = { ...op };
  if ("name" in op) c.name = op.op === "setEntityName" ? key(op.name) : toFieldName(op.name);
  if ("field" in op) c.field = toFieldName(op.field);
  if ("to" in op) c.to = toFieldName(op.to);
  if ("text" in op) c.text = "";
  if (op.op === "addField") {
    delete c.description;
    if (op.required === false) delete c.required;
  }
  return JSON.stringify(Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b))));
}

const sameOps = (a: EntityOp[], b: EntityOp[]): boolean => {
  const x = a.map(canonical).sort();
  const y = b.map(canonical).sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

const typed = (ops: EntityOp[]): { field: string; type: string }[] =>
  ops.flatMap((o) => (o.op === "addField" ? [{ field: toFieldName(o.name), type: o.type }] : o.op === "setType" ? [{ field: toFieldName(o.field), type: o.type }] : []));

const packNames = (pack: TaxonomyPack): Set<string> => new Set([...pack.standards.flatMap((s) => s.fields), ...pack.dictionary].map((f) => key(f.name)));

export function scoreCase(c: GoldenCase, produced: { draft: EntityDraft; perPhrase: PhraseResult[] }, pack: TaxonomyPack): CaseScore {
  const score: CaseScore = {
    caseId: c.id, kind: c.kind, opMatches: 0, opSteps: 0, fieldTp: 0, fieldFp: 0, fieldFn: 0, typeHits: 0, typeTotal: 0,
    typesProduced: 0, typesCompliant: 0, reusedNames: 0, producedNames: 0,
    repairs: produced.perPhrase.reduce((n, p) => n + p.repairs, 0),
    needsLook: produced.perPhrase.filter((p) => p.needsLook.length > 0).length,
    latenciesMs: produced.perPhrase.map((p) => p.totalMs),
  };
  const known = packNames(pack);
  const producedTypes: string[] = [];
  const producedNames: string[] = [];

  if (c.kind === "create") {
    const unmatched = [...produced.draft.fields];
    for (const want of c.expect.fields) {
      const accepted = new Set([want.name, ...(want.accept ?? [])].map(key));
      const at = unmatched.findIndex((f) => accepted.has(key(f.name)));
      if (at < 0) {
        score.fieldFn += 1;
        continue;
      }
      score.fieldTp += 1;
      score.typeTotal += 1;
      if (unmatched[at].type === want.type) score.typeHits += 1;
      unmatched.splice(at, 1);
    }
    score.fieldFp = unmatched.length;
    for (const f of produced.draft.fields) {
      producedTypes.push(f.type);
      producedNames.push(f.name);
    }
  } else {
    c.steps.forEach((step, i) => {
      const got = produced.perPhrase[i]?.ops ?? [];
      score.opSteps += 1;
      if (sameOps(got, step.ops)) score.opMatches += 1;
      const gotTypes = typed(got);
      for (const want of typed(step.ops)) {
        score.typeTotal += 1;
        if (gotTypes.some((t) => t.field === want.field && t.type === want.type)) score.typeHits += 1;
      }
      for (const op of got) {
        if (op.op === "addField") producedNames.push(op.name);
        if (op.op === "addField" || op.op === "setType") producedTypes.push(op.type);
      }
    });
  }

  // Compliance is judged on what the model wrote before validation and repair; produced types (always valid by then) are the fallback.
  const rawTypes = produced.perPhrase.flatMap((p) => p.rawTypes);
  const judged = rawTypes.length > 0 ? rawTypes : producedTypes;
  score.typesProduced = judged.length;
  score.typesCompliant = judged.filter((t) => pack.preferredTypes.includes(t)).length;
  score.producedNames = producedNames.length;
  score.reusedNames = producedNames.filter((n) => known.has(key(n))).length;
  return score;
}

const ratio = (n: number, d: number, empty = 0): number => (d === 0 ? empty : n / d);

/** Nearest-rank percentile of `values` (unsorted). */
function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}

export function summarize(scores: CaseScore[], warmupMs: number): Metrics {
  const sum = (pick: (s: CaseScore) => number): number => scores.reduce((n, s) => n + pick(s), 0);
  const latencies = scores.flatMap((s) => s.latenciesMs);
  const tp = sum((s) => s.fieldTp);
  const fp = sum((s) => s.fieldFp);
  const fn = sum((s) => s.fieldFn);
  return {
    opExactMatch: ratio(sum((s) => s.opMatches), sum((s) => s.opSteps)),
    fieldF1: ratio(2 * tp, 2 * tp + fp + fn),
    typeAccuracy: ratio(sum((s) => s.typeHits), sum((s) => s.typeTotal)),
    preferredTypeCompliance: ratio(sum((s) => s.typesCompliant), sum((s) => s.typesProduced), 1),
    taxonomyReuse: ratio(sum((s) => s.reusedNames), sum((s) => s.producedNames)),
    repairRate: ratio(sum((s) => s.repairs), latencies.length),
    needsLookRate: ratio(sum((s) => s.needsLook), latencies.length),
    latencyP50Ms: percentile(latencies, 0.5),
    latencyP95Ms: percentile(latencies, 0.95),
    warmupMs,
    phrases: latencies.length,
  };
}

export function passesShipGate(m: Metrics): GateResult {
  const failures: string[] = [];
  if (m.opExactMatch < SHIP_GATE.opExactMatch) failures.push("opExactMatch");
  if (m.typeAccuracy < SHIP_GATE.typeAccuracy) failures.push("typeAccuracy");
  if (m.preferredTypeCompliance < SHIP_GATE.preferredTypeCompliance) failures.push("preferredTypeCompliance");
  if (!(m.latencyP50Ms < SHIP_GATE.latencyP50Ms)) failures.push("latencyP50Ms");
  return { pass: failures.length === 0, failures };
}
