/**
 * Header and sheet matching for the enterprise model import (spec §5). Pure.
 *
 * A header matches a synonym when both are equal after `headerKey` (case, spaces, underscores and punctuation ignored: `Data Type`,
 * `data_type` and `DATATYPE` are one header). Synonyms are listed in priority order; a column is claimed by at most one field.
 */

/** The canonical form of a header or sheet name: lower-cased, letters and digits only. */
export function headerKey(raw: string): string {
  return raw.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Entities sheet / file columns (spec §5). */
export const ENTITY_COLUMNS = {
  name: ["name", "entity", "entityname"],
  domain: ["domain", "subjectarea", "area"],
  comment: ["comment", "description", "definition"],
} as const satisfies Record<string, readonly string[]>;

/** Attributes sheet / file columns (spec §5). */
export const ATTRIBUTE_COLUMNS = {
  entity: ["entity"],
  attribute: ["attribute", "attributename", "column", "name"],
  dataType: ["datatype", "type"],
  primary: ["primaryidentifier", "primarykey", "pk", "key"],
  foreign: ["foreignidentifier", "foreignkey", "fk"],
  mandatory: ["mandatory", "required", "notnull"],
  domain: ["domain"],
  role: ["function", "role"],
  comment: ["comment", "description", "definition"],
} as const satisfies Record<string, readonly string[]>;

/** Sheet names that hold each table (case and space insensitive). */
export const ENTITY_SHEET_NAMES = ["entities", "entity", "tables"] as const;
export const ATTRIBUTE_SHEET_NAMES = ["attributes", "columns", "fields"] as const;

export type TableRole = "entities" | "attributes";

/** The role a sheet or file name names, or null. */
export function roleOfName(name: string): TableRole | null {
  const key = headerKey(name);
  if ((ENTITY_SHEET_NAMES as readonly string[]).includes(key)) return "entities";
  if ((ATTRIBUTE_SHEET_NAMES as readonly string[]).includes(key)) return "attributes";
  return null;
}

/** The result of matching the headers of one table against a synonym table. */
export interface ColumnMatch<K extends string> {
  /** Column index (0-based) of each field that was found. */
  columns: Partial<Record<K, number>>;
  /** Headers that matched no field, as written (ignored by the import and listed in the preview). */
  ignored: string[];
}

/**
 * Matches headers to fields. Fields are visited in the table's order; each takes the first unclaimed column matching one of its
 * synonyms, in synonym order. Empty headers are not columns and are never reported.
 */
export function matchColumns<K extends string>(headers: readonly string[], synonyms: Record<K, readonly string[]>): ColumnMatch<K> {
  const keys = headers.map(headerKey);
  const claimed = new Set<number>();
  const columns: Partial<Record<K, number>> = {};
  for (const field of Object.keys(synonyms) as K[]) {
    for (const synonym of synonyms[field]) {
      const index = keys.findIndex((key, i) => key === synonym && !claimed.has(i));
      if (index >= 0) {
        columns[field] = index;
        claimed.add(index);
        break;
      }
    }
  }
  const ignored = headers.flatMap((header, i) => (headerKey(header) !== "" && !claimed.has(i) ? [header.trim()] : []));
  return { columns, ignored };
}

/**
 * The role of a table from its headers: an attributes table has an attribute column, or a data type column next to an entity column;
 * an entities table has a name column (a plain "Entity" column is its name). Null when neither fits.
 */
export function detectRole(headers: readonly string[]): TableRole | null {
  const keys = new Set(headers.map(headerKey));
  const hasAny = (synonyms: readonly string[]) => synonyms.some((s) => keys.has(s));
  if (hasAny(ATTRIBUTE_COLUMNS.attribute.filter((s) => s !== "name"))) return "attributes";
  if (hasAny(ATTRIBUTE_COLUMNS.dataType) && hasAny(ATTRIBUTE_COLUMNS.entity)) return "attributes";
  if (hasAny(ENTITY_COLUMNS.name)) return "entities";
  return null;
}

/** The flag values (spec §5): X, Y, Yes, True, 1 in any case. Anything else is false. */
export function isFlagValue(raw: string): boolean {
  return /^(x|y|yes|true|1)$/i.test(raw.trim());
}
