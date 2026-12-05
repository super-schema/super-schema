import { beforeAll, describe, expect, it, vi } from "vitest";
import { loadEmbedderFromDisk } from "@/lib/ai/embed/load-node";
import type { EntityDraft, EntityOp } from "@/lib/ai/edit/entity-ops";
import { enrichOps, spokenName, statedType, type EnterpriseOptions } from "@/lib/ai/pipeline/enrich";
import { buildEnterpriseTaxonomy, createEnterpriseIndex, retrieveFields, type EnterpriseIndex } from "@/lib/ai/taxonomy/enterprise";
import type { SupportedType } from "@/lib/ai/vocabulary";
import { DICTIONARY, LIBRARIES } from "../taxonomy/enterprise-fixture";

let index: EnterpriseIndex;
beforeAll(async () => { index = createEnterpriseIndex(buildEnterpriseTaxonomy(LIBRARIES, DICTIONARY), await loadEmbedderFromDisk()); });

const draft = (name: string | null, fields: string[] = []): EntityDraft => ({ name, description: null, fields: fields.map((f) => ({ name: f, type: "string", required: false })) });
const add = (name: string, type: SupportedType = "string"): EntityOp => ({ op: "addField", name, type });
/** Thresholds that make `spoken` exactly strong (single), pair or unsure in the fixture, whatever its absolute scores. */
const around = (spoken: string, entity: string | null) => {
  const [a, b] = retrieveFields(index, spoken, entity);
  return { a, b, single: { strong: (a.score + b.score) / 2, low: 0 }, pair: { strong: b.score - 0.001, gap: a.score - b.score + 0.001, low: 0 }, unsure: { strong: a.score + 0.01, low: 0 } };
};
const opts = (thresholds: EnterpriseOptions["thresholds"], llmPick = false): EnterpriseOptions => ({ index, llmPick, thresholds });

describe("spokenName and statedType", () => {
  it("reads camelCase as words", () => {
    expect(spokenName("firstName")).toBe("first name");
    expect(spokenName("device_kind")).toBe("device kind");
  });
  it("is true only when the phrase names the op's type", () => {
    expect(statedType("add amount as integer", { op: "addField", name: "amount", type: "integer" })).toBe(true);
    expect(statedType("add amount, a number", { op: "addField", name: "amount", type: "decimal" })).toBe(true);
    expect(statedType("add amount", { op: "addField", name: "amount", type: "decimal" })).toBe(false);
    expect(statedType("add count as text", { op: "addField", name: "count", type: "integer" })).toBe(false);
    expect(statedType("add date of birth", { op: "addField", name: "dateOfBirth", type: "date" })).toBe(false);
  });
});

