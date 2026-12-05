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

describe("batched pick for unsure fields", () => {
  it("lists unsure fields with their top candidates and applies valid picks only", async () => {
    const { planSuggestedFields, buildPickPrompt, applyPicks, PICK_CANDIDATES } = await import("@/lib/ai/taxonomy/suggestions");
    const fields = [{ name: "email", type: "string", confidence: 0.9 }, { name: "nickname", type: "string", confidence: 0.6 }];
    const plan = planSuggestedFields(fields, index, "Customer Profile", { strong: 99, low: -1 });
    expect(plan.unsure.map((u) => u.field)).toEqual(["email", "nickname"]);
    expect(plan.unsure[0].candidates).toHaveLength(PICK_CANDIDATES);
    expect(plan.unsure[0].candidates[0].name).toBe("Email Address");

    const prompt = buildPickPrompt("Customer Profile", plan.unsure);
    expect(prompt).toContain("Entity: Customer Profile");
    expect(prompt).toContain("- email (string): Email Address (string);");
    expect(prompt).toContain('{"picks":[{"field":"<field>","match":<candidate name or null>}]}');

    const answer = JSON.stringify({ picks: [{ field: "email", match: "Email Address" }, { field: "nickname", match: "Made Up Field" }] });
    const out = applyPicks(plan.fields, plan.unsure, answer);
    expect(out[0]).toMatchObject({ name: "email", classification: "PII", dictionaryEntryName: "Email Address" });
    expect(out[1]).toEqual(fields[1]);
    expect(applyPicks(plan.fields, plan.unsure, "not json")).toEqual(plan.fields);
    expect(applyPicks(plan.fields, plan.unsure, JSON.stringify({ picks: [{ field: "email", match: null }] }))).toEqual(plan.fields);
  });
});

it("turns an enterprise name the provider copied verbatim into a field name", async () => {
  const { planSuggestedFields } = await import("@/lib/ai/taxonomy/suggestions");
  const plan = planSuggestedFields([{ name: "Postal Area Code", type: "string" }], index, "Postal Location");
  expect(plan.fields[0].name).toBe("postalAreaCode");
});

it("does not duplicate a field the provider already suggested when a pair expands", async () => {
  const { planSuggestedFields } = await import("@/lib/ai/taxonomy/suggestions");
  const [a, b] = retrieveFields(index, "device kind", "Device");
  const plan = planSuggestedFields([{ name: "deviceKindCode", type: "string" }, { name: "deviceKind", type: "string" }], index, "Device", { strong: b.score - 0.001, gap: a.score - b.score + 0.001, low: 0 });
  const names = plan.fields.map((f) => f.name);
  expect(names.filter((n) => n === "deviceKindCode")).toHaveLength(1);
  expect(names).toContain("deviceKindName");
});
