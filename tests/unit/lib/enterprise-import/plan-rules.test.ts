import { describe, expect, it } from "vitest";

import { buildPlan, summarize, type ImportPlan, type PlanOptions, type PlanState } from "@/lib/enterprise-import/plan";
import type { AttributeRecord, EntityRecord, ImportTables } from "@/lib/enterprise-import/read";

// Regression tests for the planner's rules that follow the wizard and the dictionary: the names the wizard refuses, the existing attributes
// the import keeps, the descriptions an update keeps, the case-only renames of library entities, and the slug of a non-Latin library name.

const OPTIONS: PlanOptions = { libraryName: "Enterprise Schema", createDomains: true, updateExisting: false };
const EMPTY: PlanState = { domains: [], dictionary: [], libraries: [] };

let row = 1;
const entity = (name: string, over: Partial<EntityRecord> = {}): EntityRecord => ({ row: ++row, name, domain: "Sales", comment: "", ...over });
const attr = (entityName: string, name: string, over: Partial<AttributeRecord> = {}): AttributeRecord => ({
  row: ++row,
  entity: entityName,
  name,
  dataType: "Varchar(20)",
  primary: false,
  foreign: false,
  mandatory: false,
  domain: "",
  role: "",
  comment: "",
  ...over,
});

function tables(entities: EntityRecord[] | null, attributes: AttributeRecord[]): ImportTables {
  return {
    sourceName: "model.xlsx",
    entities: entities ? { source: "model.xlsx / Entities", rows: entities, ignoredColumns: [] } : null,
    attributes: { source: "model.xlsx / Attributes", rows: attributes, ignoredColumns: [] },
    notes: [],
  };
}

function planOk(t: ImportTables, options: Partial<PlanOptions> = {}, state: PlanState = EMPTY): ImportPlan {
  const result = buildPlan(t, { ...OPTIONS, ...options }, state);
  if (!result.success) throw new Error(`expected a plan: ${result.error.code} ${result.error.message}`);
  return result.data;
}

const warning = (plan: ImportPlan, code: string) => plan.warnings.find((w) => w.code === code);

describe("buildPlan: names the wizard refuses", () => {
  it("skips an entity whose name is a reserved address, with its attribute rows, and reports it", () => {
    const plan = planOk(
      tables([entity("events"), entity("Customer")], [attr("events", "Code"), attr("Customer", "Customer ID")]),
    );
    expect(plan.entities.map((e) => e.name)).toEqual(["Customer"]);
    expect(warning(plan, "reserved-entity-name")).toMatchObject({ count: 2 });
    expect(plan.attributes.map((a) => a.name)).toEqual(["Customer ID"]);
  });

  it("skips an attribute whose name the system reserves, and keeps the rest of its entity", () => {
    const plan = planOk(tables([entity("Customer")], [attr("Customer", "__proto__"), attr("Customer", "Email")]));
    expect(plan.entities[0].fields.map((f) => f.name)).toEqual(["email"]);
    expect(warning(plan, "reserved-field-name")).toMatchObject({ count: 1 });
  });
});

describe("buildPlan: existing enterprise attributes", () => {
  const amountInDictionary: PlanState = {
    domains: [],
    libraries: [],
    dictionary: [{ id: "d1", name: "Amount", aliases: [], type: "string", description: "", precision: null, scale: null, maxLength: 20 }],
  };

  it("keeps an existing attribute whose type differs from the sheet, and warns with both types", () => {
    const plan = planOk(tables([entity("Order")], [attr("Order", "Amount", { dataType: "Decimal (19,4)" })]), {}, amountInDictionary);
    expect(plan.attributes[0]).toMatchObject({ name: "Amount", action: "keep" });
    expect(warning(plan, "attribute-kept-differs")).toMatchObject({ count: 1, records: [expect.objectContaining({ note: expect.stringContaining("string(20)") })] });
    expect(warning(plan, "attribute-kept-differs")?.records[0].note).toContain("decimal(19,4)");
  });

  it("overwrites the same attribute when updateExisting is on, and then warns nothing", () => {
    const plan = planOk(tables([entity("Order")], [attr("Order", "Amount", { dataType: "Decimal (19,4)" })]), { updateExisting: true }, amountInDictionary);
    expect(plan.attributes[0].action).toBe("update");
    expect(warning(plan, "attribute-kept-differs")).toBeUndefined();
  });

  it("keeps an existing description when an update brings no comment for the attribute", () => {
    const state: PlanState = {
      domains: [],
      libraries: [],
      dictionary: [{ id: "d2", name: "Customer ID", aliases: [], type: "string", description: "Unique customer key", precision: null, scale: null, maxLength: 20 }],
    };
    const plan = planOk(tables([entity("Customer")], [attr("Customer", "Customer ID", { comment: "" })]), { updateExisting: true }, state);
    expect(plan.attributes[0]).toMatchObject({ action: "keep", description: "Unique customer key" });
  });
});

