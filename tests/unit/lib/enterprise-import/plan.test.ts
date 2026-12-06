import { describe, expect, it } from "vitest";

import { buildPlan, summarize, type PlanOptions, type PlanState } from "@/lib/enterprise-import/plan";
import type { AttributeRecord, EntityRecord, ImportTables } from "@/lib/enterprise-import/read";

// Field names are kept as the sheet spells them here; the field name styles are covered in plan-rules.test.ts.
const OPTIONS: PlanOptions = { libraryName: "Enterprise Schema", createDomains: true, updateExisting: false, fieldNameStyle: "keep" };
const EMPTY: PlanState = { domains: [], dictionary: [], libraries: [] };

let row = 1;
const entity = (name: string, over: Partial<EntityRecord> = {}): EntityRecord => ({ row: ++row, name, domain: "", comment: "", ...over });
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

function planOk(t: ImportTables, options: Partial<PlanOptions> = {}, state: PlanState = EMPTY) {
  const result = buildPlan(t, { ...OPTIONS, ...options }, state);
  if (!result.success) throw new Error(`plan refused: ${result.error.code} ${result.error.message}`);
  return result.data;
}

const warning = (plan: ReturnType<typeof planOk>, code: string) => plan.warnings.find((w) => w.code === code);

describe("buildPlan: entities and junk rows", () => {
  it("builds an entity per Entities row with its fields, flags and domain, and creates the domain", () => {
    const plan = planOk(
      tables(
        [entity("Customer", { domain: "Sales", comment: "A buyer" })],
        [
          attr("Customer", "Customer ID", { dataType: "Number (10)", primary: true, mandatory: true, role: "reference", comment: "Unique id" }),
          attr("Customer", "Email", { dataType: "Variable characters (120)", comment: "Contact" }),
        ],
      ),
    );
    expect(plan.entities).toEqual([
      {
        name: "Customer",
        description: "A buyer",
        category: "Sales",
        action: "create",
        fields: [
          {
            name: "Customer ID",
            type: "integer",
            nullable: false,
            isKey: true,
            isForeignKey: false,
            role: "reference",
            description: "Unique id",
            dictionaryEntryName: "Customer ID",
          },
          {
            name: "Email",
            type: "string",
            maxLength: 120,
            nullable: true,
            isKey: false,
            isForeignKey: false,
            description: "Contact",
            dictionaryEntryName: "Email",
          },
        ],
      },
    ]);
    expect(plan.domains).toEqual([{ name: "Sales", action: "create", entityCount: 1 }]);
    expect(plan.attributes.map((a) => [a.name, a.action])).toEqual([
      ["Customer ID", "create"],
      ["Email", "create"],
    ]);
  });

  it("skips and reports junk rows: no name, no entity, an entity the sheet does not list, a repeated entity and a repeated attribute", () => {
    const plan = planOk(
      tables(
        [entity("Customer"), entity("customer"), entity("Order"), entity("")],
        [
          attr("Customer", "ID"),
          attr("Customer", "  "),
          attr("", "Orphan Name"),
          attr("Shipment", "Tracking"),
          attr("Customer", "id"),
          attr("Order", "Total"),
        ],
      ),
    );
    const codes = plan.skipped.map((s) => s.code).sort();
    expect(codes).toEqual(["duplicate-attribute", "duplicate-entity", "junk-row", "junk-row", "junk-row", "orphan-attribute"]);
    expect(warning(plan, "orphan-attribute")?.count).toBe(1);
    expect(warning(plan, "orphan-attribute")?.records[0]).toMatchObject({ entity: "Shipment", attribute: "Tracking", note: expect.stringContaining("Shipment") });
    expect(warning(plan, "duplicate-entity")?.count).toBe(1);
    expect(warning(plan, "junk-row")?.count).toBe(3);
    // The skipped entity row is not an entity; the attribute of the first Customer is kept.
    expect(plan.entities.map((e) => e.name)).toEqual(["Customer", "Order"]);
    expect(plan.entities[0].fields.map((f) => f.name)).toEqual(["ID"]);
  });

  it("refuses an import in which no attribute row can be placed", () => {
    const result = buildPlan(tables([entity("Customer")], [attr("Shipment", "Tracking")]), OPTIONS, EMPTY);
    expect(result).toMatchObject({ success: false, error: { code: "NOTHING_TO_IMPORT" } });
  });

  it("derives entities from the attribute rows when there is no Entities table, the domain being the most frequent one", () => {
    const plan = planOk(
      tables(null, [
        attr("Order", "Order ID", { domain: "Sales" }),
        attr("Order", "Total", { domain: "Sales" }),
        attr("Order", "Currency", { domain: "Finance" }),
        attr("Account", "Account ID", { domain: "Finance" }),
      ]),
    );
    expect(plan.derivedEntities).toBe(true);
    expect(plan.entities.map((e) => [e.name, e.category, e.description])).toEqual([
      ["Order", "Sales", ""],
      ["Account", "Finance", ""],
    ]);
    expect(warning(plan, "derived-entities")?.count).toBe(2);
  });
});

