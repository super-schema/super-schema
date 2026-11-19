import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";

import { workbookExpansionProblem } from "@/lib/enterprise-import/archive";
import { MAX_ENTITY_ROWS, isLegacyWorkbook, readImportFiles } from "@/lib/enterprise-import/read";

// The upload guards of the enterprise import: the workbook archive is inflated under a cap before the parser loads it, a binary .xls is
// refused by name, a sheet is read up to a column and row limit, a sheet whose name is taken is not used as a second table of its kind.

const enc = (text: string) => new TextEncoder().encode(text);

async function workbookBytes(build: (wb: ExcelJS.Workbook) => void): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  build(wb);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

describe("workbookExpansionProblem", () => {
  it("refuses bytes that are not a zip archive", () => {
    expect(workbookExpansionProblem(enc("not a workbook at all"))).toEqual({ reason: "not_readable" });
  });

  it("accepts an ordinary workbook under the default limits", async () => {
    const bytes = await workbookBytes((wb) => {
      wb.addWorksheet("Attributes").addRow(["Entity", "Attribute", "Data Type"]);
    });
    expect(workbookExpansionProblem(bytes)).toBeNull();
  });

  it("refuses a workbook whose parts would inflate past the per-part cap, before the parser sees it", async () => {
    const bytes = await workbookBytes((wb) => {
      const ws = wb.addWorksheet("Attributes");
      for (let i = 0; i < 200; i += 1) ws.addRow(["Customer", `Attribute ${i}`, "Varchar(20)"]);
    });
    expect(workbookExpansionProblem(bytes, { total: 1_000_000, part: 1_000 })).toEqual({ reason: "too_large" });
    expect(workbookExpansionProblem(bytes, { total: 1_000, part: 1_000_000 })).toEqual({ reason: "too_large" });
  });
});

describe("readImportFiles: upload guards", () => {
  it("names a binary .xls file and asks for .xlsx, instead of reading it as text", async () => {
    const legacy = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Uint8Array(64)]);
    expect(isLegacyWorkbook({ name: "old.xls", data: legacy })).toBe(true);
    const result = await readImportFiles([{ name: "old.xls", data: legacy }]);
    expect(result).toMatchObject({ success: false, error: { code: "INVALID_WORKBOOK", suggestedFix: expect.stringContaining(".xlsx") } });
    expect(result).toMatchObject({ success: false, error: { message: expect.stringContaining("97-2003") } });
  });

  it("reads a sheet with a value far to the right without materializing the grid, and notes the columns it did not read", async () => {
    const bytes = await workbookBytes((wb) => {
      const ws = wb.addWorksheet("Attributes");
      ws.addRow(["Entity", "Attribute", "Data Type"]);
      ws.addRow(["Customer", "Customer ID", "Integer"]);
      ws.getCell(2, 16384).value = "stray value at the last column";
    });
    const result = await readImportFiles([{ name: "model.xlsx", data: bytes }]);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.attributes.rows).toEqual([expect.objectContaining({ entity: "Customer", name: "Customer ID", dataType: "Integer" })]);
    expect(result.data.notes).toContainEqual(
      expect.objectContaining({ source: "model.xlsx / Attributes", line: null, message: "Columns past 256 were not read" }),
    );
  });

  it("refuses an entities table with more rows than a table may hold, before any row is mapped", async () => {
    const attributes = enc("Entity,Attribute,Data Type\nCustomer,Customer ID,Integer\n");
    const entityLines = ["Name,Domain"];
    for (let i = 0; i < MAX_ENTITY_ROWS + 1; i += 1) entityLines.push(`Entity ${i},Sales`);
    const result = await readImportFiles([
      { name: "attributes.csv", data: attributes },
      { name: "entities.csv", data: enc(entityLines.join("\n")) },
    ]);
    expect(result).toMatchObject({ success: false, error: { code: "TOO_MANY_ROWS" } });
  });

  it("does not take a stray sheet with a Name column as the Entities table when the workbook names one", async () => {
    const bytes = await workbookBytes((wb) => {
      wb.addWorksheet("Entities").addRows([
        ["Name", "Domain"],
        ["Customer", "Sales"],
      ]);
      wb.addWorksheet("Attributes").addRows([
        ["Entity", "Attribute", "Data Type"],
        ["Customer", "Customer ID", "Integer"],
      ]);
      wb.addWorksheet("Glossary").addRows([
        ["Name", "Definition"],
        ["Term", "A word the business uses"],
      ]);
    });
    const result = await readImportFiles([{ name: "model.xlsx", data: bytes }]);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.entities?.rows.map((r) => r.name)).toEqual(["Customer"]);
    expect(result.data.notes).toEqual([expect.objectContaining({ source: "model.xlsx / Glossary", line: null, message: expect.stringMatching(/^Not used:/) })]);
  });

  it("still takes a sheet by its headers when the workbook has no sheet of that kind by name", async () => {
    const bytes = await workbookBytes((wb) => {
      wb.addWorksheet("Things").addRows([
        ["Name", "Domain"],
        ["Customer", "Sales"],
      ]);
      wb.addWorksheet("Attributes").addRows([
        ["Entity", "Attribute", "Data Type"],
        ["Customer", "Customer ID", "Integer"],
      ]);
    });
    const result = await readImportFiles([{ name: "model.xlsx", data: bytes }]);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.entities?.rows.map((r) => r.name)).toEqual(["Customer"]);
  });
});
