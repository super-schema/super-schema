import { beforeAll, describe, expect, it, vi } from "vitest";
import { loadEmbedderFromDisk } from "@/lib/ai/embed/load-node";
import { createSuperSchemaMcp, type ModelChoose } from "@/lib/ai/mcp/superschema-mcp";
import { nearestEnterpriseEntities, proposeFromAi, proposeFromEnterprise } from "@/lib/ai/pipeline/propose-fields";
import { buildEnterpriseTaxonomy, createEnterpriseIndex, retrieveFields, type EnterpriseIndex } from "@/lib/ai/taxonomy/enterprise";
import { DICTIONARY, LIBRARIES } from "../taxonomy/enterprise-fixture";
import { PACK } from "./fixtures";

let index: EnterpriseIndex;
beforeAll(async () => { index = createEnterpriseIndex(buildEnterpriseTaxonomy(LIBRARIES, DICTIONARY), await loadEmbedderFromDisk()); });

const mcpWith = (choose: ModelChoose | null, extra: { thresholds?: Record<string, number> } = {}) =>
  createSuperSchemaMcp({ pack: PACK, enterprise: { index, llmPick: true, ...extra }, choose });
const names = (fields: { name: string }[]) => fields.map((f) => f.name);

describe("proposeFromEnterprise", () => {
  it("proposes the nearest entity's fields, trimmed by the model, labelled with the entity", async () => {
    const choose = vi.fn<ModelChoose>().mockResolvedValue(JSON.stringify({ fields: ["Given Name", "Email Address"] }));
    const { draft, entities } = await proposeFromEnterprise(mcpWith(choose), { entityName: "Customer", description: "a customer", min: 2 });
    expect(entities).toEqual(["Customer Profile"]);
    expect(names(draft.fields)).toEqual(["givenName", "emailAddress"]);
    expect(draft.fields[1]).toMatchObject({ type: "string", classification: "PII", dictionaryEntryName: "Email Address", origin: { source: "enterprise", fromEntity: "Customer Profile", enterprise: { name: "Email Address", usageCount: 1 } } });
    expect(draft.name).toBe("Customer");
    expect(choose.mock.calls[0][0]).toBe("trim");
    expect(JSON.stringify(choose.mock.calls[0][2])).toContain("Time Profile Created MS");
  });

  it("without a model keeps the fields every kept entity shares", async () => {
    const { draft } = await proposeFromEnterprise(mcpWith(null), { entityName: "Customer", description: "a customer", min: 2 });
    expect(names(draft.fields)).toContain("emailAddress");
    expect(draft.fields.every((f) => f.origin?.fromEntity === "Customer Profile")).toBe(true);
  });

  it("lists a concept in several kept entities once, from the highest-scoring entity, and never duplicates a name", async () => {
    const kept = nearestEnterpriseEntities(mcpWith(null), { entityName: "customer location", description: "", min: 2 });
    expect(kept.map((e) => e.name).sort()).toEqual(["Customer Profile", "Postal Location"]);
    const { draft } = await proposeFromEnterprise(mcpWith(null), { entityName: "customer location", description: "", min: 2 });
    const given = draft.fields.filter((f) => f.name === "givenName");
    expect(given).toHaveLength(1);
    expect(given[0].origin?.fromEntity).toBe([...kept].sort((a, b) => b.score - a.score)[0].name);
    expect(new Set(names(draft.fields)).size).toBe(draft.fields.length);
  });

  it("uses the raw description when there is no entity name", async () => {
    const kept = nearestEnterpriseEntities(mcpWith(null), { entityName: null, description: "customer profile", min: 0.5 });
    expect(kept[0]?.name).toBe("Customer Profile");
    const { draft } = await proposeFromEnterprise(mcpWith(null), { entityName: null, description: "customer profile", min: 0.5 });
    expect(draft.name).toBeNull();
    expect(draft.fields.length).toBeGreaterThan(0);
  });

  it("gives an empty proposal when no entity is close", async () => {
    const { draft, entities } = await proposeFromEnterprise(mcpWith(null), { entityName: null, description: "zebra", min: 2 });
    expect(entities).toEqual([]);
    expect(draft.fields).toEqual([]);
  });

  it("cuts the candidates to the cap before the model trims", async () => {
    const choose = vi.fn<ModelChoose>().mockResolvedValue(JSON.stringify({ fields: [] }));
    await proposeFromEnterprise(mcpWith(choose), { entityName: "Customer", description: "", min: 2, cap: 2 });
    const schema = choose.mock.calls[0][2] as { properties: { fields: { items: { enum: string[] } } } };
    expect(schema.properties.fields.items.enum).toHaveLength(2);
  });
});

describe("proposeFromEnterprise labels", () => {
  it("names the highest-scoring kept entity, not the first lexical one", async () => {
    const lib = { name: "L", entities: [
      { name: "Customer Tax Fee", fields: [{ name: "Given Name", type: "string" }] },
      { name: "Customer Accounts", fields: [{ name: "Given Name", type: "string" }, { name: "Email Address", type: "string" }] },
    ] };
    const idx = createEnterpriseIndex(buildEnterpriseTaxonomy([lib], []), index.embedder);
    const mcp = createSuperSchemaMcp({ pack: PACK, enterprise: { index: idx, llmPick: false }, choose: null });
    const kept = nearestEnterpriseEntities(mcp, { entityName: "customer", description: "", min: 2 });
    const best = [...kept].sort((a, b) => b.score - a.score)[0].name;
    expect(kept[0].name).not.toBe(best); // lexical order differs from score order in this fixture
    const { draft } = await proposeFromEnterprise(mcp, { entityName: "customer", description: "", min: 2 });
    expect(draft.fields.find((f) => f.name === "givenName")?.origin?.fromEntity).toBe(best);
  });
});

describe("proposeFromAi", () => {
  it("grounds model concepts in the enterprise model", async () => {
    const [a, b] = retrieveFields(index, "email", null);
    const choose = vi.fn<ModelChoose>().mockResolvedValue(JSON.stringify({ fields: [{ name: "email", type: "boolean" }, { name: "favorite color", type: "string" }] }));
    const draft = await proposeFromAi(mcpWith(choose, { thresholds: { strong: (a.score + b.score) / 2, low: a.score } }), { entityName: "Customer", description: "a customer" });
    expect(choose.mock.calls[0][0]).toBe("concepts");
    expect(names(draft.fields)).toEqual(["email", "favoriteColor"]);
    expect(draft.fields[0]).toMatchObject({ type: "string", dictionaryEntryName: "Email Address", origin: { source: "enterprise" } });
    expect(draft.fields[1].origin).toEqual({ source: "ai" });
  });

  it("throws without a model", async () => {
    await expect(proposeFromAi(mcpWith(null), { entityName: "Customer", description: "a customer" })).rejects.toThrow("No model");
  });
});
