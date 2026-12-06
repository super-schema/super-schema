import { beforeAll, describe, expect, it } from "vitest";
import { loadEmbedderFromDisk } from "@/lib/ai/embed/load-node";
import { areSiblings, decideField, MATCH_DEFAULTS, typeCue } from "@/lib/ai/taxonomy/decide";
import { buildEnterpriseTaxonomy, createEnterpriseIndex, retrieveFields, type EnterpriseIndex } from "@/lib/ai/taxonomy/enterprise";
import { DICTIONARY, LIBRARIES } from "./enterprise-fixture";

let index: EnterpriseIndex;
beforeAll(async () => { index = createEnterpriseIndex(buildEnterpriseTaxonomy(LIBRARIES, DICTIONARY), await loadEmbedderFromDisk()); });

describe("decideField", () => {
  it("has the spec's defaults", () => {
    expect(MATCH_DEFAULTS).toEqual({ strong: 0.9, gap: 0.08, low: 0.55, k: 10 });
  });

  it("is a strong single match when only the top score clears the bar", () => {
    const [a, b] = retrieveFields(index, "email", "customer");
    const d = decideField(index, "email", "customer", { thresholds: { strong: (a.score + b.score) / 2 } });
    expect(d).toEqual({ kind: "strong", concept: a.concept });
  });

  it("is a pair when the top two both clear the bar within the gap, and strong when the type was stated", () => {
    const [a, b] = retrieveFields(index, "device kind", "device");
    expect([a.concept.name, b.concept.name].sort()).toEqual(["Device Kind Code", "Device Kind Name"]);
    const thresholds = { strong: b.score - 0.01, gap: a.score - b.score + 0.01 };
    expect(decideField(index, "device kind", "device", { thresholds })).toEqual({ kind: "pair", concepts: [a.concept, b.concept] });
    expect(decideField(index, "device kind", "device", { thresholds, statedType: true })).toEqual({ kind: "strong", concept: a.concept });
  });

  it("is none below the floor and unsure in between, with at most k candidates", () => {
    const [a] = retrieveFields(index, "favorite color", "customer");
    expect(decideField(index, "favorite color", "customer", { thresholds: { low: a.score + 0.01 } })).toEqual({ kind: "none" });
    const d = decideField(index, "favorite color", "customer", { thresholds: { low: a.score - 0.01, strong: a.score + 0.01, k: 4 } });
    expect(d.kind).toBe("unsure");
    expect(d.kind === "unsure" && d.candidates.length).toBe(4);
  });

  it("pairs only sibling names", () => {
    expect(areSiblings("Device Type Code", "Device Type Name")).toBe(true);
    expect(areSiblings("Current Country Code", "Original Country Code")).toBe(true);
    expect(areSiblings("Payment Amount", "Tax Total Amount")).toBe(false);
    expect(areSiblings("Memo", "Jurisdiction Memo")).toBe(false);
    expect(areSiblings("Currency Code", "Payment Currency Code")).toBe(false);
    expect(areSiblings("Memo", "Memo")).toBe(false);
  });

  it("is a strong single match when the top two are close but not siblings", () => {
    const [a, b] = retrieveFields(index, "email", "customer");
    expect(areSiblings(a.concept.name, b.concept.name)).toBe(false);
    expect(decideField(index, "email", "customer", { thresholds: { strong: b.score - 0.001, gap: 9, low: -1 } })).toEqual({ kind: "strong", concept: a.concept });
  });

  it("reads the type a name implies", () => {
    expect(typeCue("is business account")).toEqual(["boolean"]);
    expect(typeCue("charged back at")).toEqual(["timestamp", "date"]);
    expect(typeCue("shipping cost")).toEqual(["decimal", "integer"]);
    expect(typeCue("first name")).toBeNull();
  });

  it("does not take a strong match whose type the name contradicts", () => {
    const [top] = retrieveFields(index, "is given name", "customer");
    expect(top.concept.type).toBe("string");
    expect(decideField(index, "is given name", "customer", { thresholds: { strong: 0, low: -1 } }).kind).toBe("unsure");
    expect(decideField(index, "is verified", "customer", { thresholds: { strong: 0, low: -1, gap: 0 } })).toMatchObject({ kind: "strong", concept: { name: "Is Verified" } });
  });

  it("is none for a name with no known word", () => {
    expect(decideField(index, "🙂", null).kind).toBe("none");
  });
});

describe("decideField usage tie-break", () => {
  let usageIndex: EnterpriseIndex;
  beforeAll(async () => {
    const lib = { name: "L", entities: [
      { name: "A", fields: [{ name: "Given Name", type: "string" }] },
      { name: "B", fields: [{ name: "Given Name", type: "string" }] },
      { name: "C", fields: [{ name: "First Name Text", type: "string" }] },
    ] };
    usageIndex = createEnterpriseIndex(buildEnterpriseTaxonomy([lib], []), index.embedder);
  });

  it("breaks a strong near-tie toward the more-used concept only when it also clears the bar", () => {
    const ranked = retrieveFields(usageIndex, "first name", null);
    const [a, b] = ranked;
    expect(a.concept.name).toBe("First Name Text"); // the less-used concept ranks first, so usage has something to change
    const both = { strong: Math.min(a.score, b.score) - 0.001, gap: Math.abs(a.score - b.score) + 0.001, low: -1 };
    expect(decideField(usageIndex, "first name", null, { thresholds: both })).toMatchObject({ kind: "strong", concept: { name: "Given Name" } });
    expect(decideField(usageIndex, "first name", null, { thresholds: both, usage: false })).toEqual({ kind: "strong", concept: a.concept });
    const onlyTop = { strong: (a.score + b.score) / 2, gap: 9, low: -1 };
    expect(decideField(usageIndex, "first name", null, { thresholds: onlyTop })).toEqual({ kind: "strong", concept: a.concept });
  });

  it("never lifts a weak match", () => {
    const [a] = retrieveFields(usageIndex, "first name", null);
    expect(decideField(usageIndex, "first name", null, { thresholds: { low: a.score + 0.01 } })).toEqual({ kind: "none" });
  });

  it("reorders unsure candidates within the gap only", () => {
    const ranked = retrieveFields(usageIndex, "first name", null);
    const t = { strong: 5, low: -1, gap: Math.abs(ranked[0].score - ranked[1].score) + 0.001 };
    const d = decideField(usageIndex, "first name", null, { thresholds: t });
    expect(d.kind).toBe("unsure");
    const names = d.kind === "unsure" ? d.candidates.map((c) => c.concept.name) : [];
    expect(names[0]).toBe("Given Name");
    const off = decideField(usageIndex, "first name", null, { thresholds: t, usage: false });
    expect(off.kind === "unsure" && off.candidates.map((c) => c.concept.name)).toEqual(ranked.map((r) => r.concept.name));
  });
});
