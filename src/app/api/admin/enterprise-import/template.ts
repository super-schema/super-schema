/**
 * The blank templates of the enterprise model import (spec §5, §8): an Excel workbook with the two sheets, or the attributes CSV's header
 * line. Headers are the canonical names that `src/lib/enterprise-import/headers.ts` matches (a synonym or the canonical name both work).
 * No rows: the template documents the columns only.
 */
import ExcelJS from "exceljs";

export const ENTITY_TEMPLATE_HEADERS = ["Name", "Domain", "Comment"] as const;
export const ATTRIBUTE_TEMPLATE_HEADERS = [
  "Entity",
  "Attribute",
  "Data Type",
  "Primary Identifier",
  "Foreign Identifier",
  "Mandatory",
  "Domain",
  "Function",
  "Comment",
] as const;

/** The attributes CSV's header line (with a byte order mark, so spreadsheet programs read it as UTF-8). */
export function blankAttributesCsv(): string {
  return `﻿${ATTRIBUTE_TEMPLATE_HEADERS.join(",")}\r\n`;
}

/** The workbook: an Entities sheet and an Attributes sheet, each with its header row in bold. */
export async function blankTemplateWorkbook(): Promise<Uint8Array<ArrayBuffer>> {
  const workbook = new ExcelJS.Workbook();
  workbook.created = new Date(0);
  const entities = workbook.addWorksheet("Entities");
  // `columns` writes the header row itself (row 1).
  entities.columns = ENTITY_TEMPLATE_HEADERS.map((header) => ({ header, width: header === "Comment" ? 48 : 24 }));
  entities.getRow(1).font = { bold: true };
  const attributes = workbook.addWorksheet("Attributes");
  attributes.columns = ATTRIBUTE_TEMPLATE_HEADERS.map((header) => ({ header, width: header === "Comment" ? 48 : 20 }));
  attributes.getRow(1).font = { bold: true };
  // exceljs types its output with the Buffer of its own Node typings; the bytes are the same.
  const written = (await workbook.xlsx.writeBuffer()) as unknown as Uint8Array;
  // Copied into an ArrayBuffer-backed array: a response body takes that type.
  const bytes = new Uint8Array(new ArrayBuffer(written.byteLength));
  bytes.set(written);
  return bytes;
}
