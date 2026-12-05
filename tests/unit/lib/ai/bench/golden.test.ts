import { describe, expect, it } from "vitest";
import createCases from "@/lib/ai/bench/golden-create.json";
import editCases from "@/lib/ai/bench/golden-edit.json";
import type { GoldenCase } from "@/lib/ai/bench/types";
import { TASK_SPECS } from "@/lib/ai/pipeline/prompts";
import { SUPPORTED_TYPES } from "@/lib/ai/vocabulary";
import { EntityOpSchema } from "@/lib/ai/edit/entity-ops";

const exampleInputs = Object.values(TASK_SPECS).flatMap((s) => s.examples.map((e) => e.input.toLowerCase()));
const phraseOf = (input: string): string => (input.split("Phrase: ")[1] ?? input).toLowerCase();
const examplePhrases = new Set(exampleInputs.map(phraseOf));

const GOLDEN_CASES = [...createCases, ...editCases] as GoldenCase[];

describe("golden set", () => {
  const creates = GOLDEN_CASES.filter((c) => c.kind === "create");
  const edits = GOLDEN_CASES.filter((c) => c.kind === "edit");

  it("is big enough and has unique ids", () => {
    expect(GOLDEN_CASES.length).toBeGreaterThanOrEqual(40);
    expect(creates.length).toBeGreaterThanOrEqual(20);
    expect(edits.length).toBeGreaterThanOrEqual(20);
    expect(new Set(GOLDEN_CASES.map((c) => c.id)).size).toBe(GOLDEN_CASES.length);
  });

  it("uses only supported types, valid ops and no prompt example", () => {
    for (const c of GOLDEN_CASES) {
      const phrases = c.kind === "create" ? c.phrases : c.steps.map((s) => s.phrase);
      for (const p of phrases) {
        expect(exampleInputs.some((i) => i.includes(p.toLowerCase())) || examplePhrases.has(p.toLowerCase()), `${c.id}: "${p}" is a prompt example`).toBe(false);
      }
      if (c.kind === "create") {
        expect(c.expect.fields.length, c.id).toBeGreaterThan(0);
        for (const f of c.expect.fields) expect(SUPPORTED_TYPES as readonly string[], `${c.id}.${f.name}`).toContain(f.type);
      } else {
        for (const s of c.steps) for (const op of s.ops) expect(EntityOpSchema.safeParse(op).success, `${c.id}: ${JSON.stringify(op)}`).toBe(true);
      }
    }
  });

  it("covers every op kind and the no-op case", () => {
    const kinds = new Set(edits.flatMap((c) => (c.kind === "edit" ? c.steps.flatMap((s) => s.ops.map((o) => o.op)) : [])));
    for (const k of ["setEntityName", "setEntityDescription", "addField", "renameField", "setType", "setRequired", "setDescription", "setClassification", "removeField"]) expect(kinds).toContain(k);
    const noOps = edits.flatMap((c) => (c.kind === "edit" ? c.steps.filter((s) => s.ops.length === 0) : []));
    expect(noOps.length).toBeGreaterThanOrEqual(3);
  });
});
