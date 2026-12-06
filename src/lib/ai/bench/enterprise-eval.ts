/**
 * Scores enterprise field matching on an eval set the admin uploads (tenant data never lives in the repo). Retrieval and the decision only:
 * an unsure case is the one the model's match task would get, counted in `llmRate`. Pure and browser-safe.
 */
import { decideField, type FieldDecision, type MatchThresholds } from "@/lib/ai/taxonomy/decide";
import { retrieveFields, type EnterpriseIndex } from "@/lib/ai/taxonomy/enterprise";

export interface EnterpriseEvalCase {
  /** The entity being built, as the person names it. */
  entity: string;
  /** The field as the person says it. */
  said: string;
  /** Acceptable enterprise field names; empty when the field is not in the enterprise model. */
  expect: string[];
  /** The expected type in the AI vocabulary (optional). */
  type?: string;
}

export interface EnterpriseEvalReport {
  /** In-model cases decided strong or pair with an acceptable field. */
  fieldRight: number;
  /** Out-of-model cases not given a strong or pair match. */
  noneRight: number;
  /** Decided cases with a `type` whose matched type equals it; null when no decided case has a `type`. */
  typeRight: number | null;
  /** Cases left to the model's match task. */
  llmRate: number;
  perCase: { said: string; entity: string; decision: FieldDecision["kind"]; top: string[]; ok: boolean }[];
}

/** The uploaded JSON as eval cases; throws an error a person can act on. */
export function parseEnterpriseEval(json: unknown): EnterpriseEvalCase[] {
  if (!Array.isArray(json)) throw new Error('The eval set must be a JSON array of {"entity", "said", "expect": [...], "type"?} objects.');
  return json.map((item, i) => {
    const c = item as Partial<EnterpriseEvalCase> | null;
    if (!c || typeof c.entity !== "string" || typeof c.said !== "string" || !Array.isArray(c.expect) || c.expect.some((e) => typeof e !== "string")) {
      throw new Error(`Case ${i + 1} needs "entity" and "said" strings and an "expect" list of enterprise field names.`);
    }
    return { entity: c.entity, said: c.said, expect: c.expect, ...(typeof c.type === "string" ? { type: c.type } : {}) };
  });
}

const fold = (name: string): string => name.replace(/ (Encrypt|Hashed)$/, "");
const share = (hits: number, total: number): number => (total === 0 ? 0 : hits / total);

export function scoreEnterpriseEval(cases: readonly EnterpriseEvalCase[], index: EnterpriseIndex, opts: { thresholds?: Partial<MatchThresholds>; usage?: boolean } = {}): EnterpriseEvalReport {
  let inModel = 0, fieldHits = 0, outModel = 0, noneHits = 0, typed = 0, typeHits = 0, unsure = 0;
  const perCase = cases.map((c) => {
    const decision = decideField(index, c.said, c.entity, { thresholds: opts.thresholds, usage: opts.usage });
    const chosen = decision.kind === "strong" ? [decision.concept] : decision.kind === "pair" ? decision.concepts : [];
    const expected = new Set(c.expect.map(fold));
    let ok: boolean;
    if (decision.kind === "unsure") unsure += 1;
    if (expected.size > 0) {
      inModel += 1;
      ok = chosen.some((concept) => expected.has(concept.name));
      if (ok) fieldHits += 1;
    } else {
      outModel += 1;
      ok = chosen.length === 0;
      if (ok) noneHits += 1;
    }
    if (c.type && chosen.length > 0) {
      typed += 1;
      if (chosen[0].type === c.type) typeHits += 1;
    }
    return { said: c.said, entity: c.entity, decision: decision.kind, top: retrieveFields(index, c.said, c.entity, 3).map((r) => r.concept.name), ok };
  });
  return { fieldRight: share(fieldHits, inModel), noneRight: share(noneHits, outModel), typeRight: typed === 0 ? null : share(typeHits, typed), llmRate: share(unsure, cases.length), perCase };
}
