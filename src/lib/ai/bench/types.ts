import type { EntityDraft, EntityOp } from "@/lib/ai/edit/entity-ops";
import type { Strategy } from "@/lib/ai/pipeline/strategy";

export interface CreateCase {
  id: string;
  kind: "create";
  phrases: string[];
  expect: { entityName: string; fields: { name: string; type: string; accept?: string[] }[] };
}

export interface EditCase {
  id: string;
  kind: "edit";
  start: EntityDraft;
  steps: { phrase: string; ops: EntityOp[] }[];
}

export type GoldenCase = CreateCase | EditCase;

export interface Metrics {
  opExactMatch: number;
  fieldF1: number;
  typeAccuracy: number;
  preferredTypeCompliance: number;
  taxonomyReuse: number;
  repairRate: number;
  needsLookRate: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  warmupMs: number;
  phrases: number;
}

export interface CaseScore {
  caseId: string;
  kind: "create" | "edit";
  opMatches: number;
  opSteps: number;
  fieldTp: number;
  fieldFp: number;
  fieldFn: number;
  typeHits: number;
  typeTotal: number;
  typesProduced: number;
  typesCompliant: number;
  reusedNames: number;
  producedNames: number;
  repairs: number;
  needsLook: number;
  latenciesMs: number[];
}

export interface GateResult { pass: boolean; failures: string[] }

export interface BenchReport {
  startedAt: string;
  userAgent: string;
  engine: string;
  /** Set when the run used part of the golden set ("Phrases to run" lowered); the gate on a subset is indicative only. */
  subset?: { cases: number; totalCases: number };
  results: { strategy: Strategy; metrics: Metrics; gate: GateResult; cases: CaseScore[] }[];
}
