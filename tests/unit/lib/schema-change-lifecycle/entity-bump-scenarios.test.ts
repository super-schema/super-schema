/**
 * Schema change lifecycle: the version bump every entity change gets (characterization suite).
 *
 * One row per change a schema author makes. `bump` is the bump the change must get from `suggestBump`; the reason pattern says why.
 * Rows are grouped by the lifecycle step they belong to. Gaps that later phases close are listed as `it.todo` with their gap id from the
 * schema change management gap report (G6 rename identity, G10 policy-aware classification).
 */
import { describe, expect, it } from "vitest";
import { suggestBump } from "@/lib/entity-versioning/bump-suggestion";
import { resolveBump } from "@/lib/entity-versioning/version-math";
import type { BumpKind } from "@/lib/entity-versioning/types";
import type { FieldSnapshot } from "@/services/version-history/version.types";

const field = (name: string, overrides: Partial<FieldSnapshot> = {}, position = 0): FieldSnapshot => ({
  id: `id-${name}`,
  name,
  type: "string",
  precision: null,
  scale: null,
  nullable: true,
  isKey: false,
  fieldNumber: position + 1,
  description: "",
  classification: null,
  aliases: [],
  decorators: {},
  sortOrder: position,
  ...overrides,
});

/** The released version every scenario starts from. */
const RELEASED: FieldSnapshot[] = [
  field("id", { nullable: false, isKey: true }, 0),
  field("email", {}, 1),
  field("age", { type: "int32" }, 2),
  field("tags", { type: "array", decorators: { arrayElementType: "enum", enumValues: ["A", "B"] } }, 3),
  field("status", { type: "enum", aliases: ["ACTIVE", "CLOSED"], decorators: { typespec: { validation: { pattern: "ACTIVE|CLOSED" } } } }, 4),
  field("amount", { type: "decimal", precision: 10, scale: 2 }, 5),
  field("address", { type: "reference", decorators: { referencedEntityId: "addr", referencedEntityName: "Address", referencedEntityVersion: "1.0.0" } }, 6),
  field("code", { decorators: { typespec: { validation: { maxLength: 20, minLength: 2 } } } }, 7),
  field("shipping", {
    type: "object",
    decorators: { nestedFields: [{ name: "city", type: "string", nullable: true }, { name: "zip", type: "string", nullable: false }] },
  }, 8),
];

const change = (name: string, overrides: Partial<FieldSnapshot>) => RELEASED.map((f) => (f.name === name ? { ...f, ...overrides } : f));
const withDecorators = (name: string, decorators: Record<string, unknown>) => change(name, { decorators });
const validation = (v: Record<string, unknown>) => ({ typespec: { validation: v } });

type Row = { scenario: string; next: FieldSnapshot[]; bump: BumpKind; reason?: RegExp };

