import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";

import { MAX_ATTRIBUTE_ROWS, MAX_IMPORT_BYTES, cellText, detectDelimiter, parseCsv, readImportFiles } from "@/lib/enterprise-import/read";

const enc = (text: string) => new TextEncoder().encode(text);

/** A workbook built in the test: the sheets are the rows given, the first row is the header. */
async function workbook(sheets: Record<string, ExcelJS.CellValue[][]>): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(sheets)) {
    const ws = wb.addWorksheet(name);
    for (const row of rows) ws.addRow(row);
  }
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

describe("cellText", () => {
  it("reads plain values as text", () => {
    expect(cellText("  Customer ")).toBe("Customer");
    expect(cellText(42)).toBe("42");
    expect(cellText(true)).toBe("true");
    expect(cellText(null)).toBe("");
    expect(cellText(undefined)).toBe("");
    expect(cellText(new Date("2026-11-18T00:00:00.000Z"))).toBe("2026-11-18T00:00:00.000Z");
  });

  it("joins rich text, takes a formula's result and a hyperlink's text", () => {
    expect(cellText({ richText: [{ text: "Variable " }, { text: "characters (20)" }] })).toBe("Variable characters (20)");
    expect(cellText({ formula: "\"Text\"", result: "Text" })).toBe("Text");
    expect(cellText({ formula: "A1", result: { richText: [{ text: "Money" }] } })).toBe("Money");
    expect(cellText({ text: "Customer", hyperlink: "https://example.test/customer" })).toBe("Customer");
    expect(cellText({ error: "#N/A" })).toBe("");
  });
});

describe("CSV parsing", () => {
  it("detects the delimiter from the header line: comma, semicolon or tab", () => {
    expect(detectDelimiter("Entity,Attribute,Data Type\nCustomer,ID,Integer")).toBe(",");
    expect(detectDelimiter("Entity;Attribute;Data Type\nCustomer;ID;Integer")).toBe(";");
    expect(detectDelimiter("Entity\tAttribute\tData Type\nCustomer\tID\tInteger")).toBe("\t");
    expect(detectDelimiter("Single\nvalue")).toBe(",");
  });

  it("keeps quoted multi-line cells in one record", () => {
    const { records, problems } = parseCsv('A,B\n1,"first line\nsecond line"\n2,plain\n');
    expect(problems).toEqual([]);
    expect(records[1]).toEqual(["1", "first line\nsecond line"]);
    expect(records[2]).toEqual(["2", "plain"]);
  });
});

