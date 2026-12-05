import { describe, expect, it } from "vitest";
import { selectCandidates } from "@/lib/ai/taxonomy/candidates";
import type { TaxonomyPack } from "@/lib/ai/taxonomy/types";
import type { EntityDraft } from "@/lib/ai/edit/entity-ops";

const pack = (over: Partial<TaxonomyPack> = {}): TaxonomyPack => ({
  preferredTypes: [],
  classifications: [],
  standards: [],
  dictionary: [],
  enterprise: null,
  existingEntityNames: [],
  serverEngine: null,
  ...over,
});
const draft = (name: string | null, fields: string[] = []): EntityDraft => ({
  name,
  description: null,
  fields: fields.map((f) => ({ name: f, type: "string", required: false })),
});

describe("selectCandidates", () => {
  it("ranks a dictionary field above a standard field at equal score", () => {
    const p = pack({
      dictionary: [{ name: "loyaltyTier", type: "enum", description: "loyalty tier", origin: "dictionary" }],
      standards: [{ entityName: "Thing", source: "schema.org", fields: [{ name: "tier", type: "string", description: "loyalty tier", origin: "standard" }] }],
    });
    const out = selectCandidates(p, "add loyalty tier", draft(null), 5);
    expect(out.map((f) => f.name)).toEqual(["loyaltyTier", "tier"]);
  });

  it("respects k", () => {
    const p = pack({
      dictionary: [
        { name: "a", type: "string", description: "tier", origin: "dictionary" },
        { name: "b", type: "string", description: "tier", origin: "dictionary" },
        { name: "c", type: "string", description: "tier", origin: "dictionary" },
      ],
    });
    expect(selectCandidates(p, "tier", draft(null), 2)).toHaveLength(2);
  });

  it("excludes fields already in the draft", () => {
    const p = pack({ dictionary: [{ name: "email", type: "string", description: "email address", origin: "dictionary" }] });
    expect(selectCandidates(p, "email address", draft("X", ["Email"]), 5)).toEqual([]);
  });

  it("matches on aliases", () => {
    const p = pack({ dictionary: [{ name: "msisdn", type: "string", aliases: ["phone"], origin: "dictionary" }] });
    expect(selectCandidates(p, "add phone", draft(null), 5).map((f) => f.name)).toEqual(["msisdn"]);
  });

  it("boosts the standard matching the draft name, synonyms included (Customer -> Person)", () => {
    const p = pack({
      standards: [
        { entityName: "Organization", source: "schema.org", fields: [{ name: "legalName", type: "string", description: "name", origin: "standard" }] },
        { entityName: "Person", source: "schema.org", fields: [{ name: "givenName", type: "string", description: "name", origin: "standard" }] },
      ],
    });
    const out = selectCandidates(p, "name", draft("Customer"), 5);
    expect(out[0].name).toBe("givenName");
  });

  it("fills the free slots with the matched standard's fields, in order, after overlap-scored fields", () => {
    const p = pack({
      dictionary: [{ name: "cardNumber", type: "string", description: "card purchases", origin: "dictionary" }],
      standards: [{ entityName: "Person", source: "schema.org", fields: [
        { name: "givenName", type: "string", description: "first", origin: "standard" },
        { name: "familyName", type: "string", description: "last", origin: "standard" },
        { name: "birthDate", type: "date", description: "born", origin: "standard" },
      ] }],
    });
    const out = selectCandidates(p, "for card purchases", draft("Customer"), 3);
    expect(out.map((f) => f.name)).toEqual(["cardNumber", "givenName", "familyName"]);
  });

  it("matches a plural phrase word to a singular name token", () => {
    const p = pack({ dictionary: [{ name: "loyaltyTier", type: "enum", description: null, origin: "dictionary" }] });
    expect(selectCandidates(p, "add tiers", draft(null), 5).map((f) => f.name)).toEqual(["loyaltyTier"]);
  });
});
