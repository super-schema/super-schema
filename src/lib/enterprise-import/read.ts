/**
 * Upload -> normalized row tables (spec §5). Reads one Excel workbook (`.xlsx`, via exceljs) or one or two CSV files (via papaparse) and
 * turns them into the two tables the planner works on: entity records and attribute records. Pure apart from the parsers: no database.
 *
 * Rules kept here:
 * - A workbook is uploaded alone. Its sheets are matched by name (Entities / Entity / Tables, Attributes / Columns / Fields), and a sheet
 *   with another name is recognized by its headers.
 * - A CSV file's role is detected from its headers, not its name. CSV: UTF-8 with an optional BOM, comma / semicolon / tab delimiter
 *   detected from the header line, quoted cells that span lines. Records are numbered from 1 with the header as record 1.
 * - Cell values become plain strings: rich text is joined, a formula gives its result, a hyperlink gives its text, a date gives ISO text,
 *   a boolean gives `true` / `false`, an error gives nothing.
 * - Limits: 10 MB in total (and at most 100 MB once a workbook is opened, see `archive.ts`), 50 000 rows per table. Rows with no content at all
 *   are not records. A workbook sheet is read only up to 256 columns and up to one row more than a table may hold.
 */

import ExcelJS from "exceljs";
import Papa from "papaparse";

import { err, ok, type Result } from "@/types/result";

import { workbookExpansionProblem } from "./archive";
import { ATTRIBUTE_COLUMNS, ENTITY_COLUMNS, detectRole, isFlagValue, matchColumns, roleOfName, type TableRole } from "./headers";

export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
/** The rows one table may hold (its header is not counted). Entities and attributes have the same limit. */
export const MAX_TABLE_ROWS = 50_000;
export const MAX_ATTRIBUTE_ROWS = MAX_TABLE_ROWS;
export const MAX_ENTITY_ROWS = MAX_TABLE_ROWS;
/** A sheet is read up to this many rows (its header included): one more than a table may hold, so a larger sheet is refused, not cut. */
const MAX_SHEET_ROWS = MAX_TABLE_ROWS + 1;
/** The columns a sheet is read up to: a cell further right is not read (a note says so). */
const MAX_SHEET_COLUMNS = 256;

/** One uploaded file, as the route receives it. */
export interface ImportFileInput {
  name: string;
  data: Uint8Array;
}

/** A row of the Entities table. `row` is the record number in its sheet or file (the header is record 1). */
export interface EntityRecord {
  row: number;
  name: string;
  domain: string;
  comment: string;
}

/** A row of the Attributes table. */
export interface AttributeRecord {
  row: number;
  entity: string;
  name: string;
  dataType: string;
  primary: boolean;
  foreign: boolean;
  mandatory: boolean;
  domain: string;
  role: string;
  comment: string;
}

/** One normalized table, with the headers the import does not use (listed in the preview). */
export interface SourceTable<R> {
  /** The file name, or `file / sheet` for a workbook sheet. */
  source: string;
  rows: R[];
  ignoredColumns: string[];
}

/** A problem with a whole file or sheet, or with one of its records, found while reading. `line` is null when no record is named. */
export interface ReadNote {
  source: string;
  line: number | null;
  message: string;
}

export interface ImportTables {
  /** The uploaded file names, joined (kept on the library as its source name). */
  sourceName: string;
  /** Null when no Entities table was uploaded: the entities are then derived from the attribute rows. */
  entities: SourceTable<EntityRecord> | null;
  attributes: SourceTable<AttributeRecord>;
  /** Problems that do not stop the import: a sheet that was not used, a CSV record that did not parse cleanly. */
  notes: ReadNote[];
}

/** A table before its columns are mapped: the header cells and the non-empty records, cells as trimmed text. */
interface RawTable {
  source: string;
  /** A workbook sheet (its role is its name first) or a CSV file (its role is its headers first). */
  sheet: boolean;
  /** The sheet name, or the file's base name (the role falls back to it). */
  baseName: string;
  headers: string[];
  records: { row: number; cells: string[] }[];
  notes: ReadNote[];
}

// ─── Cell text ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The plain text of an exceljs cell value (rich text, formula result, hyperlink text and dates included). */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : value.toISOString();
  if (typeof value === "object") {
    const v = value as Record<string, unknown>;
    if (Array.isArray(v.richText)) return v.richText.map((part: { text?: unknown }) => String(part.text ?? "")).join("").trim();
    if ("formula" in v || "sharedFormula" in v) return cellText(v.result);
    if ("hyperlink" in v) return cellText(v.text ?? v.hyperlink);
    if ("error" in v) return "";
    if ("text" in v) return cellText(v.text);
  }
  return "";
}