describe("buildPlan: library entities", () => {
  const libraryWithOrder: PlanState = {
    domains: [],
    dictionary: [],
    libraries: [
      {
        id: "lib-1",
        name: "Enterprise Schema",
        slug: "enterprise-schema",
        version: "1",
        entities: [{ name: "Order", description: "", category: "Sales", fields: [] }],
      },
    ],
  };

  it("matches a case-only change of a library entity to the same entity: updated in place, not removed and recreated", () => {
    const plan = planOk(tables([entity("order")], [attr("order", "ID")]), {}, libraryWithOrder);
    expect(plan.entities).toHaveLength(1);
    expect(plan.entities[0]).toMatchObject({ name: "Order", action: "update" });
    expect(plan.library.removedEntities).toEqual([]);
  });

  it("removes a library entity that the sheet does not list any more, matched by key", () => {
    const plan = planOk(tables([entity("Customer")], [attr("Customer", "ID")]), {}, libraryWithOrder);
    expect(plan.library.removedEntities).toEqual(["Order"]);
  });

  it("gives a library with no Latin letter a hashed slug, as a domain name gets", () => {
    const plan = planOk(tables([entity("Customer")], [attr("Customer", "ID")]), { libraryName: "企業モデル" });
    expect(plan.library.slug).toMatch(/^item-[a-z0-9]+$/);
    expect(summarize(plan).library.slug).toBe(plan.library.slug);
  });
});

describe("buildPlan: field name style", () => {
  it("names library fields in camelCase by default and keeps the sheet's spelling as the display name", () => {
    const plan = planOk(tables([entity("Customer")], [attr("Customer", "Customer ID"), attr("Customer", "email")]));
    expect(plan.entities[0].fields.map((f) => [f.name, f.displayName])).toEqual([
      ["customerId", "Customer ID"],
      ["email", undefined],
    ]);
    // The enterprise attribute keeps its readable name; the field links to it by that name.
    expect(plan.attributes.map((a) => a.name)).toEqual(["Customer ID", "email"]);
    expect(plan.entities[0].fields[0].dictionaryEntryName).toBe("Customer ID");
  });

  it.each([
    ["snake", "customer_id"],
    ["kebab", "customer-id"],
    ["pascal", "CustomerId"],
    ["keep", "Customer ID"],
  ] as const)("uses the %s style when asked", (fieldNameStyle, expected) => {
    const plan = planOk(tables([entity("Customer")], [attr("Customer", "Customer ID")]), { fieldNameStyle });
    expect(plan.entities[0].fields[0].name).toBe(expected);
    expect(plan.entities[0].fields[0].displayName).toBe(fieldNameStyle === "keep" ? undefined : "Customer ID");
  });

  it("skips a row whose field name another attribute of the entity already has", () => {
    const plan = planOk(tables([entity("Customer")], [attr("Customer", "Order ID"), attr("Customer", "Order-ID")]));
    expect(plan.entities[0].fields.map((f) => f.name)).toEqual(["orderId"]);
    expect(warning(plan, "duplicate-field-name")).toMatchObject({ count: 1 });
  });

  it("skips a row with no letter or digit to name a field with", () => {
    const plan = planOk(tables([entity("Customer")], [attr("Customer", "—"), attr("Customer", "Email")]));
    expect(plan.entities[0].fields.map((f) => f.name)).toEqual(["email"]);
    expect(warning(plan, "junk-row")).toMatchObject({ count: 1 });
  });
});
