import { describe, expect, it } from "vitest";
import { runPhrase } from "@/lib/ai/pipeline/run-phrase";
import { DEFAULT_STRATEGY, BENCH_STRATEGIES } from "@/lib/ai/pipeline/strategy";
import { TASK_SPECS } from "@/lib/ai/pipeline/prompts";
import { opsSchema } from "@/lib/ai/pipeline/schemas";
import { DRAFT, PACK, fakeEngine } from "./fixtures";

const ops = (...o: unknown[]) => JSON.stringify({ ops: o });

describe("runPhrase", () => {
  it("answers a rule hit without calling the engine", async () => {
    const { engine, calls, created } = fakeEngine(() => "{}");
    const r = await runPhrase({ phrase: "make email required", draft: DRAFT, pack: PACK, engine, strategy: DEFAULT_STRATEGY });
    expect(r.via).toBe("rules");
    expect(r.ops).toEqual([{ op: "setRequired", field: "email", required: true }]);
    expect(calls).toHaveLength(0);
    expect(created).toHaveLength(0);
  });

  it("reports a rule command", async () => {
    const r = await runPhrase({ phrase: "apply", draft: DRAFT, pack: PACK, engine: null, strategy: DEFAULT_STRATEGY });
    expect(r.command).toBe("apply");
    expect(r.ops).toEqual([]);
  });

  it("repairs an invalid type once", async () => {
    const { engine, calls } = fakeEngine((task) => {
      if (task === "intent") return JSON.stringify({ intents: ["addFields"] });
      if (task === "ops") return ops({ op: "addField", name: "loyaltyTier", type: "varchar" });
      return ops({ op: "addField", name: "loyaltyTier", type: "string" });
    });
    const r = await runPhrase({ phrase: "add loyalty tier", draft: DRAFT, pack: PACK, engine, strategy: DEFAULT_STRATEGY });
    expect(r.ops).toEqual([{ op: "addField", name: "loyaltyTier", type: "string" }]);
    expect(r.repairs).toBe(1);
    expect(r.rawTypes).toEqual(["varchar", "string"]);
    expect(r.via).toBe("model");
    expect(calls.map((c) => c.task)).toEqual(["intent", "ops", "repair"]);
    expect(calls[1].input).toContain("loyaltyTier");
    expect(calls[1].input).toContain("Customer: email string");
  });

  it("sends an op on an unknown field to needsLook after one failed repair", async () => {
    const bad = ops({ op: "setType", field: "nonexistent", type: "integer" });
    const { engine, calls } = fakeEngine((task) => (task === "intent" ? JSON.stringify({ intents: ["setType"] }) : bad));
    const r = await runPhrase({ phrase: "set the widget to a whole number", draft: DRAFT, pack: PACK, engine, strategy: DEFAULT_STRATEGY });
    expect(r.ops).toEqual([]);
    expect(r.needsLook).toHaveLength(1);
    expect(r.needsLook[0].text).toBe("set the widget to a whole number");
    expect(r.repairs).toBe(1);
    expect(calls.filter((c) => c.task === "repair")).toHaveLength(1);
  });

  it("resolves a spoken field reference to the draft field name", async () => {
    const { engine } = fakeEngine((task) => (task === "intent" ? JSON.stringify({ intents: ["setType"] }) : ops({ op: "setType", field: "Emails", type: "string" })));
    const r = await runPhrase({ phrase: "emails hold text values", draft: DRAFT, pack: PACK, engine, strategy: DEFAULT_STRATEGY });
    expect(r.ops).toEqual([{ op: "setType", field: "email", type: "string" }]);
  });

  it("lets a later op use a field added earlier in the same phrase", async () => {
    const { engine } = fakeEngine((task) =>
      task === "intent" ? JSON.stringify({ intents: ["addFields", "setRequired"] }) : ops({ op: "addField", name: "nickname", type: "string" }, { op: "setRequired", field: "nickname", required: true }),
    );
    const r = await runPhrase({ phrase: "add a nickname and require it", draft: DRAFT, pack: PACK, engine, strategy: DEFAULT_STRATEGY });
    expect(r.ops).toHaveLength(2);
    expect(r.needsLook).toEqual([]);
  });

  it("returns via none with a hint when there is no engine and no rule", async () => {
    const r = await runPhrase({ phrase: "add loyalty tier", draft: DRAFT, pack: PACK, engine: null, strategy: DEFAULT_STRATEGY });
    expect(r.via).toBe("none");
    expect(r.needsLook).toEqual([{ text: "add loyalty tier", reason: "Needs Chrome's on-device AI" }]);
  });

  it("calls only the single task when not decomposed", async () => {
    const { engine, calls } = fakeEngine(() => ops({ op: "addField", name: "loyaltyTier", type: "enum" }));
    const strategy = BENCH_STRATEGIES.find((s) => s.id === "single-prompt")!;
    const r = await runPhrase({ phrase: "add loyalty tier", draft: DRAFT, pack: PACK, engine, strategy });
    expect(strategy.decomposed).toBe(false);
    expect(calls.map((c) => c.task)).toEqual(["single"]);
    expect(r.ops).toHaveLength(1);
  });

  it("skips rules when the strategy turns them off", async () => {
    const { engine, calls } = fakeEngine((task) => (task === "intent" ? JSON.stringify({ intents: ["setRequired"] }) : ops({ op: "setRequired", field: "email", required: true })));
    const strategy = BENCH_STRATEGIES.find((s) => s.id === "rules-off")!;
    const r = await runPhrase({ phrase: "make email required", draft: DRAFT, pack: PACK, engine, strategy });
    expect(r.via).toBe("model");
    expect(calls.length).toBeGreaterThan(0);
  });

  it("runs a type step per addField when typeStep is on", async () => {
    const { engine, calls } = fakeEngine((task) => {
      if (task === "intent") return JSON.stringify({ intents: ["addFields"] });
      if (task === "type") return JSON.stringify({ type: "decimal" });
      return ops({ op: "addField", name: "balance", type: "string" });
    });
    const strategy = BENCH_STRATEGIES.find((s) => s.id === "type-step")!;
    const r = await runPhrase({ phrase: "add balance", draft: DRAFT, pack: PACK, engine, strategy });
    expect(calls.map((c) => c.task)).toEqual(["intent", "ops", "type"]);
    expect(r.ops).toEqual([{ op: "addField", name: "balance", type: "decimal" }]);
  });

  it("treats a failing task as needsLook", async () => {
    const { engine } = fakeEngine(() => {
      throw Object.assign(new Error("full"), { name: "ContextOverflow" });
    });
    const r = await runPhrase({ phrase: "add loyalty tier", draft: DRAFT, pack: PACK, engine, strategy: DEFAULT_STRATEGY });
    expect(r.ops).toEqual([]);
    expect(r.needsLook).toHaveLength(1);
  });

  it("slices few-shot examples to the strategy and ships six per task", async () => {
    expect(Object.values(TASK_SPECS).every((s) => s.examples.length === 6)).toBe(true);
    expect(TASK_SPECS.match.examples.some((e) => e.output.includes('"lookup"'))).toBe(true);
    const { engine, created } = fakeEngine(() => ops());
    const strategy = BENCH_STRATEGIES.find((s) => s.id === "fewshot-0")!;
    await runPhrase({ phrase: "add loyalty tier", draft: DRAFT, pack: PACK, engine, strategy });
    expect(created.every((s) => s.examples.length === 0)).toBe(true);
  });

  it("constrains types and classifications in the ops schema", () => {
    const text = JSON.stringify(opsSchema(PACK));
    for (const t of PACK.preferredTypes) expect(text).toContain(`"${t}"`);
    expect(text).toContain('"PII"');
    expect(JSON.stringify(opsSchema(PACK, ["remove"]))).not.toContain("addField");
  });
});

