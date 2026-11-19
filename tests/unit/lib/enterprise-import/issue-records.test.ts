import { describe, expect, it } from "vitest";

import { buildPlan, ISSUE_TEXT_LIMIT, MAX_ISSUE_RECORDS, summarize, type ImportPlan, type PlanOptions, type PlanState } from "@/lib/enterprise-import/plan";
import type { AttributeRecord, EntityRecord, ImportTables } from "@/lib/enterprise-import/read";

const OPTIONS: PlanOptions = { libraryName: "Enterprise Schema", createDomains: true, updateExisting: false };
const EMPTY: PlanState = { domains: [], dictionary: [], libraries: [] };
const ENTITIES_SOURCE = "model.xlsx / Entities";
const ATTRIBUTES_SOURCE = "model.xlsx / Attributes";

const entity = (name: string, over: Partial<EntityRecord> = {}): EntityRecord => ({ row: 2, name, domain: "", comment: "", ...over });
const attr = (entityName: string, name: string, over: Partial<AttributeRecord> = {}): AttributeRecord => ({
  row: 2,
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

function tables(entities: EntityRecord[] | null, attributes: AttributeRecord[], notes: ImportTables["notes"] = []): ImportTables {
  return {
    sourceName: "model.xlsx",
    entities: entities ? { source: ENTITIES_SOURCE, rows: entities, ignoredColumns: [] } : null,
    attributes: { source: ATTRIBUTES_SOURCE, rows: attributes, ignoredColumns: [] },
    notes,
  };
}

function planOk(t: ImportTables, options: Partial<PlanOptions> = {}, state: PlanState = EMPTY): ImportPlan {
  const result = buildPlan(t, { ...OPTIONS, ...options }, state);
  if (!result.success) throw new Error(`plan refused: ${result.error.code} ${result.error.message}`);
  return result.data;
}

const warning = (plan: ImportPlan, code: string) => plan.warnings.find((w) => w.code === code);

describe("issue records: the row's own values and the line the user sees", () => {
  it("gives a duplicate attribute row its line, its cells and the line of the row it repeats", () => {
    const plan = planOk(
      tables(
        [entity("Customer")],
        [attr("Customer", "ID", { row: 5 }), attr("Customer", "id", { row: 9, dataType: "Integer", primary: true, domain: "Sales", role: "data", comment: "Key" })],
      ),
    );
    const skippedRow = plan.skipped.find((s) => s.code === "duplicate-attribute");
    expect(skippedRow).toEqual({
      table: "attributes",
      code: "duplicate-attribute",
      record: {
        source: ATTRIBUTES_SOURCE,
        line: 9,
        entity: "Customer",
        attribute: "id",
        dataType: "Integer",
        primary: true,
        foreign: false,
        mandatory: false,
        domain: "Sales",
        role: "data",
        comment: "Key",
        note: 'Already in "Customer" at line 5; the first row is kept',
      },
    });
    expect(warning(plan, "duplicate-attribute")?.records[0]).toEqual(skippedRow?.record);
  });

  it("gives an orphan attribute row the attributes source and its line", () => {
    const plan = planOk(tables([entity("Customer")], [attr("Customer", "ID"), attr("Shipment", "Tracking", { row: 7 })]));
    expect(warning(plan, "orphan-attribute")?.records).toEqual([
      expect.objectContaining({ source: ATTRIBUTES_SOURCE, line: 7, entity: "Shipment", attribute: "Tracking", note: expect.stringContaining('"Shipment"') }),
    ]);
  });

  it("gives a duplicate entity row its line and the line of the first row", () => {
    const plan = planOk(tables([entity("Customer", { row: 3 }), entity("customer", { row: 8, comment: "Again" })], [attr("Customer", "ID")]));
    expect(warning(plan, "duplicate-entity")?.records).toEqual([
      expect.objectContaining({ source: ENTITIES_SOURCE, line: 8, entity: "customer", comment: "Again", note: "Already listed at line 3; the first row is kept" }),
    ]);
  });

  it("gives a derived entity its first attribute row, and a domain issue the line of the entity that carries it", () => {
    const derived = planOk(tables(null, [attr("Order", "Total", { row: 4, domain: "Sales" })]));
    expect(warning(derived, "derived-entities")?.records).toEqual([expect.objectContaining({ source: ATTRIBUTES_SOURCE, line: 4, entity: "Order" })]);

    const off = planOk(tables([entity("Customer", { row: 6, domain: "Sales" })], [attr("Customer", "ID")]), { createDomains: false });
    expect(warning(off, "domain-skipped")?.records).toEqual([
      expect.objectContaining({ source: ENTITIES_SOURCE, line: 6, entity: "Customer", domain: "Sales", note: "Not created: domain creation is off" }),
    ]);
  });

  it("gives a type conflict one record per type variant, and marks the variant the import uses", () => {
    const plan = planOk(
      tables(
        [entity("Customer"), entity("Order"), entity("Account")],
        [attr("Customer", "Code", { row: 3, dataType: "Integer" }), attr("Order", "Code", { row: 4, dataType: "Number (3)" }), attr("Account", "Code", { row: 5, dataType: "Varchar(9)" })],
      ),
    );
    const conflict = warning(plan, "type-conflict");
    expect(conflict?.count).toBe(1);
    expect(conflict?.records).toEqual([
      expect.objectContaining({ line: 3, entity: "Customer, Order", attribute: "Code", dataType: "Integer", note: "Mapped to integer (2 rows); used" }),
      expect.objectContaining({ line: 5, entity: "Account", attribute: "Code", dataType: "Varchar(9)", note: "Mapped to string(9) (1 row); not used" }),
    ]);
  });

  it("gives a read note its file or sheet and, when a record is named, its line", () => {
    const plan = planOk(
      tables([entity("Customer")], [attr("Customer", "ID")], [
        { source: "model.csv", line: 7, message: "1 record(s) did not parse cleanly: Quotes" },
        { source: "model.xlsx / Notes", line: null, message: "Columns past 256 were not read" },
      ]),
    );
    expect(warning(plan, "read-note")?.records).toEqual([
      expect.objectContaining({ source: "model.csv", line: 7, note: "1 record(s) did not parse cleanly: Quotes" }),
      expect.objectContaining({ source: "model.xlsx / Notes", line: null, note: "Columns past 256 were not read" }),
    ]);
  });

  it("cuts every cell of a record to the text limit", () => {
    const long = "x".repeat(ISSUE_TEXT_LIMIT + 50);
    const plan = planOk(tables([entity("Customer")], [attr("Customer", "ID"), attr("Customer", "ID", { row: 3, comment: long })]));
    const record = plan.skipped[0].record;
    expect(record.comment).toHaveLength(ISSUE_TEXT_LIMIT);
    expect(record.comment.endsWith("…")).toBe(true);
  });
});

describe("issue records: caps and counts", () => {
  it("keeps at most MAX_ISSUE_RECORDS records per warning and counts every item", () => {
    const rows = Array.from({ length: MAX_ISSUE_RECORDS + 20 }, (_, i) => attr("Customer", `Field ${i}`, { row: i + 2, dataType: "Geometry" }));
    const plan = planOk(tables([entity("Customer")], rows));
    const unknown = warning(plan, "unknown-type");
    expect(unknown?.count).toBe(MAX_ISSUE_RECORDS + 20);
    expect(unknown?.recordCount).toBe(MAX_ISSUE_RECORDS + 20);
    expect(unknown?.records).toHaveLength(MAX_ISSUE_RECORDS);
    const report = summarize(plan);
    expect(report.warnings.find((w) => w.code === "unknown-type")?.records).toHaveLength(MAX_ISSUE_RECORDS);
  });

  it("keeps the first MAX_ISSUE_RECORDS skipped rows in the report and counts all of them", () => {
    const rows = [attr("Customer", "ID"), ...Array.from({ length: MAX_ISSUE_RECORDS + 3 }, (_, i) => attr("Shipment", `S${i}`, { row: i + 3 }))];
    const report = summarize(planOk(tables([entity("Customer")], rows)));
    expect(report.skipped).toHaveLength(MAX_ISSUE_RECORDS);
    expect(report.skippedTotal).toBe(MAX_ISSUE_RECORDS + 3);
    expect(report.counts.attributes.skip).toBe(MAX_ISSUE_RECORDS + 3);
  });
});

describe("the type mapping counts the rows that will be imported", () => {
  it("leaves skipped rows out of the histogram and lists their types apart", () => {
    const state: PlanState = {
      ...EMPTY,
      dictionary: [{ id: "d1", name: "Old", aliases: ["Legacy"], type: "string", description: "", precision: null, scale: null, maxLength: null }],
    };
    const plan = planOk(
      tables(
        [entity("Customer")],
        [
          attr("Customer", "Name", { dataType: "Varchar(10)" }),
          attr("Customer", "Legacy", { dataType: "Geometry", row: 3 }),
          attr("", "Orphan", { dataType: "Geometry", row: 4 }),
        ],
      ),
      {},
      state,
    );
    expect(plan.typeMapping).toEqual([{ source: "Varchar(10)", mapped: "string(10)", known: true, count: 1 }]);
    expect(plan.skippedTypeMapping).toEqual([{ source: "Geometry", mapped: "string", known: false, count: 2 }]);
    expect(summarize(plan).skippedTypeMapping).toEqual(plan.skippedTypeMapping);
  });
});
