import { beforeAll, describe, expect, it } from "vitest";
import { loadEmbedderFromDisk } from "@/lib/ai/embed/load-node";
import { buildEnterpriseTaxonomy, createEnterpriseIndex, retrieveFields, type EnterpriseIndex } from "@/lib/ai/taxonomy/enterprise";
import { enrichSuggestedFields, enterpriseContext } from "@/lib/ai/taxonomy/suggestions";
import { DICTIONARY, LIBRARIES } from "./enterprise-fixture";

let index: EnterpriseIndex;
beforeAll(async () => { index = createEnterpriseIndex(buildEnterpriseTaxonomy(LIBRARIES, DICTIONARY), await loadEmbedderFromDisk()); });

describe("enterpriseContext", () => {
  it("names the entity a description means, with its fields capped", () => {
    const ctx = enterpriseContext(index, "a customer profile with email and given name", 3)!;
    expect(ctx.entityName).toBe("Customer Profile");
    expect(ctx.fields).toHaveLength(3);
    expect(ctx.fields[0]).toEqual({ name: "Profile Key", type: "integer" });
  });
});

describe("enrichSuggestedFields", () => {
  it("fills a strong match, turns a pair into both fields and leaves the rest", () => {
    const [ea, eb] = retrieveFields(index, "email", "Customer Profile");
    const [da, db] = retrieveFields(index, "device kind", "Customer Profile");
    expect([da.concept.name, db.concept.name].sort()).toEqual(["Device Kind Code", "Device Kind Name"]);
    const strong = Math.min(ea.score, db.score) - 0.001;
    expect(eb.score).toBeLessThan(strong);
    const fields = [
      { name: "email", type: "boolean", confidence: 0.9 },
      { name: "deviceKind", type: "string", confidence: 0.7 },
      { name: "favoriteColor", type: "string", confidence: 0.5 },
    ];
    const [fc] = retrieveFields(index, "favorite color", "Customer Profile");
    expect(fc.score).toBeLessThan(strong);
    const out = enrichSuggestedFields(fields, index, "Customer Profile", { strong, gap: 1, low: 0 });
    expect(out[0]).toEqual({ name: "email", type: "string", confidence: 0.9, classification: "PII", dictionaryEntryName: "Email Address" });
    expect(out.slice(1, 3).map((f) => f.name).sort()).toEqual(["deviceKindCode", "deviceKindName"]);
    expect(out[3]).toEqual(fields[2]);
  });
});
