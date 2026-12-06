import { describe, expect, it } from "vitest";
import { describeEntity, descriptionPhrases } from "@/lib/ai/pipeline/describe-entity";
import { PACK, fakeEngine } from "./fixtures";

const ops = (...o: unknown[]) => JSON.stringify({ ops: o });

describe("descriptionPhrases", () => {
  it("splits a description into one phrase per sentence or line, without the end punctuation", () => {
    expect(descriptionPhrases("A customer with name and email. It has a loyalty tier!\nAnd a phone number;  ")).toEqual([
      "A customer with name and email",
      "It has a loyalty tier",
      "And a phone number",
    ]);
  });

  it("keeps a single sentence whole", () => {
    expect(descriptionPhrases("A customer with name, email, shipping address")).toEqual(["A customer with name, email, shipping address"]);
  });
});

describe("describeEntity", () => {
  it("runs every phrase against the draft the earlier phrases produced, and returns the entity", async () => {
    const { engine, calls } = fakeEngine((task, input) => {
      if (task === "intent") return JSON.stringify({ intents: input.includes("customer") ? ["nameEntity", "addFields"] : ["addFields"] });
      if (input.includes("customer")) return ops({ op: "setEntityName", name: "Customer" }, { op: "addField", name: "email", type: "string" });
      return ops({ op: "addField", name: "loyaltyTier", type: "enum" });
    });
    const { draft, needsLook } = await describeEntity({ description: "A customer with an email. It has a loyalty tier.", pack: PACK, engine });
    expect(draft.name).toBe("Customer");
    expect(draft.fields.map((f) => f.name)).toEqual(["email", "loyaltyTier"]);
    expect(needsLook).toEqual([]);
    // The second phrase saw the first phrase's field.
    expect(calls.filter((c) => c.task === "ops")[1].input).toContain("email");
  });

  it("without an engine, a phrase no rule matches needs a look and no field is made", async () => {
    const { draft, needsLook } = await describeEntity({ description: "A customer with an email", pack: PACK, engine: null });
    expect(draft.fields).toEqual([]);
    expect(needsLook).toEqual([{ text: "A customer with an email", reason: "Needs Chrome's on-device AI" }]);
  });
});