describe("buildPlan: enterprise attributes", () => {
  it("takes the most frequent mapped type across entities, and the widest on a tie, warning with the variants", () => {
    const plan = planOk(
      tables(
        [entity("Customer"), entity("Order"), entity("Account")],
        [
          attr("Customer", "Code", { dataType: "Number (10)" }),
          attr("Order", "Code", { dataType: "Integer" }),
          attr("Account", "Code", { dataType: "Varchar(20)" }),
          attr("Customer", "Label", { dataType: "Varchar(20)" }),
          attr("Order", "Label", { dataType: "Varchar(50)" }),
        ],
      ),
    );
    const code = plan.attributes.find((a) => a.name === "Code");
    expect(code?.mapped).toEqual({ type: "integer", known: true });
    expect(code?.entityCount).toBe(3);
    const label = plan.attributes.find((a) => a.name === "Label");
    expect(label?.mapped).toEqual({ type: "string", maxLength: 50, known: true });
    const conflict = warning(plan, "type-conflict");
    // Two attributes conflict; each has one record per type variant, with the entities that use it.
    expect(conflict?.count).toBe(2);
    expect(conflict?.recordCount).toBe(4);
    expect(conflict?.records.filter((r) => r.attribute === "Code").map((r) => [r.entity, r.note])).toEqual([
      ["Customer, Order", "Mapped to integer (2 rows); used"],
      ["Account", "Mapped to string(20) (1 row); not used"],
    ]);
  });

  it("takes the most frequent non-empty description, and warns when they differ", () => {
    const plan = planOk(
      tables(
        [entity("Customer"), entity("Order"), entity("Account")],
        [
          attr("Customer", "Status", { comment: "Current state" }),
          attr("Order", "Status", { comment: "Current state" }),
          attr("Account", "Status", { comment: "Lifecycle" }),
          attr("Account", "Note", { comment: "" }),
        ],
      ),
    );
    expect(plan.attributes.find((a) => a.name === "Status")?.description).toBe("Current state");
    expect(warning(plan, "description-conflict")?.count).toBe(1);
  });

  it("warns about unknown types, keeps the row as string, and lists the type mapping of every source text", () => {
    const plan = planOk(
      tables([entity("Customer")], [attr("Customer", "Shape", { dataType: "Geometry" }), attr("Customer", "Name", { dataType: "" }), attr("Customer", "ID", { dataType: "Number" })]),
    );
    expect(warning(plan, "unknown-type")?.count).toBe(2);
    expect(plan.entities[0].fields.find((f) => f.name === "Shape")?.type).toBe("string");
    expect(plan.typeMapping.find((t) => t.source === "Geometry")).toEqual({ source: "Geometry", mapped: "string", known: false, count: 1 });
    expect(plan.typeMapping.find((t) => t.source === "(empty)")?.known).toBe(false);
  });

  it("imports an out-of-range limit as a string with an unknown-type warning, so every library field still parses", () => {
    const plan = planOk(
      tables([entity("Account")], [attr("Account", "Share", { dataType: "Number (0,0)" }), attr("Account", "Code", { dataType: "Decimal (2,5)" })]),
    );
    expect(warning(plan, "unknown-type")?.count).toBe(2);
    const fields = plan.entities[0].fields;
    expect(fields.map((f) => [f.name, f.type])).toEqual([
      ["Share", "string"],
      ["Code", "string"],
    ]);
    // What the library stores must parse back (getTenantLibraryTemplates drops an entity whose fields do not).
    for (const f of fields) expect(f.precision === undefined || f.precision >= 1).toBe(true);
    expect(plan.attributes.every((a) => a.mapped.type !== "decimal" || (a.mapped.precision ?? 0) >= (a.mapped.scale ?? 0))).toBe(true);
  });

  it("keeps existing entries by default, and overwrites them when updateExisting is on", () => {
    const state: PlanState = {
      ...EMPTY,
      dictionary: [{ id: "d1", name: "Email", aliases: [], type: "string", description: "Old", precision: null, scale: null, maxLength: 50 }],
    };
    const t = tables([entity("Customer")], [attr("Customer", "email", { dataType: "Varchar(120)", comment: "Contact" })]);
    const kept = planOk(t, {}, state).attributes[0];
    expect(kept).toMatchObject({ name: "Email", action: "keep", existingId: "d1" });
    const updated = planOk(t, { updateExisting: true }, state).attributes[0];
    expect(updated).toMatchObject({ name: "Email", action: "update", existingId: "d1", description: "Contact" });
    expect(updated.mapped).toEqual({ type: "string", maxLength: 120, known: true });
  });

  it("skips an attribute whose name is already an alias of another dictionary entry", () => {
    const state: PlanState = {
      ...EMPTY,
      dictionary: [{ id: "d1", name: "Customer Number", aliases: ["Client"], type: "string", description: "", precision: null, scale: null, maxLength: null }],
    };
    const plan = planOk(tables([entity("Order")], [attr("Order", "Client"), attr("Order", "Total", { dataType: "Money" })]), {}, state);
    expect(plan.attributes.map((a) => a.name)).toEqual(["Total"]);
    expect(plan.skipped).toEqual([expect.objectContaining({ table: "attributes", code: "attribute-alias-conflict" })]);
    expect(plan.entities[0].fields.map((f) => f.name)).toEqual(["Total"]);
  });
});