const rows: Record<string, Row[]> = {
  "add a field": [
    { scenario: "add an optional (nullable) field", next: [...RELEASED, field("phone", {}, 9)], bump: "MINOR", reason: /optional/ },
    { scenario: "add a required field", next: [...RELEASED, field("phone", { nullable: false }, 9)], bump: "MAJOR", reason: /required/ },
  ],
  "remove a field": [
    { scenario: "remove an optional field", next: RELEASED.filter((f) => f.name !== "email"), bump: "MAJOR", reason: /Removed field "email"/ },
    { scenario: "remove the key field", next: RELEASED.filter((f) => f.name !== "id"), bump: "MAJOR", reason: /Removed field "id"/ },
  ],
  "rename a field": [
    { scenario: "rename without an alias (the field keeps its id)", next: change("email", { name: "emailAddress" }), bump: "MAJOR", reason: /Renamed field "email" to "emailAddress" without alias/ },
    { scenario: "rename with the old name as an alias", next: change("email", { name: "emailAddress", aliases: ["email"] }), bump: "MINOR", reason: /with alias "email" — compatible/ },
    { scenario: "rename with the old name in renamedFrom", next: change("email", { name: "emailAddress", decorators: { typespec: { versioning: { renamedFrom: { version: "2.0.0", oldName: "email" } } } } }), bump: "MINOR", reason: /with alias "email" — compatible/ },
    { scenario: "rename an enum field with the old name among its symbols", next: change("status", { name: "state", aliases: ["ACTIVE", "CLOSED", "status"] }), bump: "MAJOR", reason: /Renamed field "status" to "state" without alias/ },
  ],
  "change a type": [
    { scenario: "string to int32", next: change("email", { type: "int32" }), bump: "MAJOR", reason: /Changed type/ },
    { scenario: "narrow int32 to int16", next: change("age", { type: "int16" }), bump: "MAJOR", reason: /Changed type/ },
    { scenario: "array element type", next: change("tags", { decorators: { arrayElementType: "string" } }), bump: "MAJOR", reason: /array<enum>.*array<string>/ },
    { scenario: "re-point a reference at another entity", next: withDecorators("address", { referencedEntityId: "addr2", referencedEntityName: "Address2" }), bump: "MAJOR", reason: /Re-pointed reference/ },
  ],
  "change optionality": [
    { scenario: "nullable to required", next: change("email", { nullable: false }), bump: "MAJOR", reason: /non-nullable/ },
    { scenario: "required to nullable", next: change("id", { nullable: true }), bump: "MINOR", reason: /nullable \(was required\)/ },
  ],
  "change numeric facets": [
    { scenario: "reduce precision", next: change("amount", { precision: 8 }), bump: "MAJOR", reason: /Reduced precision/ },
    { scenario: "increase scale", next: change("amount", { scale: 4 }), bump: "MINOR", reason: /Increased scale/ },
  ],
  "change enum values": [
    { scenario: "add a value to an array-of-enum field", next: withDecorators("tags", { arrayElementType: "enum", enumValues: ["A", "B", "C"] }), bump: "MINOR", reason: /Added enum value "C"/ },
    { scenario: "remove a value from an array-of-enum field", next: withDecorators("tags", { arrayElementType: "enum", enumValues: ["A"] }), bump: "MAJOR", reason: /Removed enum value "B"/ },
    { scenario: "add a value to an enum field", next: change("status", { aliases: ["ACTIVE", "CLOSED", "FROZEN"], decorators: validation({ pattern: "ACTIVE|CLOSED|FROZEN" }) }), bump: "MINOR", reason: /Added enum value "FROZEN"/ },
    { scenario: "remove a value from an enum field", next: change("status", { aliases: ["ACTIVE"], decorators: validation({ pattern: "ACTIVE" }) }), bump: "MAJOR", reason: /Removed enum value "CLOSED"/ },
  ],
  "change validation constraints": [
    { scenario: "tighten maxLength", next: withDecorators("code", validation({ maxLength: 10, minLength: 2 })), bump: "MAJOR", reason: /maxLength.*20.*10/ },
    { scenario: "relax maxLength", next: withDecorators("code", validation({ maxLength: 40, minLength: 2 })), bump: "MINOR", reason: /Relaxed maxLength/ },
    { scenario: "raise minLength", next: withDecorators("code", validation({ maxLength: 20, minLength: 5 })), bump: "MAJOR", reason: /minLength/ },
    { scenario: "drop a constraint", next: withDecorators("code", validation({ minLength: 2 })), bump: "MINOR", reason: /Relaxed maxLength/ },
    { scenario: "add a pattern", next: withDecorators("email", validation({ pattern: "^.+@.+$" })), bump: "MAJOR", reason: /pattern/ },
    { scenario: "add a maximum value", next: withDecorators("age", validation({ maxValue: 150 })), bump: "MAJOR", reason: /maxValue/ },
  ],
  "change a nested object": [
    { scenario: "add an optional nested property", next: withDecorators("shipping", { nestedFields: [{ name: "city", type: "string", nullable: true }, { name: "zip", type: "string", nullable: false }, { name: "street", type: "string", nullable: true }] }), bump: "MINOR", reason: /shipping\.street/ },
    { scenario: "remove a nested property", next: withDecorators("shipping", { nestedFields: [{ name: "zip", type: "string", nullable: false }] }), bump: "MAJOR", reason: /Removed field "shipping\.city"/ },
    { scenario: "change a nested property type", next: withDecorators("shipping", { nestedFields: [{ name: "city", type: "string", nullable: true }, { name: "zip", type: "int32", nullable: false }] }), bump: "MAJOR", reason: /shipping\.zip/ },
  ],
  "change the wire identity": [
    { scenario: "change a Protobuf field number", next: change("email", { fieldNumber: 42 }), bump: "MAJOR", reason: /field number/ },
    { scenario: "mark another field as key", next: change("email", { isKey: true }), bump: "MAJOR", reason: /key/ },
  ],
  "documentation and governance": [
    { scenario: "edit a description", next: change("email", { description: "Primary contact" }), bump: "PATCH" },
    { scenario: "reorder fields (numbers stay)", next: change("email", { sortOrder: 99 }), bump: "PATCH" },
    { scenario: "no field change", next: RELEASED, bump: "PATCH" },
    { scenario: "change classification", next: change("email", { classification: "PII" }), bump: "MINOR", reason: /classification/ },
    { scenario: "deprecate a field", next: withDecorators("email", { typespec: { documentation: { deprecated: "Use contact" } } }), bump: "MINOR" },
    { scenario: "set a default value", next: withDecorators("email", { typespec: { identity: { defaultValue: "n/a" } } }), bump: "MINOR" },
  ],
  "re-pin a reference (decided: the pin alone is MINOR)": [
    { scenario: "pin a newer version of the same entity", next: withDecorators("address", { referencedEntityId: "addr", referencedEntityName: "Address", referencedEntityVersion: "2.0.0" }), bump: "MINOR" },
  ],
};

