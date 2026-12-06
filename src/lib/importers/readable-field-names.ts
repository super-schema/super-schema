/**
 * Human-readable field names in an imported schema ("Payment Status Code"): found, and converted into field names in a chosen style
 * with the original kept as the field's display name (the method of the enterprise model import, `src/lib/field-name-style.ts`).
 *
 * Schemas usually name properties as identifiers already; a name is "readable" only when it contains whitespace. Kebab, dotted and
 * snake names are machine names and are left alone. Only readable names are converted, so a reviewer's choice never touches a name
 * the source wrote as an identifier. Pure and client-safe.
 */

import { displayNameFor, formatFieldName, type FieldNameStyle } from "@/lib/field-name-style";

/** A name a person wrote for people (it has whitespace), not an identifier. */
export function isReadableFieldName(name: string): boolean {
  return /\s/.test(name.trim());
}

/** How many fields of `entities` have a readable name. */
export function countReadableFieldNames(entities: readonly { fields: readonly { name: string }[] }[]): number {
  return entities.reduce((n, e) => n + e.fields.filter((f) => isReadableFieldName(f.name)).length, 0);
}

/**
 * `fields` with every readable name converted to `style` and the original kept as `displayName` (unless the field has one). A converted
 * name that another field of the list already has (case-insensitively) gets 2, 3, …; a name with nothing to convert is kept.
 */
export function convertReadableFieldNames<F extends { name: string; displayName?: string }>(fields: readonly F[], style: FieldNameStyle): F[] {
  const taken = new Set(fields.filter((f) => !isReadableFieldName(f.name)).map((f) => f.name.toLowerCase()));
  return fields.map((field) => {
    if (!isReadableFieldName(field.name)) return field;
    const base = formatFieldName(field.name, style);
    if (base === "" || base === field.name.trim()) return field;
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${base}${n}`;
    taken.add(name.toLowerCase());
    const displayName = field.displayName ?? displayNameFor(field.name, name);
    return { ...field, name, ...(displayName !== undefined ? { displayName } : {}) };
  });
}

/** Every entity (model) of a multi-asset import result with its readable field names converted. */
export function convertReadableFieldNamesIn<R extends { models: { fields: { name: string; displayName?: string }[] }[] }>(result: R, style: FieldNameStyle): R {
  return { ...result, models: result.models.map((m) => ({ ...m, fields: convertReadableFieldNames(m.fields, style) })) };
}