// ─── CSV ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const DELIMITERS = [",", ";", "\t"] as const;

/** The delimiter whose header line splits into the most cells (comma when none splits the line). */
export function detectDelimiter(text: string): string {
  const head = text.replace(/^(\r?\n)+/, "");
  let best: string = ",";
  let bestWidth = 1;
  for (const delimiter of DELIMITERS) {
    const first = Papa.parse<string[]>(head, { delimiter, preview: 1, skipEmptyLines: false }).data[0] ?? [];
    if (first.length > bestWidth) {
      best = delimiter;
      bestWidth = first.length;
    }
  }
  return best;
}

/** Parses CSV text into records of cells. The BOM is removed; a record that failed to parse is reported, with its first problem. */
export function parseCsv(text: string): { records: string[][]; problems: { record: number; message: string }[] } {
  const body = text.replace(/^﻿/, "");
  const parsed = Papa.parse<string[]>(body, { delimiter: detectDelimiter(body), skipEmptyLines: false });
  const problems = parsed.errors.map((e) => ({ record: (e.row ?? 0) + 1, message: e.message }));
  return { records: parsed.data, problems };
}

/** A CSV's records as a table: the first non-empty record is the header, the rest are numbered from record 2 (blank records are skipped). */
function rawFromRecords(source: string, baseName: string, records: string[][], notes: ReadNote[]): RawTable {
  const trimmed = records.map((cells) => cells.map((c) => (c ?? "").trim()));
  const headerAt = trimmed.findIndex((cells) => cells.some((c) => c !== ""));
  if (headerAt < 0) return { source, sheet: false, baseName, headers: [], records: [], notes };
  const body = trimmed
    .slice(headerAt + 1)
    .map((cells, i) => ({ row: headerAt + i + 2, cells }))
    .filter((r) => r.cells.some((c) => c !== ""));
  return { source, sheet: false, baseName, headers: trimmed[headerAt], records: body, notes };
}

function readCsv(file: ImportFileInput): RawTable {
  const text = new TextDecoder("utf-8").decode(file.data);
  const { records, problems } = parseCsv(text);
  const notes: ReadNote[] = [];
  if (problems.length > 0) {
    const first = problems[0];
    notes.push({ source: file.name, line: first.record, message: `${problems.length} record(s) did not parse cleanly: ${first.message}` });
  }
  return rawFromRecords(file.name, baseNameOf(file.name), records, notes);
}

function baseNameOf(name: string): string {
  return name.replace(/\.[^.]*$/, "");
}

// ─── Workbook ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export function isWorkbook(file: ImportFileInput): boolean {
  if (/\.xlsx$/i.test(file.name)) return true;
  // A zip container (xlsx is one) whose name does not say so.
  return file.data.length > 3 && file.data[0] === 0x50 && file.data[1] === 0x4b && file.data[2] === 0x03 && file.data[3] === 0x04;
}

/** A binary Excel 97-2003 (.xls) file: the OLE2 container signature. It is not an .xlsx workbook and is refused with a clear message. */
export function isLegacyWorkbook(file: ImportFileInput): boolean {
  const magic = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  return file.data.length >= magic.length && magic.every((b, i) => file.data[i] === b);
}