describe("enrichOps", () => {
  it("keeps the person's name and takes type, classification and dictionary link from a strong match", async () => {
    const t = around("email", "customer");
    expect(t.a.concept.name).toBe("Email Address");
    const [op] = await enrichOps([add("email", "boolean")], "add email", draft("Customer"), opts(t.single), null);
    expect(op).toEqual({ op: "addField", name: "email", type: "string", classification: "PII", dictionaryEntryName: "Email Address" });
  });

  it("keeps a stated type but still applies classification and the link", async () => {
    const t = around("email", "customer");
    const [op] = await enrichOps([add("email", "boolean")], "add email as boolean", draft("Customer"), opts(t.single), null);
    expect(op).toMatchObject({ type: "boolean", classification: "PII", dictionaryEntryName: "Email Address" });
  });

  it("adds both fields of a pair, named after them, and skips one the draft already has", async () => {
    const t = around("device kind", "device");
    const ops = await enrichOps([add("deviceKind")], "add device kind", draft("Device"), opts(t.pair), null);
    expect(ops.map((o) => o.op === "addField" && o.name).sort()).toEqual(["deviceKindCode", "deviceKindName"]);
    const again = await enrichOps([add("deviceKind")], "add device kind", draft("Device", ["deviceKindCode"]), opts(t.pair), null);
    expect(again.map((o) => o.op === "addField" && o.name)).toEqual(["deviceKindName"]);
  });

  it("keeps the person's field, with the top match, when both enterprise fields of a pair already exist, and never duplicates", async () => {
    const t = around("device kind", "device");
    const both = await enrichOps([add("deviceKind")], "add device kind", draft("Device", ["deviceKindCode", "deviceKindName"]), opts(t.pair), null);
    expect(both).toEqual([{ op: "addField", name: "deviceKind", type: t.a.concept.type }]);
    const sameAdds = await enrichOps([add("deviceKind"), add("deviceKindCode")], "add device kind and device kind code", draft("Device"), opts(t.pair), null);
    const names = sameAdds.map((o) => o.op === "addField" && o.name);
    expect(names.filter((n) => n === "deviceKindCode")).toHaveLength(1);
  });

  it("keeps the field's type when the match has no AI type", async () => {
    const tax = buildEnterpriseTaxonomy([], [{ name: "Email Address", type: "MoneyScalar", classification: "PII" }]);
    const custom = createEnterpriseIndex(tax, index.embedder);
    const [op] = await enrichOps([add("emailAddress", "decimal")], "add email address", draft(null), { index: custom, llmPick: false, thresholds: { strong: 0.5, low: 0 } }, null);
    expect(op).toMatchObject({ type: "decimal", classification: "PII", dictionaryEntryName: "Email Address" });
  });

  it("asks the model when unsure: a picked candidate is applied, null keeps the field with the model's type", async () => {
    const t = around("email", "customer");
    const pick = vi.fn().mockResolvedValueOnce(JSON.stringify({ match: "Email Address", type: "string" })).mockResolvedValueOnce(JSON.stringify({ match: null, type: "integer" }));
    const [picked] = await enrichOps([add("email")], "add email", draft("Customer"), opts(t.unsure, true), pick);
    expect(picked).toMatchObject({ name: "email", dictionaryEntryName: "Email Address", classification: "PII" });
    expect(pick.mock.calls[0][0]).toContain("Field: email");
    const [kept] = await enrichOps([add("email")], "add email", draft("Customer"), opts(t.unsure, true), pick);
    expect(kept).toEqual({ op: "addField", name: "email", type: "integer" });
  });

  it("leaves unsure fields alone without the model pick, and ignores an answer naming no candidate", async () => {
    const t = around("email", "customer");
    expect(await enrichOps([add("email")], "add email", draft("Customer"), opts(t.unsure, false), vi.fn())).toEqual([add("email")]);
    const pick = vi.fn().mockResolvedValue(JSON.stringify({ match: "Made Up", type: "nonsense" }));
    expect(await enrichOps([add("email")], "add email", draft("Customer"), opts(t.unsure, true), pick)).toEqual([add("email")]);
  });

  it("passes other ops through and uses the entity named in the same phrase", async () => {
    const t = around("email", "customer profile");
    const ops: EntityOp[] = [{ op: "setEntityName", name: "Customer Profile" }, add("email")];
    const out = await enrichOps(ops, "customer profile with email", draft(null), opts(t.single), null);
    expect(out[0]).toEqual(ops[0]);
    expect(out[1]).toMatchObject({ dictionaryEntryName: "Email Address" });
  });
});

describe("runPhrase with an enterprise index", () => {
  it("matches the fields the model added and leaves a run without an index unchanged", async () => {
    const { runPhrase } = await import("@/lib/ai/pipeline/run-phrase");
    const { DEFAULT_STRATEGY } = await import("@/lib/ai/pipeline/strategy");
    const { PACK, fakeEngine } = await import("./fixtures");
    const answer = (task: string) => (task === "intent" ? JSON.stringify({ intents: ["addFields"] }) : JSON.stringify({ ops: [{ op: "addField", name: "email", type: "string" }] }));
    const t = around("email", "customer");
    const base = { phrase: "add email", draft: draft("Customer"), pack: PACK, strategy: DEFAULT_STRATEGY };
    const res = await runPhrase({ ...base, engine: fakeEngine(answer).engine, enterprise: opts(t.single) });
    expect(res.ops).toEqual([{ op: "addField", name: "email", type: "string", classification: "PII", dictionaryEntryName: "Email Address" }]);
    const plain = await runPhrase({ ...base, engine: fakeEngine(answer).engine });
    expect(plain.ops).toEqual([{ op: "addField", name: "email", type: "string" }]);
  });
});
