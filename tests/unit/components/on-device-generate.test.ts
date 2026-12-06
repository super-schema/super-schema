import { describe, expect, it } from "vitest";
import { generateEntityOnDevice } from "@/components/custom/EntityCreationWizard/on-device-generate";
import { loadEmbedderFromDisk } from "@/lib/ai/embed/load-node";
import { buildEnterpriseTaxonomy } from "@/lib/ai/taxonomy/enterprise";
import type { TaxonomyPack } from "@/lib/ai/taxonomy/types";
import { PACK, fakeEngine } from "../lib/ai/pipeline/fixtures";
import { DICTIONARY, LIBRARIES } from "../lib/ai/taxonomy/enterprise-fixture";

const ENTERPRISE_PACK: TaxonomyPack = { ...PACK, enterprise: buildEnterpriseTaxonomy(LIBRARIES, DICTIONARY) };
const json = (v: unknown) => JSON.stringify(v);

/** A model that names the entity "Customer" and adds `fields`; the trim task keeps Email Address; the concepts task proposes a nickname. */
const customerModel = (fields: string[]) =>
  fakeEngine((task) => {
    if (task === "intent") return json({ intents: fields.length ? ["nameEntity", "addFields"] : ["nameEntity"] });
    if (task === "ops") return json({ ops: [{ op: "setEntityName", name: "Customer" }, ...fields.map((name) => ({ op: "addField", name, type: "string" }))] });
    if (task === "trim") return json({ fields: ["Email Address"] });
    if (task === "concepts") return json({ fields: [{ name: "nickname", type: "string" }] });
    return json({ match: null, type: "string" });
  });

const deps = (pack: TaxonomyPack, engine: ReturnType<typeof fakeEngine>["engine"] | null, embedder: "ok" | "fail" = "ok") => ({
  fetchPack: async () => pack,
  createEngine: async () => {
    if (!engine) throw new Error("Gemini Nano is not available (unavailable)");
    return engine;
  },
  loadEmbedder: embedder === "ok" ? loadEmbedderFromDisk : async () => Promise.reject(new Error("no assets")),
});

describe("generateEntityOnDevice", () => {
  it("gives the draft when the description names fields, and disposes the engine", async () => {
    const model = customerModel(["nickname"]);
    const out = await generateEntityOnDevice("a customer with a nickname", "d1", deps(ENTERPRISE_PACK, model.engine));
    expect(out.kind).toBe("draft");
    expect(model.dispose).toHaveBeenCalled();
  });

  it("offers a choice when no fields are named, enterprise by default, and keeps the engine until dispose", async () => {
    const model = customerModel([]);
    const out = await generateEntityOnDevice("create a customer entity", "d1", deps(ENTERPRISE_PACK, model.engine));
    if (out.kind !== "choose") throw new Error(`expected choose, got ${out.kind}`);
    expect(out.entityName).toBe("Customer");
    expect(out.proposer.modes).toEqual({ enterprise: { ok: true }, ai: { ok: true } });
    expect(out.proposer.defaultMode).toBe("enterprise");
    expect(model.dispose).not.toHaveBeenCalled();
    const fromEnterprise = await out.proposer.propose("enterprise");
    expect(fromEnterprise.fields.map((f) => f.name)).toEqual(["emailAddress"]);
    const fromAi = await out.proposer.propose("ai");
    expect(fromAi.fields.map((f) => f.name)).toEqual(["nickname"]);
    out.proposer.dispose();
    expect(model.dispose).toHaveBeenCalled();
    await expect(out.proposer.propose("ai")).rejects.toThrow();
  });

  it("defaults to AI suggestions when the tenant has no enterprise model", async () => {
    const out = await generateEntityOnDevice("create a customer entity", "d1", deps(PACK, customerModel([]).engine));
    if (out.kind !== "choose") throw new Error(`expected choose, got ${out.kind}`);
    expect(out.proposer.modes.enterprise).toEqual({ ok: false, reason: "No enterprise model" });
    expect(out.proposer.defaultMode).toBe("ai");
    out.proposer.dispose();
  });

  it("says enterprise search is unavailable when the embedder fails", async () => {
    const out = await generateEntityOnDevice("create a customer entity", "d1", deps(ENTERPRISE_PACK, customerModel([]).engine, "fail"));
    if (out.kind !== "choose") throw new Error(`expected choose, got ${out.kind}`);
    expect(out.proposer.modes.enterprise).toEqual({ ok: false, reason: "Enterprise search unavailable" });
    out.proposer.dispose();
  });

  it("is an error naming both reasons when neither mode can run", async () => {
    const out = await generateEntityOnDevice("zzz qqq", "d1", deps(PACK, null));
    expect(out).toEqual({
      kind: "error",
      message: 'The on-device model did not produce any fields (No enterprise model; On-device model unavailable). Try naming the fields, e.g. "a customer with name, email and loyalty tier".',
    });
  });

  it("offers enterprise only, without a model, when an enterprise entity is close", async () => {
    const out = await generateEntityOnDevice("customer", "d1", deps(ENTERPRISE_PACK, null));
    if (out.kind !== "choose") throw new Error(`expected choose, got ${out.kind}`);
    expect(out.proposer.modes).toEqual({ enterprise: { ok: true }, ai: { ok: false, reason: "On-device model unavailable" } });
    expect((await out.proposer.propose("enterprise")).fields.length).toBeGreaterThan(0);
    out.proposer.dispose();
  });
});