async function readWorkbook(file: ImportFileInput): Promise<Result<RawTable[]>> {
  const notReadable = (): Result<RawTable[]> =>
    err({ code: "INVALID_WORKBOOK", message: `${file.name} is not a readable .xlsx workbook`, suggestedFix: "Save the file as .xlsx and try again." });
  // The archive is checked before the parser loads it: its parts must not expand past the limits.
  const expansion = workbookExpansionProblem(file.data);
  if (expansion?.reason === "not_readable") return notReadable();
  if (expansion) {
    return err({ code: "FILE_TOO_LARGE", message: `${file.name} expands to more than 100 MB when it is opened`, suggestedFix: "Remove the data you do not import and try again." });
  }
  const workbook = new ExcelJS.Workbook();
  try {
    // exceljs types its input with the Buffer generic of its own Node typings; the bytes are the same.
    const bytes = Buffer.from(new Uint8Array(file.data)) as unknown as Parameters<typeof workbook.xlsx.load>[0];
    await workbook.xlsx.load(bytes);
  } catch {
    return notReadable();
  }
  const tables: RawTable[] = [];
  for (const sheet of workbook.worksheets) {
    const records: { row: number; cells: string[] }[] = [];
    let rowsSeen = 0;
    let columnsCut = false;
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      rowsSeen += 1;
      if (rowsSeen > MAX_SHEET_ROWS) return;
      const cells: string[] = [];
      // Only the cells that hold a value, and only up to MAX_SHEET_COLUMNS: a value far to the right must not make the row as wide as the grid.
      row.eachCell({ includeEmpty: false }, (cell, column) => {
        if (column > MAX_SHEET_COLUMNS) {
          columnsCut = true;
          return;
        }
        cells[column - 1] = cellText(cell.value);
      });
      records.push({ row: rowNumber, cells: Array.from(cells, (c) => c ?? "") });
    });
    if (rowsSeen > MAX_SHEET_ROWS) {
      return err({
        code: "TOO_MANY_ROWS",
        message: `The sheet "${sheet.name}" has more than ${MAX_TABLE_ROWS} rows; the limit is ${MAX_TABLE_ROWS} rows per table`,
        suggestedFix: "Split the data into smaller sheets.",
      });
    }
    // Row numbers are the sheet's own; a row with no content is not a record.
    const [header, ...body] = records.map((r) => ({ row: r.row, cells: r.cells.map((c) => c.trim()) })).filter((r) => r.cells.some((c) => c !== ""));
    tables.push({
      source: `${file.name} / ${sheet.name}`,
      sheet: true,
      baseName: sheet.name,
      headers: header?.cells ?? [],
      records: body,
      notes: columnsCut
        ? [{ source: `${file.name} / ${sheet.name}`, line: null, message: `Columns past ${MAX_SHEET_COLUMNS} were not read` }]
        : [],
    });
  }
  return ok(tables);
}

// ─── Column mapping ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const cellAt = (cells: readonly string[], index: number | undefined): string => (index === undefined ? "" : (cells[index] ?? "").trim());

function mapEntities(raw: RawTable): Result<SourceTable<EntityRecord>> {
  const { columns, ignored } = matchColumns(raw.headers, ENTITY_COLUMNS);
  if (columns.name === undefined) {
    return err({ code: "MISSING_COLUMN", message: `${raw.source}: no Name column (accepted: Name, Entity, Entity Name)`, suggestedFix: "Add a Name column to the Entities table." });
  }
  return ok({
    source: raw.source,
    ignoredColumns: ignored,
    rows: raw.records.map((r) => ({
      row: r.row,
      name: cellAt(r.cells, columns.name),
      domain: cellAt(r.cells, columns.domain),
      comment: cellAt(r.cells, columns.comment),
    })),
  });
}

function mapAttributes(raw: RawTable): Result<SourceTable<AttributeRecord>> {
  const { columns, ignored } = matchColumns(raw.headers, ATTRIBUTE_COLUMNS);
  const missing = [
    columns.entity === undefined ? "Entity" : null,
    columns.attribute === undefined ? "Attribute" : null,
    columns.dataType === undefined ? "Data Type" : null,
  ].filter((m): m is string => m !== null);
  if (missing.length > 0) {
    return err({
      code: "MISSING_COLUMN",
      message: `${raw.source}: missing column ${missing.join(", ")}`,
      suggestedFix: "The attributes table needs Entity, Attribute and Data Type columns.",
    });
  }
  return ok({
    source: raw.source,
    ignoredColumns: ignored,
    rows: raw.records.map((r) => ({
      row: r.row,
      entity: cellAt(r.cells, columns.entity),
      name: cellAt(r.cells, columns.attribute),
      dataType: cellAt(r.cells, columns.dataType),
      primary: isFlagValue(cellAt(r.cells, columns.primary)),
      foreign: isFlagValue(cellAt(r.cells, columns.foreign)),
      mandatory: isFlagValue(cellAt(r.cells, columns.mandatory)),
      domain: cellAt(r.cells, columns.domain),
      role: cellAt(r.cells, columns.role),
      comment: cellAt(r.cells, columns.comment),
    })),
  });
}

// ─── Entry point ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Reads the uploaded files into the Entities table (optional) and the Attributes table (required). Refusals name the file and what is
 * missing; they are the caller's to show.
 */