describe("entity change lifecycle: suggested bump", () => {
  for (const [step, list] of Object.entries(rows)) {
    describe(step, () => {
      it.each(list)("$scenario → $bump", ({ next, bump, reason }) => {
        const suggestion = suggestBump(RELEASED, next);
        expect(suggestion.bump).toBe(bump);
        if (reason) expect(suggestion.reasons.join("\n")).toMatch(reason);
      });
    });
  }

  it("never lets a breaking change publish below MAJOR", () => {
    const breaking = Object.values(rows).flat().filter((r) => r.bump === "MAJOR");
    for (const row of breaking) {
      const suggested = suggestBump(RELEASED, row.next).bump;
      expect(resolveBump(suggested, "MINOR").success, row.scenario).toBe(false);
    }
  });

  // Gaps closed by later phases (ids from the gap report).
});

describe("entity change lifecycle: the compatibility mode and the targets in use", () => {
  const removeOptional = RELEASED.filter((f) => f.name !== "email");
  const addRequired = [...RELEASED, field("phone", { nullable: false }, 9)];
  const widen = change("age", { type: "int64" });
  it.each([
    { scenario: "remove an optional field under BACKWARD", next: removeOptional, mode: "BACKWARD", bump: "MINOR", reason: /compatible under BACKWARD/ },
    { scenario: "remove an optional field under BACKWARD_TRANSITIVE", next: removeOptional, mode: "BACKWARD_TRANSITIVE", bump: "MINOR" },
    { scenario: "remove an optional field under FORWARD", next: removeOptional, mode: "FORWARD", bump: "MAJOR" },
    { scenario: "remove an optional field under FULL", next: removeOptional, mode: "FULL", bump: "MAJOR" },
    { scenario: "add a required field under FORWARD", next: addRequired, mode: "FORWARD", bump: "MINOR", reason: /readers of earlier versions ignore it/ },
    { scenario: "add a required field under BACKWARD", next: addRequired, mode: "BACKWARD", bump: "MAJOR" },
    { scenario: "widen int32 → int64 under BACKWARD", next: widen, mode: "BACKWARD", bump: "MINOR", reason: /Widened "age" from int32 to int64/ },
    { scenario: "narrow int32 → int16 under BACKWARD", next: change("age", { type: "int16" }), mode: "BACKWARD", bump: "MAJOR" },
    { scenario: "remove the required key under BACKWARD", next: RELEASED.filter((f) => f.name !== "id"), mode: "BACKWARD", bump: "MAJOR" },
  ] as const)("$scenario → $bump (no BigQuery target)", ({ next, mode, bump, ...rest }) => {
    const suggestion = suggestBump(RELEASED, [...next], { mode, targets: ["avro", "json-schema"] });
    expect(suggestion.bump).toBe(bump);
    if ("reason" in rest && rest.reason) expect(suggestion.reasons.join("\n")).toMatch(rest.reason);
  });

  it("keeps a BigQuery column rule only for an entity that has a BigQuery target", () => {
    expect(suggestBump(RELEASED, widen, { mode: "BACKWARD", targets: ["avro", "bigquery"] }).bump).toBe("MAJOR");
    expect(suggestBump(RELEASED, widen, { mode: "BACKWARD", targets: ["avro"] }).bump).toBe("MINOR");
  });

  it("stays conservative without a mode (advisory): removal and widening remain MAJOR", () => {
    expect(suggestBump(RELEASED, removeOptional, { targets: ["avro"] }).bump).toBe("MAJOR");
    expect(suggestBump(RELEASED, widen, { targets: ["avro"] }).bump).toBe("MAJOR");
  });
});
