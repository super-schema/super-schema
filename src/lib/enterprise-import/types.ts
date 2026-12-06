/**
 * Enterprise model import: the logical types and the library field shape (spec §4 and §6). Pure: no I/O, no database.
 *
 * `mapSourceType` turns the type text of a spreadsheet row into a logical field type with its limits. Anything it does not know is a
 * `string` with `known: false`, so no row is lost; the planner reports the unknown types.
 */

import { z } from "zod";

/** The logical field types a dictionary entry and a library field can carry (src/lib/data-types.ts). */
export const LOGICAL_FIELD_TYPES = ["string", "numeric", "integer", "decimal", "plainDate", "utcDateTime", "plainTime", "boolean", "bytes"] as const;
export type LogicalFieldType = (typeof LOGICAL_FIELD_TYPES)[number];

/** Money and currency: the limits every such column gets (spec §6). */
export const MONEY_PRECISION = 19;
export const MONEY_SCALE = 4;
/** An integer with more digits than this is stored as a decimal with scale 0 (spec §6). */
export const MAX_INTEGER_DIGITS = 18;
/** The limits the field dictionary accepts (FieldDictionaryEntrySchema). A source type beyond them is not imported as that type. */
export const MAX_DICTIONARY_PRECISION = 1000;
export const MAX_DICTIONARY_LENGTH = 10_000_000;

/** The field type of one source type, with its limits. `known` is false when the source type was not recognized (it became a string). */
export interface MappedType {
  type: LogicalFieldType;
  precision?: number;
  scale?: number;
  maxLength?: number;
  known: boolean;
}

/** One field of a library entity: its name and readable name, its own type, limits, description and flags, and the dictionary entry it is linked to by name. */
export const LibraryFieldSchema = z.object({
  /** The field name (an identifier in the import's field name style). */
  name: z.string().min(1).max(128),
  /** The readable name from the sheet ("Payment Status Code") when it differs from `name`. */
  displayName: z.string().min(1).max(256).optional(),
  type: z.enum(LOGICAL_FIELD_TYPES),
  precision: z.number().int().positive().optional(),
  scale: z.number().int().min(0).optional(),
  maxLength: z.number().int().positive().optional(),
  nullable: z.boolean(),
  isKey: z.boolean(),
  isForeignKey: z.boolean(),
  /** "data" | "reference" | "lookup" | any other function name from the sheet. */
  role: z.string().min(1).optional(),
  description: z.string(),
  dictionaryEntryName: z.string().min(1),
});

export type LibraryField = z.infer<typeof LibraryFieldSchema>;

/** A field of a library entity as stored (`StandardLibraryEntity.fields`). */
export const LibraryFieldsSchema = z.array(LibraryFieldSchema);

/** Canonical form of a source type: trimmed, lower case, one space between words. */
function normalizeSourceType(raw: string | null | undefined): string {
  return (raw ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

const UNKNOWN: MappedType = { type: "string", known: false };

/**
 * Maps a source type text to a logical type (spec §6). Case, surrounding and inner whitespace are ignored: `Variable characters (50)`,
 * `varchar(50)` and `VARCHAR ( 50 )` are the same type.
 */
export function mapSourceType(raw: string | null | undefined): MappedType {
  const text = normalizeSourceType(raw);
  if (text === "") return UNKNOWN;

  let m: RegExpMatchArray | null;

  // Strings: a length is optional for Text / String, required by the spec only for the others, and accepted when given.
  // A length beyond the dictionary's limit (or a precision beyond it, below) is not a type the library can hold: it is a string, reported.
  m = text.match(/^(variable characters|characters|varchar|char|text|string)(?:\s*\(\s*(\d+)\s*\))?$/);
  if (m) {
    const maxLength = m[2] !== undefined ? Number(m[2]) : undefined;
    if (maxLength === undefined || maxLength === 0) return { type: "string", known: true };
    return maxLength <= MAX_DICTIONARY_LENGTH ? { type: "string", maxLength, known: true } : UNKNOWN;
  }

  // Number / Integer / Int with one parenthesised value: the precision. Plain Number is numeric (any magnitude).
  if (text === "number") return { type: "numeric", known: true };
  m = text.match(/^(number|integer|int)(?:\s*\(\s*(\d+)\s*\))?$/);
  if (m) {
    const digits = m[2] !== undefined ? Number(m[2]) : undefined;
    if (digits !== undefined && digits > MAX_INTEGER_DIGITS) {
      return digits <= MAX_DICTIONARY_PRECISION ? { type: "decimal", precision: digits, scale: 0, known: true } : UNKNOWN;
    }
    return { type: "integer", known: true };
  }

  // Number / Decimal / Numeric with a precision and a scale: a precision of at least 1, a scale no greater than it (the dictionary's rules).
  m = text.match(/^(number|decimal|numeric)\s*\(\s*(\d+)\s*,\s*(\d+)\s*\)$/);
  if (m) {
    const precision = Number(m[2]);
    const scale = Number(m[3]);
    const fits = precision >= 1 && precision <= MAX_DICTIONARY_PRECISION && scale <= precision;
    return fits ? { type: "decimal", precision, scale, known: true } : UNKNOWN;
  }

  if (text === "money" || text === "currency") return { type: "decimal", precision: MONEY_PRECISION, scale: MONEY_SCALE, known: true };

  if (text === "date") return { type: "plainDate", known: true };
  if (/^(date\s*(&|and)\s*time|datetime|timestamp)$/.test(text)) return { type: "utcDateTime", known: true };
  if (text === "time") return { type: "plainTime", known: true };
  if (text === "boolean" || text === "bit") return { type: "boolean", known: true };
  if (text === "variable binary" || text === "binary" || text === "blob") return { type: "bytes", known: true };

  return UNKNOWN;
}

/** A readable form of a mapped type, as the preview shows it: `string(50)`, `decimal(10,2)`, `integer`. */
export function describeMappedType(t: MappedType): string {
  if (t.type === "string") return t.maxLength !== undefined ? `string(${t.maxLength})` : "string";
  if (t.type === "decimal") return `decimal(${t.precision ?? "?"},${t.scale ?? 0})`;
  return t.type;
}

/** A dictionary entry's type with its limits, as the Fields list shows it: `string(50)`, `decimal(19,4)`, or the bare type when it has none. */
export function describeDictionaryType(e: { type: string; precision?: number | null; scale?: number | null; maxLength?: number | null }): string {
  if (e.type === "string" && e.maxLength) return `string(${e.maxLength})`;
  if (e.type === "decimal" && e.precision) return `decimal(${e.precision},${e.scale ?? 0})`;
  return e.type;
}

/** Two mapped types are the same type when every property agrees (a missing limit equals a missing limit). */
export function sameMappedType(a: MappedType, b: MappedType): boolean {
  return a.type === b.type && a.precision === b.precision && a.scale === b.scale && a.maxLength === b.maxLength;
}

/** A number that orders mapped types by how much they can hold: a string without a length is the widest; then maxLength or precision. */
export function typeWidth(t: MappedType): number {
  if (t.type === "string") return t.maxLength ?? Number.MAX_SAFE_INTEGER;
  return t.precision ?? (t.type === "numeric" ? Number.MAX_SAFE_INTEGER : 0);
}