describe("readImportFiles", () => {
  it("reads a workbook with an Entities sheet and an Attributes sheet, matching names and synonyms", async () => {
    const data = await workbook({
      Entities: [
        ["Entity", "Subject Area", "Definition", "Owner"],
        ["Customer", "Sales", "A buyer", "ops"],
      ],
      Columns: [
        ["Entity", "Attribute Name", "Type", "Primary Key", "Required", "Function", "Description", "Note"],
        ["Customer", "Customer ID", "Number (10)", "Y", "yes", "reference", "Unique id", "x"],
        ["Customer", "Email", { richText: [{ text: "Variable " }, { text: "characters (120)" }] }, "", "false", "", "Contact", ""],
        ["", "", "", "", "", "", "", ""],
      ],
    });
    const result = await readImportFiles([{ name: "model.xlsx", data }]);
    expect(result.success).toBe(true);
    if (!result.success) return;
    const { entities, attributes, sourceName } = result.data;
    expect(sourceName).toBe("model.xlsx");
    expect(entities?.rows).toEqual([{ row: 2, name: "Customer", domain: "Sales", comment: "A buyer" }]);
    expect(entities?.ignoredColumns).toEqual(["Owner"]);
    expect(attributes.source).toBe("model.xlsx / Columns");
    expect(attributes.ignoredColumns).toEqual(["Note"]);
    expect(attributes.rows).toHaveLength(2);
    expect(attributes.rows[0]).toEqual({
      row: 2,
      entity: "Customer",
      name: "Customer ID",
      dataType: "Number (10)",
      primary: true,
      foreign: false,
      mandatory: true,
      domain: "",
      role: "reference",
      comment: "Unique id",
    });
    expect(attributes.rows[1].dataType).toBe("Variable characters (120)");
    expect(attributes.rows[1].mandatory).toBe(false);
  });

  it("reads a workbook without an Entities sheet (entities are derived)", async () => {
    const data = await workbook({
      Attributes: [
        ["Entity", "Attribute", "Data Type"],
        ["Order", "Total", "Money"],
      ],
    });
    const result = await readImportFiles([{ name: "orders.xlsx", data }]);
    expect(result.success && result.data.entities).toBe(null);
  });

  it("reads one attributes CSV with a BOM, a semicolon delimiter and a multi-line quoted comment", async () => {
    const csv =
      "﻿Entity;Attribute;Data Type;Mandatory;Comment\n" +
      'Customer;Customer ID;Number (10);Y;"Unique id.\nAssigned at sign-up"\n' +
      "Customer;Email;Variable characters (120);X;Contact address\n";
    const result = await readImportFiles([{ name: "attributes.csv", data: enc(csv) }]);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.entities).toBe(null);
    const rows = result.data.attributes.rows;
    expect(rows).toHaveLength(2);
    expect(rows[0].comment).toBe("Unique id.\nAssigned at sign-up");
    expect(rows[0].mandatory).toBe(true);
    expect(rows[0].row).toBe(2);
    // The second record is numbered after the header and the multi-line record: record 3.
    expect(rows[1]).toMatchObject({ entity: "Customer", name: "Email", dataType: "Variable characters (120)", mandatory: true, row: 3 });
  });

  it("takes both CSV files by their headers, whatever their names, with a tab delimiter for entities", async () => {
    const entities = enc("Name\tDomain\tComment\nCustomer\tSales\tA buyer\n");
    const attributes = enc("Entity,Attribute,Data Type,Primary Key\nCustomer,Customer ID,Integer,X\n");
    const result = await readImportFiles([
      { name: "a.csv", data: attributes },
      { name: "b.tsv", data: entities },
    ]);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.entities?.rows).toEqual([{ row: 2, name: "Customer", domain: "Sales", comment: "A buyer" }]);
    expect(result.data.attributes.rows[0].primary).toBe(true);
    expect(result.data.sourceName).toBe("a.csv, b.tsv");
  });

  it("refuses a file set without an attributes table, with two attributes tables, or a workbook with other files", async () => {
    const entitiesOnly = await readImportFiles([{ name: "e.csv", data: enc("Name,Domain\nCustomer,Sales\n") }]);
    expect(entitiesOnly).toMatchObject({ success: false, error: { code: "NO_ATTRIBUTES" } });

    const twoAttributes = await readImportFiles([
      { name: "a.csv", data: enc("Entity,Attribute,Data Type\nC,ID,Integer\n") },
      { name: "b.csv", data: enc("Entity,Attribute,Data Type\nC,Name,Text\n") },
    ]);
    expect(twoAttributes).toMatchObject({ success: false, error: { code: "AMBIGUOUS_TABLES" } });

    const mixed = await readImportFiles([
      { name: "m.xlsx", data: await workbook({ Attributes: [["Entity", "Attribute", "Data Type"]] }) },
      { name: "a.csv", data: enc("Entity,Attribute,Data Type\nC,ID,Integer\n") },
    ]);
    expect(mixed).toMatchObject({ success: false, error: { code: "INVALID_IMPORT" } });
  });

  it("refuses a CSV attributes table that lacks the Data Type column, naming it", async () => {
    const result = await readImportFiles([{ name: "a.csv", data: enc("Entity,Attribute\nCustomer,ID\n") }]);
    expect(result).toMatchObject({ success: false, error: { code: "MISSING_COLUMN" } });
    if (!result.success) expect(result.error.message).toContain("Data Type");
  });

  it("refuses more than 10 MB in total, and more than 50 000 attribute rows", async () => {
    const big = new Uint8Array(MAX_IMPORT_BYTES + 1);
    expect(await readImportFiles([{ name: "big.csv", data: big }])).toMatchObject({ success: false, error: { code: "FILE_TOO_LARGE" } });

    const rows = ["Entity,Attribute,Data Type"];
    for (let i = 0; i < MAX_ATTRIBUTE_ROWS + 1; i++) rows.push(`E${i % 10},A${i},Integer`);
    const tooMany = await readImportFiles([{ name: "many.csv", data: enc(rows.join("\n")) }]);
    expect(tooMany).toMatchObject({ success: false, error: { code: "TOO_MANY_ROWS" } });
  });

  it("refuses no file at all", async () => {
    expect(await readImportFiles([])).toMatchObject({ success: false, error: { code: "NO_FILE" } });
  });
});
