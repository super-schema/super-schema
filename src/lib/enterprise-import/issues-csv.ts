/**
 * The issue rows of an import warning or of the skipped rows, as CSV for a download. Pure.
 *
 * Every cell is quoted. A cell that a spreadsheet would read as a formula (it starts with = + - @, or with a tab or carriage return, after
 * any leading spaces) gets a single quote in front, so opening the file cannot run anything.
 */

import type { IssueRecord } from "./plan";

/** The header row, one name per column. */
export const ISSUE_CSV_HEADER = [
  "Source",
  "Line",
  "Entity",
  "Attribute",
  "Data type",
  "Primary key",
  "Foreign key",
  "Mandatory",
  "Domain",
  "Function",
  "Comment",
  "Reason",
] as const;

/** Starts with a formula trigger (after optional whitespace), or with a tab or a carriage return. */
const FORMULA_START = /^(?:\s*[=+\-@]|[\t\r])/;

/** One CSV cell: formula-safe, quoted, with inner quotes doubled. */
export function csvCell(value: string): string {
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** The records as CSV text (CRLF line ends, a header row). A record with no line (a whole file or sheet) leaves the Line cell empty. */
export function issuesToCsv(records: readonly IssueRecord[]): string {
  const flag = (on: boolean) => (on ? "Yes" : "");
  const rows = records.map((r) => [
    r.source,
    r.line === null ? "" : String(r.line),
    r.entity,
    r.attribute,
    r.dataType,
    flag(r.primary),
    flag(r.foreign),
    flag(r.mandatory),
    r.domain,
    r.role,
    r.comment,
    r.note,
  ]);
  return [ISSUE_CSV_HEADER as readonly string[], ...rows].map((cells) => cells.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
