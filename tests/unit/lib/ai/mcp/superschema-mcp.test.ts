import { beforeAll, describe, expect, it, vi } from "vitest";
import { loadEmbedderFromDisk } from "@/lib/ai/embed/load-node";
import { createSuperSchemaMcp, MCP_OPERATIONS } from "@/lib/ai/mcp/superschema-mcp";
import { buildEnterpriseTaxonomy, createEnterpriseIndex, type EnterpriseIndex } from "@/lib/ai/taxonomy/enterprise";
import { PACK } from "../pipeline/fixtures";
import { DICTIONARY, LIBRARIES } from "../taxonomy/enterprise-fixture";

let index: EnterpriseIndex;
beforeAll(async () => { index = createEnterpriseIndex(buildEnterpriseTaxonomy(LIBRARIES, DICTIONARY), await loadEmbedderFromDisk()); });

describe("Super Schema MCP", () => {
  it("searches enterprise fields with usage, and traces the call", () => {
    const mcp = createSuperSchemaMcp({ pack: PACK, enterprise: { index, llmPick: false } });
    const [top] = mcp.enterpriseSearchFields("given name", null);
    expect(top.concept.name).toBe("Given Name");
    expect(top.usageCount).toBe(2);
    expect(mcp.trace.at(-1)?.op).toBe("enterprise.searchFields");
    expect(mcp.trace.at(-1)?.ms).toBeGreaterThanOrEqual(0);
  });

  it("finds entities, field usage and dictionary entries", () => {
    const mcp = createSuperSchemaMcp({ pack: PACK, enterprise: { index, llmPick: false } });
    expect(mcp.enterpriseSearchEntities("customer")[0].name).toBe("Customer Profile");
    expect(mcp.enterpriseFieldUsage("Given Name")?.usageCount).toBe(2);
    expect(mcp.dictionaryLookup("loyaltyTier")?.type).toBe("enum");
    expect(mcp.dictionaryLookup("nope")).toBeNull();
    expect(mcp.typesAllowed().types).toEqual(PACK.preferredTypes);
    expect(mcp.trace.map((t) => t.op)).toEqual(["enterprise.searchEntities", "enterprise.fieldUsage", "dictionary.lookup", "dictionary.lookup", "types.allowed"]);
  });

  it("returns no fields and no entities without an enterprise index", () => {
    const mcp = createSuperSchemaMcp({ pack: PACK });
    expect(mcp.enterpriseSearchFields("email", null)).toEqual([]);
    expect(mcp.enterpriseSearchEntities("customer")).toEqual([]);
    expect(mcp.enterpriseFieldUsage("Email Address")).toBeNull();
    expect(mcp.enterpriseDecideField("email", null, {})).toEqual({ kind: "none" });
  });

  it("modelChoose calls the injected model and traces it; without one it throws", async () => {
    const choose = vi.fn(async () => '{"ok":true}');
    const mcp = createSuperSchemaMcp({ pack: PACK, choose });
    expect(mcp.canChoose).toBe(true);
    await expect(mcp.modelChoose("match", "input", {})).resolves.toBe('{"ok":true}');
    expect(choose).toHaveBeenCalledWith("match", "input", {});
    expect(mcp.trace.at(-1)?.op).toBe("model.choose");
    const none = createSuperSchemaMcp({ pack: PACK, choose: null });
    expect(none.canChoose).toBe(false);
    await expect(none.modelChoose("match", "x", {})).rejects.toThrow("No model");
  });

  it("applies ops through entity.applyOps", () => {
    const mcp = createSuperSchemaMcp({ pack: PACK });
    const r = mcp.entityApplyOps({ name: "C", description: null, fields: [] }, [{ op: "addField", name: "email", type: "string" }]);
    expect(r.draft.fields.map((f) => f.name)).toEqual(["email"]);
    expect(mcp.entityGet(r.draft).summary).toBe("C: email string");
  });

  it("MCP_OPERATIONS names every operation", () => {
    expect(Object.keys(MCP_OPERATIONS).sort()).toEqual([
      "dictionary.lookup", "enterprise.decideField", "enterprise.fieldUsage", "enterprise.searchEntities", "enterprise.searchFields",
      "entity.applyOps", "entity.get", "model.choose", "taxonomy.candidates", "types.allowed",
    ]);
  });
});
