import { beforeAll, describe, expect, it } from "vitest";
import { loadEmbedderFromDisk } from "@/lib/ai/embed/load-node";
import { buildEnterpriseTaxonomy, conceptUsage, createEnterpriseIndex, mapEnterpriseType, matchEntities, retrieveFields, searchEntities, type EnterpriseIndex } from "@/lib/ai/taxonomy/enterprise";
import { DICTIONARY, LIBRARIES } from "./enterprise-fixture";

describe("mapEnterpriseType", () => {
  it.each([
    ["Time Profile Created MS", "numeric", "timestamp"],
    ["Is Verified", "string", "boolean"],
    ["Has Children", "string", "boolean"],
    ["Birth Date Value", "string", "date"],
    ["Start Date", "plainDate", "date"],
    ["Profile Key", "numeric", "integer"],
    ["Account Number", "numeric", "integer"],
    ["Retry Count", "numeric", "integer"],
    ["Last n Digits", "numeric", "integer"],
    ["Score", "numeric", "decimal"],
    ["Balance Amount", "decimal", "decimal"],
    ["Seats", "integer", "integer"],
    ["Photo", "bytes", "string"],
    ["Cutoff Time", "plainTime", "string"],
    ["Opened Time", "utcDateTime", "timestamp"],
    ["Active", "boolean", "boolean"],
    ["City Name", "string", "string"],
    ["Amount", "MoneyScalar", null],
  ])("%s (%s) -> %s", (name, type, expected) => {
    expect(mapEnterpriseType(name, type)).toBe(expected);
  });
});

describe("buildEnterpriseTaxonomy", () => {
  const tax = buildEnterpriseTaxonomy(LIBRARIES, DICTIONARY);
  const concept = (name: string) => tax.concepts.find((c) => c.name === name);

  it("folds Encrypt and Hashed variants into one concept", () => {
    expect(tax.concepts.filter((c) => c.name.startsWith("Email Address")), "a dictionary entry of a variant is not a new concept").toHaveLength(1);
    expect(concept("Tax Number")).toMatchObject({ dictionaryEntryName: "Tax Number Encrypt" });
    expect(concept("Email Address")).toMatchObject({ dictionaryEntryName: "Email Address" });
  });
  it("takes classification from the dictionary, only for known levels, and keeps dictionary-only entries", () => {
    expect(concept("Email Address")?.classification).toBe("PII");
    expect(concept("Balance Amount")?.classification).toBe("SENSITIVE");
    expect(concept("Tax Number")?.classification).toBeNull();
    expect(concept("City Name")?.classification).toBeNull();
    expect(concept("Loyalty Tier")).toMatchObject({ type: "string", classification: "INTERNAL" });
  });
  it("links only to dictionary entries the tenant holds, and keeps no type for an unknown dictionary type", () => {
    expect(concept("City Name")?.dictionaryEntryName).toBeNull();
    const custom = buildEnterpriseTaxonomy([], [{ name: "Price Value", type: "MoneyScalar", classification: null }]);
    expect(custom.concepts[0]).toMatchObject({ name: "Price Value", type: null, dictionaryEntryName: "Price Value" });
  });

  it("maps types and lists each entity's concepts once, libraries in name order", () => {
    expect(concept("Time Profile Created MS")?.type).toBe("timestamp");
    expect(concept("Is Verified")?.type).toBe("boolean");
    expect(tax.entities.map((e) => e.name)).toEqual(["Customer Profile", "Ledger Account", "Postal Location", "Device"]);
    const profile = tax.entities[0].concepts.map((i) => tax.concepts[i].name);
    expect(profile.filter((n) => n === "Email Address")).toHaveLength(1);
  });
});

describe("retrieveFields", () => {
  let index: EnterpriseIndex;
  beforeAll(async () => { index = createEnterpriseIndex(buildEnterpriseTaxonomy(LIBRARIES, DICTIONARY), await loadEmbedderFromDisk()); });

  it("finds the enterprise field for what a person says", () => {
    expect(retrieveFields(index, "email", "customer")[0].concept.name).toBe("Email Address");
    expect(retrieveFields(index, "zip code", "address").slice(0, 3).map((r) => r.concept.name)).toContain("Postal Area Code");
  });
  it("boosts fields of the top entities for the entity being built, and only those", () => {
    const score = (entity: string | null, name: string) => retrieveFields(index, "name", entity, 50).find((r) => r.concept.name === name)!.score;
    expect(matchEntities(index, "device")[0]).toBe(index.taxonomy.entities.findIndex((e) => e.name === "Device"));
    expect(score("device", "Device Kind Name")).toBeGreaterThan(score(null, "Device Kind Name"));
    expect(score("device", "City Name")).toBeCloseTo(score(null, "City Name"), 6);
  });
  it("returns k results with finite scores for unknown words", () => {
    const rs = retrieveFields(index, "🙂", "customer", 5);
    expect(rs).toHaveLength(5);
    expect(rs.every((r) => Number.isFinite(r.score))).toBe(true);
  });
});

describe("usage and entity search", () => {
  let index: EnterpriseIndex;
  beforeAll(async () => { index = createEnterpriseIndex(buildEnterpriseTaxonomy(LIBRARIES, DICTIONARY), await loadEmbedderFromDisk()); });
  const at = (name: string) => index.taxonomy.concepts.findIndex((c) => c.name === name);

  it("counts in how many entities each concept is used", () => {
    expect(index.usage[at("Given Name")]).toBe(2);
    expect(index.usage[at("Email Address")]).toBe(1);
    expect(conceptUsage(index, "Given Name")).toEqual({ name: "Given Name", usageCount: 2, entities: ["Customer Profile", "Postal Location"] });
    expect(conceptUsage(index, "Nope")).toBeNull();
  });

  it("scores entities and marks word overlap", () => {
    const [first] = searchEntities(index, "customer");
    expect(first).toMatchObject({ name: "Customer Profile", lexical: true });
    const plain = searchEntities(index, "customer", { lexical: false });
    expect(plain.every((r) => !r.lexical)).toBe(true);
    expect(plain.every((r) => r.score >= -1.0001 && r.score <= 1.0001)).toBe(true);
    expect(searchEntities(index, "customer", { k: 2 })).toHaveLength(2);
  });
});