describe("buildPlan: domains", () => {
  it("warns about near-duplicate domain names (case, plural) and does not merge them", () => {
    const plan = planOk(
      tables(
        [entity("Case A", { domain: "Case" }), entity("Case B", { domain: "Cases" }), entity("Case C", { domain: "case" })],
        [attr("Case A", "ID"), attr("Case B", "ID"), attr("Case C", "ID")],
      ),
    );
    // "case" has the same address as "Case" (createDomainRow would refuse it as a duplicate), so it is skipped, not created.
    expect(plan.domains.map((d) => [d.name, d.action])).toEqual([
      ["Case", "create"],
      ["Cases", "create"],
      ["case", "skip"],
    ]);
    expect(plan.domains[2].reason).toContain("Case");
    // One record per spelling, each with its own entity count and the spellings it looks like.
    const near = warning(plan, "near-duplicate-domain");
    expect(near?.records.map((r) => r.domain)).toEqual(["Case", "Cases", "case"]);
    expect(near?.records[1].note).toContain('"Case" (1 entity)');
  });

  it("counts a near-duplicate domain once, even when it is also near an existing domain", () => {
    // "Case" looks like the planned "Cases" and like the existing "Cases": one item for "Case", one for "Cases".
    const state: PlanState = { ...EMPTY, domains: [{ name: "Cases", slug: "cases" }] };
    const plan = planOk(
      tables([entity("Case A", { domain: "Case" }), entity("Case B", { domain: "Cases" })], [attr("Case A", "ID"), attr("Case B", "ID")]),
      {},
      state,
    );
    const near = warning(plan, "near-duplicate-domain");
    expect(near?.count).toBe(2);
    expect(near?.records.map((r) => r.domain)).toEqual(["Case", "Cases"]);
  });

  it("keeps an existing domain by its name (case-insensitive) and warns about a case difference", () => {
    const state: PlanState = { ...EMPTY, domains: [{ name: "Sales", slug: "sales" }] };
    const plan = planOk(tables([entity("Customer", { domain: "sales" })], [attr("Customer", "ID")]), {}, state);
    expect(plan.domains).toEqual([{ name: "Sales", action: "keep", entityCount: 1 }]);
    expect(warning(plan, "near-duplicate-domain")?.records[0]).toMatchObject({ domain: "sales", note: expect.stringContaining('Differs in case from the existing domain "Sales"') });
  });

  it("does not create a missing domain when domain creation is off, and entities keep their subject area", () => {
    const plan = planOk(tables([entity("Customer", { domain: "Sales" })], [attr("Customer", "ID")]), { createDomains: false });
    expect(plan.domains).toEqual([{ name: "Sales", action: "skip", reason: "domain creation is off", entityCount: 1 }]);
    expect(plan.entities[0].category).toBe("Sales");
    expect(summarize(plan).counts.domains).toEqual({ create: 0, update: 0, keep: 0, skip: 1 });
  });

  it("refuses to create a domain whose address is taken by an existing domain", () => {
    const state: PlanState = { ...EMPTY, domains: [{ name: "Order Data", slug: "order-data" }] };
    const plan = planOk(tables([entity("Order", { domain: "order-data" })], [attr("Order", "ID")]), {}, state);
    expect(plan.domains[0]).toMatchObject({ action: "skip" });
    expect(plan.domains[0].reason).toContain("Order Data");
  });
});