describe("runPhrase trace", () => {
  it("returns a trace of the Super Schema operations it ran", async () => {
    const { loadEmbedderFromDisk } = await import("@/lib/ai/embed/load-node");
    const { buildEnterpriseTaxonomy, createEnterpriseIndex } = await import("@/lib/ai/taxonomy/enterprise");
    const { DICTIONARY, LIBRARIES } = await import("../taxonomy/enterprise-fixture");
    const index = createEnterpriseIndex(buildEnterpriseTaxonomy(LIBRARIES, DICTIONARY), await loadEmbedderFromDisk());
    const enterprise = { index, llmPick: false };
    const rules = await runPhrase({ phrase: "make email required", draft: DRAFT, pack: PACK, engine: null, strategy: DEFAULT_STRATEGY, enterprise });
    expect(rules.via).toBe("rules");
    expect(rules.trace.map((t) => t.op)).not.toContain("model.choose");
    const answer = (task: string) => (task === "intent" ? JSON.stringify({ intents: ["addFields"] }) : JSON.stringify({ ops: [{ op: "addField", name: "nickname", type: "string" }] }));
    const model = await runPhrase({ phrase: "we also keep what friends call them", draft: DRAFT, pack: PACK, engine: fakeEngine(answer).engine, strategy: DEFAULT_STRATEGY, enterprise });
    expect(model.via).toBe("model");
    expect(model.trace.map((t) => t.op)).toEqual(expect.arrayContaining(["model.choose", "taxonomy.candidates", "entity.applyOps", "enterprise.decideField"]));
  });
});
