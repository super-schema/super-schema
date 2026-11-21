/**
 * Renames that keep readers working. A field renamed in place keeps its row id (and so its Protobuf number), and the old name stays
 * readable when it is one of the field's aliases or the field's `renamedFrom` hint names it.
 *
 * `Field.aliases` is overloaded: on an `enum` field it holds the enum's symbols, never field names. So neither a rename rule nor the
 * Avro alias list reads the aliases of an enum field.
 */

/**
 * The `oldName` of a field's `renamedFrom` hint, or undefined when there is none. The field panel writes it under
 * `typespec.versioning.renamedFrom`; the TypeSpec parser (an applied `@renamedFrom`) under `versioning.renamedFrom`.
 */
export function renamedFromOldName(decorators: unknown): string | undefined {
  const asRecord = (value: unknown): Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const d = asRecord(decorators);
  for (const versioning of [asRecord(asRecord(d.typespec).versioning), asRecord(d.versioning)]) {
    const oldName = asRecord(versioning.renamedFrom).oldName;
    if (typeof oldName === "string" && oldName.trim() !== "") return oldName;
  }
  return undefined;
}

/**
 * Whether a rename keeps the old name readable: the old name is one of the new field's aliases, or its `renamedFrom` hint names it.
 * An enum field on either side never qualifies (its aliases are symbols).
 */
export function renameKeepsOldName(
  before: { name: string; type: string },
  after: { type: string; aliases: readonly string[]; decorators: unknown }
): boolean {
  if (before.type === "enum" || after.type === "enum") return false;
  if (after.aliases.includes(before.name)) return true;
  return renamedFromOldName(after.decorators) === before.name;
}