describe("buildPlan: the library", () => {
  it("creates a new library named by the user, and counts its entities in the report", () => {
    const plan = planOk(tables([entity("Customer")], [attr("Customer", "ID")]));
    expect(plan.library).toMatchObject({ action: "create", id: null, name: "Enterprise Schema", slug: "enterprise-schema", version: "1", removedEntities: [] });
    expect(summarize(plan).counts.entities).toEqual({ create: 1, update: 0, keep: 0, skip: 0, removed: 0 });
  });

  it("refuses a name that belongs to a built-in source, in any spelling of its slug", () => {
    for (const libraryName of ["Financial", "schema.org", "Healthcare FHIR", "healthcare-fhir"]) {
      const result = buildPlan(tables([entity("Customer")], [attr("Customer", "ID")]), { ...OPTIONS, libraryName }, EMPTY);
      expect(result.success, libraryName).toBe(false);
      if (!result.success) expect(["LIBRARY_NAME_RESERVED"]).toContain(result.error.code);
    }
  });

  it("refuses an empty name or one with no letter or digit", () => {
    expect(buildPlan(tables([entity("C")], [attr("C", "ID")]), { ...OPTIONS, libraryName: "   " }, EMPTY)).toMatchObject({
      success: false,
      error: { code: "LIBRARY_NAME_INVALID" },
    });
    expect(buildPlan(tables([entity("C")], [attr("C", "ID")]), { ...OPTIONS, libraryName: "!!!" }, EMPTY)).toMatchObject({
      success: false,
      error: { code: "LIBRARY_NAME_INVALID" },
    });
  });

  it("replaces an existing library with the same slug: entities kept or updated, the missing ones removed, version bumped", () => {
    const state: PlanState = {
      ...EMPTY,
      libraries: [
        {
          id: "lib1",
          name: "Enterprise Schema",
          slug: "enterprise-schema",
          version: "3",
          entities: [
            { name: "Customer", description: "", category: "Sales", fields: [] },
            { name: "Retired", description: "", category: null, fields: [] },
          ],
        },
      ],
    };
    const plan = planOk(tables([entity("Customer", { domain: "Sales" }), entity("Order")], [attr("Customer", "ID"), attr("Order", "ID")]), {}, state);
    expect(plan.library).toMatchObject({ action: "update", id: "lib1", version: "4", removedEntities: ["Retired"] });
    expect(plan.entities.map((e) => [e.name, e.action])).toEqual([
      ["Customer", "update"],
      ["Order", "create"],
    ]);
    expect(summarize(plan).counts.entities).toEqual({ create: 1, update: 1, keep: 0, skip: 0, removed: 1 });
  });

  it("keeps an entity unchanged when its fields and description are the same", () => {
    const t = tables([entity("Customer", { domain: "Sales" })], [attr("Customer", "ID", { dataType: "Integer" })]);
    const first = planOk(t);
    const state: PlanState = {
      ...EMPTY,
      libraries: [
        {
          id: "lib1",
          name: "Enterprise Schema",
          slug: "enterprise-schema",
          version: "1",
          entities: [{ name: "Customer", description: "", category: "Sales", fields: first.entities[0].fields }],
        },
      ],
    };
    expect(planOk(t, {}, state).entities[0].action).toBe("keep");
  });

  it("uses the library it was asked to replace by id, and refuses an id it does not have", () => {
    const state: PlanState = {
      ...EMPTY,
      libraries: [{ id: "lib9", name: "Old Name", slug: "old-name", version: "1", entities: [] }],
    };
    const plan = planOk(tables([entity("Customer")], [attr("Customer", "ID")]), { libraryId: "lib9" }, state);
    expect(plan.library).toMatchObject({ action: "update", id: "lib9", name: "Enterprise Schema", slug: "enterprise-schema" });
    expect(buildPlan(tables([entity("Customer")], [attr("Customer", "ID")]), { ...OPTIONS, libraryId: "missing" }, state)).toMatchObject({
      success: false,
      error: { code: "LIBRARY_NOT_FOUND" },
    });
  });

  it("refuses a name another library already has", () => {
    const state: PlanState = {
      ...EMPTY,
      libraries: [{ id: "other", name: "Enterprise  Schema", slug: "enterprise-schema-2", version: "1", entities: [] }],
    };
    const result = buildPlan(tables([entity("Customer")], [attr("Customer", "ID")]), OPTIONS, state);
    expect(result.success).toBe(true);
    const clash: PlanState = {
      ...EMPTY,
      libraries: [{ id: "other", name: "Enterprise Schema", slug: "something-else", version: "1", entities: [] }],
    };
    expect(buildPlan(tables([entity("Customer")], [attr("Customer", "ID")]), { ...OPTIONS, libraryId: null }, clash)).toMatchObject({
      success: false,
      error: { code: "LIBRARY_NAME_TAKEN" },
    });
  });
});
