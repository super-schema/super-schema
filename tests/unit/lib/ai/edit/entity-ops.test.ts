import { describe, expect, it } from "vitest";
import {
  applyEntityOp,
  applyEntityOps,
  EntityOpSchema,
  replay,
  resolveFieldRef,
  summarizeEntity,
  toFieldName,
  validateEntityOp,
  type EntityDraft,
  type StagedChange,
} from "@/lib/ai/edit/entity-ops";
import { SUPPORTED_TYPES } from "@/lib/ai/vocabulary";
import { reservedFieldNameMessage } from "@/lib/reserved-field-names";

const f = (name: string, type = "string", required = false) => ({ name, type, required });
const draftOf = (...names: string[]): EntityDraft => ({ name: "Payment", description: null, fields: names.map((n) => f(n)) });

describe("toFieldName", () => {
  it("camelCases spoken text", () => {
    expect(toFieldName("customer email")).toBe("customerEmail");
    expect(toFieldName("order_id")).toBe("orderId");
    expect(toFieldName("Order ID")).toBe("orderId");
    expect(toFieldName("orderId")).toBe("orderId");
  });
});

describe("resolveFieldRef", () => {
  const d = draftOf("email", "orderId", "status");
  it("resolves variants", () => {
    for (const s of ["e-mail", "Email", "emails"]) expect(resolveFieldRef(d, s)).toBe("email");
    for (const s of ["order id", "order_id"]) expect(resolveFieldRef(d, s)).toBe("orderId");
  });
  it("returns null for a too-short near miss", () => {
    expect(resolveFieldRef(d, "stat")).toBeNull();
  });
  it("exact wins over singular/plural", () => {
    expect(resolveFieldRef(draftOf("amount", "amounts"), "amount")).toBe("amount");
  });
  it("does not fuzzy-match short field names or short spoken text", () => {
    expect(resolveFieldRef(draftOf("tax"), "taxid")).toBeNull();
    expect(resolveFieldRef(draftOf("status"), "statu")).toBeNull();
  });
  it("matches a plural field to a singular spoken word", () => {
    expect(resolveFieldRef(draftOf("emails"), "email")).toBe("emails");
  });
  it("uses Levenshtein for longer text with a unique match", () => {
    expect(resolveFieldRef(d, "statuss")).toBe("status");
    expect(resolveFieldRef(d, "emial")).toBe("email");
  });
});

describe("validateEntityOp", () => {
  const pref = SUPPORTED_TYPES;
  it("flags slug duplicates", () => {
    const p = validateEntityOp(draftOf("order_id"), { op: "addField", name: "orderId", type: "string" }, pref);
    expect(p).toMatch(/order_id/);
    expect(validateEntityOp(draftOf("order_id"), { op: "addField", name: "order id", type: "string" }, pref)).not.toBeNull();
  });
  it("flags reserved names", () => {
    const msg = reservedFieldNameMessage("hasOwnProperty");
    expect(msg).not.toBeNull();
    expect(validateEntityOp(draftOf("a"), { op: "addField", name: "hasOwnProperty", type: "string" }, pref)).toBe(msg);
    expect(validateEntityOp(draftOf("a"), { op: "addField", name: "__proto__", type: "string" }, pref)).not.toBeNull();
  });
  it("flags non-preferred types", () => {
    expect(validateEntityOp(draftOf("a"), { op: "setType", field: "a", type: "varchar" as never }, pref)).toMatch(/varchar/);
  });
  it("flags unknown fields and accepts fuzzy ones", () => {
    expect(validateEntityOp(draftOf("a"), { op: "removeField", field: "zzz" }, pref)).toMatch(/zzz/);
    expect(validateEntityOp(draftOf("email"), { op: "removeField", field: "e-mail" }, pref)).toBeNull();
  });
  it("allows renaming a field to its own slug", () => {
    expect(validateEntityOp(draftOf("order_id"), { op: "renameField", field: "order_id", to: "orderId" }, pref)).toBeNull();
  });
});

describe("applyEntityOp", () => {
  it("stores camelCased names", () => {
    const d = applyEntityOp(draftOf(), { op: "addField", name: "customer email", type: "string" });
    expect(d.fields[0]).toMatchObject({ name: "customerEmail", type: "string", required: false });
  });
  it("applies edits without mutating the input", () => {
    const base = draftOf("email");
    const d = applyEntityOp(applyEntityOp(base, { op: "renameField", field: "e-mail", to: "contact email" }), { op: "setRequired", field: "contact email", required: true });
    expect(d.fields[0]).toMatchObject({ name: "contactEmail", required: true });
    expect(base.fields[0].name).toBe("email");
  });
});

describe("replay", () => {
  const base = draftOf("email");
  const changes: StagedChange[] = [
    { utteranceId: "u1", op: { op: "addField", name: "amount", type: "decimal" } },
    { utteranceId: "u2", op: { op: "renameField", field: "email", to: "contact" } },
    { utteranceId: "u3", op: { op: "setType", field: "email", type: "string" } },
  ];
  it("sends a change that no longer applies to needsLook", () => {
    const r = replay(base, changes, SUPPORTED_TYPES);
    expect(r.applied.map((c) => c.utteranceId)).toEqual(["u1", "u2"]);
    expect(r.needsLook).toHaveLength(1);
    expect(r.needsLook[0].utteranceId).toBe("u3");
    expect(r.needsLook[0].reason).toContain("email");
  });
  it("applies u3 when u2 is dropped", () => {
    const r = replay(base, [changes[0], changes[2]], SUPPORTED_TYPES);
    expect(r.needsLook).toEqual([]);
    expect(r.applied).toHaveLength(2);
  });
});

describe("EntityOpSchema and summarizeEntity", () => {
  it("parses a valid op and rejects an unknown one", () => {
    expect(EntityOpSchema.safeParse({ op: "removeField", field: "a" }).success).toBe(true);
    expect(EntityOpSchema.safeParse({ op: "nope" }).success).toBe(false);
  });
  it("summarizes", () => {
    const d: EntityDraft = { name: "Payment", description: null, fields: [f("paymentId", "string", true), f("amount", "decimal")] };
    expect(summarizeEntity(d)).toBe("Payment: paymentId string required; amount decimal");
  });
});

describe("field origin", () => {
  const origin = { source: "enterprise" as const, enterprise: { name: "Email Address", usageCount: 3, entities: ["A", "B", "C"] }, fromEntity: "A" };
  const empty: EntityDraft = { name: "Customer", description: null, fields: [] };

  it("keeps an addField origin on the draft, through rename and setType, and never parses one from model output", () => {
    const parsed = EntityOpSchema.parse({ op: "addField", name: "a", type: "string", origin: { source: "ai" } });
    expect("origin" in parsed).toBe(false);
    let draft = applyEntityOp(empty, { op: "addField", name: "email", type: "string", origin });
    draft = applyEntityOp(draft, { op: "renameField", field: "email", to: "contactEmail" });
    draft = applyEntityOp(draft, { op: "setType", field: "contactEmail", type: "enum" });
    expect(draft.fields[0]).toMatchObject({ name: "contactEmail", type: "enum", origin });
  });

  it("applyEntityOps applies valid ops in order and reports the invalid ones", () => {
    const result = applyEntityOps(empty, [{ op: "addField", name: "email", type: "string" }, { op: "addField", name: "email", type: "string" }], ["string"]);
    expect(result.draft.fields.map((f) => f.name)).toEqual(["email"]);
    expect(result.applied).toHaveLength(1);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toContain("already exists");
  });
});
