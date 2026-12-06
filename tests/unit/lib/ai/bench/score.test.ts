import { describe, expect, it } from "vitest";
import { benchPack } from "@/lib/ai/bench/pack";
import { passesShipGate, scoreCase, summarize } from "@/lib/ai/bench/score";
import type { CreateCase, EditCase } from "@/lib/ai/bench/types";
import type { PhraseResult } from "@/lib/ai/pipeline/run-phrase";
import type { EntityDraft } from "@/lib/ai/edit/entity-ops";

const pack = benchPack();
const phrase = (over: Partial<PhraseResult> = {}): PhraseResult => ({ ops: [], needsLook: [], rawTypes: [], via: "model", repairs: 0, modelMs: 10, totalMs: 100, trace: [], ...over });
const draftOf = (...fields: [string, string][]): EntityDraft => ({ name: "Payment", description: null, fields: fields.map(([name, type]) => ({ name, type, required: false })) });

const create: CreateCase = {
  id: "c1",
  kind: "create",
  phrases: ["a payment with amount, currency, status and when it was processed"],
  expect: { entityName: "Payment", fields: [{ name: "amount", type: "decimal" }, { name: "currency", type: "string" }, { name: "status", type: "enum" }, { name: "processedAt", type: "timestamp", accept: ["paidAt"] }] },
};
const edit: EditCase = {
  id: "e1",
  kind: "edit",
  start: { name: "Payment", description: null, fields: [{ name: "amount", type: "decimal", required: false }] },
  steps: [
    { phrase: "add a currency", ops: [{ op: "addField", name: "currency", type: "string" }] },
    { phrase: "make it required", ops: [{ op: "setRequired", field: "currency", required: true }] },
  ],
};
const perfectCreate = draftOf(["amount", "decimal"], ["currency", "string"], ["status", "enum"], ["processedAt", "timestamp"]);
const perfectEdit = [phrase({ ops: [{ op: "addField", name: "Currency", type: "string" }] }), phrase({ ops: [{ op: "setRequired", field: "currency", required: true }] })];

describe("scoring", () => {
  it("scores perfect output as 1.0", () => {
    const m = summarize([scoreCase(create, { draft: perfectCreate, perPhrase: [phrase()] }, pack), scoreCase(edit, { draft: draftOf(), perPhrase: perfectEdit }, pack)], 5);
    expect(m).toMatchObject({ opExactMatch: 1, fieldF1: 1, typeAccuracy: 1, preferredTypeCompliance: 1, warmupMs: 5, phrases: 3 });
    expect(m.taxonomyReuse).toBe(1);
    expect(m.latencyP50Ms).toBe(100);
  });

  it("scores one wrong type of four as 0.75 accuracy", () => {
    const m = summarize([scoreCase(create, { draft: draftOf(["amount", "decimal"], ["currency", "string"], ["status", "string"], ["processedAt", "timestamp"]), perPhrase: [phrase()] }, pack)], 0);
    expect(m.typeAccuracy).toBe(0.75);
    expect(m.fieldF1).toBe(1);
  });

  it("penalizes missing and extra fields in F1 and ignores accept-less mismatches", () => {
    const s = scoreCase(create, { draft: draftOf(["amount", "decimal"], ["bogus", "string"]), perPhrase: [phrase()] }, pack);
    expect([s.fieldTp, s.fieldFp, s.fieldFn]).toEqual([1, 1, 3]);
  });

  it("compares edit ops as multisets, order-insensitively", () => {
    const multi: EditCase = { ...edit, steps: [{ phrase: "x", ops: [{ op: "addField", name: "a", type: "string" }, { op: "removeField", field: "amount" }] }] };
    const ok = scoreCase(multi, { draft: draftOf(), perPhrase: [phrase({ ops: [{ op: "removeField", field: "amount" }, { op: "addField", name: "a", type: "string" }] })] }, pack);
    const bad = scoreCase(multi, { draft: draftOf(), perPhrase: [phrase({ ops: [{ op: "removeField", field: "amount" }] })] }, pack);
    expect([ok.opMatches, bad.opMatches]).toEqual([1, 0]);
  });

  it("counts a no-op step as matched when nothing is produced", () => {
    const none: EditCase = { ...edit, steps: [{ phrase: "hmm", ops: [] }] };
    expect(scoreCase(none, { draft: draftOf(), perPhrase: [phrase()] }, pack).opMatches).toBe(1);
  });

  it("flags a produced varchar as non-compliant and fails the gate", () => {
    const s = scoreCase(create, { draft: draftOf(["amount", "varchar"]), perPhrase: [phrase()] }, pack);
    expect([s.typesProduced, s.typesCompliant]).toEqual([1, 0]);
    const m = summarize([s], 0);
    expect(m.preferredTypeCompliance).toBeLessThan(1);
    expect(passesShipGate({ ...m, opExactMatch: 1, typeAccuracy: 1, latencyP50Ms: 100 }).failures).toContain("preferredTypeCompliance");
  });

  it("fails the gate on p50 latency 1600", () => {
    const s = scoreCase(create, { draft: perfectCreate, perPhrase: [phrase({ totalMs: 1600 })] }, pack);
    const m = summarize([s, scoreCase(edit, { draft: draftOf(), perPhrase: perfectEdit.map((p) => ({ ...p, totalMs: 1600 })) }, pack)], 0);
    const gate = passesShipGate(m);
    expect(m.latencyP50Ms).toBe(1600);
    expect(gate.pass).toBe(false);
    expect(gate.failures).toEqual(["latencyP50Ms"]);
  });

  it("passes the gate on good metrics", () => {
    const m = summarize([scoreCase(create, { draft: perfectCreate, perPhrase: [phrase()] }, pack), scoreCase(edit, { draft: draftOf(), perPhrase: perfectEdit }, pack)], 0);
    expect(passesShipGate(m)).toEqual({ pass: true, failures: [] });
  });

  it("judges preferred-type compliance on the raw model types, not the repaired ones", () => {
    const repaired = [phrase({ ops: [{ op: "addField", name: "Currency", type: "string" }], rawTypes: ["varchar"], repairs: 1 }), perfectEdit[1]];
    const m = summarize([scoreCase(edit, { draft: draftOf(), perPhrase: repaired }, pack)], 0);
    expect(m.preferredTypeCompliance).toBe(0);
    expect(passesShipGate({ ...m, opExactMatch: 1, typeAccuracy: 1, latencyP50Ms: 1 }).failures).toContain("preferredTypeCompliance");
  });
});
