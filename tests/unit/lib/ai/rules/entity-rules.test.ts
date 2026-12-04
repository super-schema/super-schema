import { describe, expect, it } from "vitest";
import type { EntityDraft } from "@/lib/ai/edit/entity-ops";
import { matchRules } from "@/lib/ai/rules/entity-rules";
import { SUPPORTED_TYPES } from "@/lib/ai/vocabulary";

const draft: EntityDraft = {
  name: "Order",
  description: null,
  fields: [
    { name: "email", type: "string", required: false },
    { name: "amount", type: "string", required: false },
    { name: "fax", type: "string", required: false },
  ],
};
const ops = (phrase: string) => matchRules(phrase, draft, SUPPORTED_TYPES);

describe("matchRules", () => {
  it("renames a field", () => {
    expect(ops("rename email to contact email")).toEqual({ kind: "ops", ops: [{ op: "renameField", field: "email", to: "contact email" }] });
  });
  it("sets required", () => {
    expect(ops("make email required")).toEqual({ kind: "ops", ops: [{ op: "setRequired", field: "email", required: true }] });
    expect(ops("email is optional")).toEqual({ kind: "ops", ops: [{ op: "setRequired", field: "email", required: false }] });
  });
  it.each(["remove fax", "drop the fax field", "delete fax"])("removes a field: %s", (p) => {
    expect(ops(p)).toEqual({ kind: "ops", ops: [{ op: "removeField", field: "fax" }] });
  });
  it.each(["amount is a decimal", "amount should be decimal", "make amount a number"])("sets a type: %s", (p) => {
    expect(ops(p)).toEqual({ kind: "ops", ops: [{ op: "setType", field: "amount", type: "decimal" }] });
  });
  it("returns no match for a type outside the preferred set", () => {
    expect(matchRules("amount is a decimal", draft, ["string"])).toBeNull();
  });
  it.each(["undo", "apply", "cancel"] as const)("command: %s", (c) => {
    expect(ops(c)).toEqual({ kind: "command", command: c });
  });
  it("leaves open-ended and unresolved phrases to the model", () => {
    expect(ops("add a field for the customer's loyalty tier")).toBeNull();
    expect(ops("rename foo to bar")).toBeNull();
  });
  it.each(["email is broken", "fax is deprecated", "make email unique"])("does not guess a type from: %s", (p) => {
    expect(ops(p)).toBeNull();
  });
  it("reads negated and synonym required phrases", () => {
    expect(ops("amount is not required")).toEqual({ kind: "ops", ops: [{ op: "setRequired", field: "amount", required: false }] });
    expect(ops("email is mandatory")).toEqual({ kind: "ops", ops: [{ op: "setRequired", field: "email", required: true }] });
  });
  it("ignores case and trailing punctuation", () => {
    expect(ops("Make Email Required")).toEqual({ kind: "ops", ops: [{ op: "setRequired", field: "email", required: true }] });
    expect(ops("undo.")).toEqual({ kind: "command", command: "undo" });
  });
  it("keeps filler words inside a rename target", () => {
    expect(ops("rename email to field name")).toEqual({ kind: "ops", ops: [{ op: "renameField", field: "email", to: "field name" }] });
  });
  it("types a multi-word field reference", () => {
    const d: EntityDraft = { ...draft, fields: [{ name: "emailAddress", type: "string", required: false }] };
    expect(matchRules("make email address a number", d, SUPPORTED_TYPES)).toEqual({ kind: "ops", ops: [{ op: "setType", field: "emailAddress", type: "decimal" }] });
  });
});