export async function readImportFiles(files: readonly ImportFileInput[]): Promise<Result<ImportTables>> {
  if (files.length === 0) {
    return err({ code: "NO_FILE", message: "Choose a workbook or an attributes CSV to import", suggestedFix: "Choose a file and try again." });
  }
  const total = files.reduce((sum, f) => sum + f.data.byteLength, 0);
  if (total > MAX_IMPORT_BYTES) {
    return err({ code: "FILE_TOO_LARGE", message: "The files are larger than 10 MB in total", suggestedFix: "Split the data into smaller files." });
  }
  const legacy = files.find(isLegacyWorkbook);
  if (legacy) {
    return err({ code: "INVALID_WORKBOOK", message: `${legacy.name} is an Excel 97-2003 (.xls) file`, suggestedFix: "Save the file as .xlsx and try again." });
  }
  if (files.some(isWorkbook) && files.length > 1) {
    return err({
      code: "INVALID_IMPORT",
      message: "An Excel workbook is imported on its own: upload one .xlsx file, or one or two CSV files",
      suggestedFix: "Upload the workbook alone, or the CSV files without it.",
    });
  }
  if (files.length > 2) {
    return err({ code: "INVALID_IMPORT", message: "Upload at most two CSV files (attributes, and optionally entities)", suggestedFix: "Remove the extra files." });
  }

  const raws: RawTable[] = [];
  const notes: ReadNote[] = [];
  for (const file of files) {
    if (isWorkbook(file)) {
      const sheets = await readWorkbook(file);
      if (!sheets.success) return sheets;
      raws.push(...sheets.data);
    } else {
      raws.push(readCsv(file));
    }
  }

  // Role: a workbook sheet by its name first, then its headers; a CSV file by its headers first, then its name. A sheet of another name is
  // taken by its headers only when the workbook has no sheet of that kind by name: a Glossary sheet with a Name column is not the Entities
  // table, and a stray sheet must not make the import ambiguous.
  const namedRoles = new Set(raws.flatMap((raw) => (raw.sheet && roleOfName(raw.baseName) ? [roleOfName(raw.baseName) as TableRole] : [])));
  const roled: { raw: RawTable; role: TableRole | null }[] = raws.map((raw) => {
    if (!raw.sheet) return { raw, role: detectRole(raw.headers) ?? roleOfName(raw.baseName) };
    const named = roleOfName(raw.baseName);
    if (named) return { raw, role: named };
    const byHeader = detectRole(raw.headers);
    return { raw, role: byHeader !== null && namedRoles.has(byHeader) ? null : byHeader };
  });
  const attributeTables = roled.filter((t) => t.role === "attributes");
  const entityTables = roled.filter((t) => t.role === "entities");
  for (const t of roled) {
    if (t.role === null) {
      notes.push({
        source: t.raw.source,
        line: null,
        message: "Not used: it has no Attribute or Name column, or the workbook already has a sheet of that kind",
      });
    }
  }

  if (attributeTables.length === 0) {
    return err({
      code: "NO_ATTRIBUTES",
      message: "No attributes table found: a sheet named Attributes, or a CSV with an Attribute column",
      suggestedFix: "Add the attributes table (Entity, Attribute, Data Type, ...).",
    });
  }
  if (attributeTables.length > 1 || entityTables.length > 1) {
    return err({
      code: "AMBIGUOUS_TABLES",
      message: "More than one table of the same kind was uploaded",
      suggestedFix: "Upload one attributes table and at most one entities table.",
    });
  }

  // The row limits are checked on the records, before any row is mapped into a record object.
  const tooLong = (raw: RawTable, limit: number): Result<never> | null =>
    raw.records.length > limit
      ? err({ code: "TOO_MANY_ROWS", message: `${raw.source} has ${raw.records.length} rows; the limit is ${limit}`, suggestedFix: "Split the data into smaller files." })
      : null;
  const attributeRaw = attributeTables[0].raw;
  const attributeLimit = tooLong(attributeRaw, MAX_ATTRIBUTE_ROWS);
  if (attributeLimit) return attributeLimit;
  const entityRaw = entityTables[0]?.raw;
  const entityLimit = entityRaw ? tooLong(entityRaw, MAX_ENTITY_ROWS) : null;
  if (entityLimit) return entityLimit;

  const attributes = mapAttributes(attributeRaw);
  if (!attributes.success) return attributes;

  let entities: SourceTable<EntityRecord> | null = null;
  if (entityRaw) {
    const mapped = mapEntities(entityRaw);
    if (!mapped.success) return mapped;
    entities = mapped.data;
  }

  notes.unshift(...raws.flatMap((raw) => raw.notes));
  return ok({
    sourceName: files.map((f) => f.name).join(", "),
    entities,
    attributes: attributes.data,
    notes,
  });
}
