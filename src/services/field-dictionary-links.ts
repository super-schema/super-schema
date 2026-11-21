/**
 * Links the fields of a new entity to the tenant's enterprise attributes (field dictionary entries) by name.
 *
 * A wizard template field (a tenant standard library entity, spec §8) names its enterprise attribute with `dictionaryEntryName`. The
 * name is resolved here, server-side, inside the caller's tenant: a name the tenant does not hold is ignored (the field is created
 * unlinked), and an id is never taken from the client. Only `dictionaryEntryName` is read; a client-sent `dictionaryEntryId` is ignored.
 */

import { numberNewFields } from "@/lib/entity-versioning/field-numbers";
import type { Prisma } from "@/generated/prisma/client";
import type { CreateFieldInput } from "@/app/(dashboard)/schemas/[domainSlug]/actions";
import { mapFieldCreateInput } from "@/lib/entity-field-input";

type DictionaryDb = Pick<Prisma.TransactionClient, "fieldDictionaryEntry">;

/** The distinct, trimmed dictionary entry names the fields ask for. Non-strings and blank names are ignored. */
export function requestedDictionaryNames(fields: readonly { dictionaryEntryName?: unknown }[]): string[] {
  const names = new Set<string>();
  for (const field of fields) {
    const name = typeof field.dictionaryEntryName === "string" ? field.dictionaryEntryName.trim() : "";
    if (name) names.add(name);
  }
  return [...names];
}

/** The ids of the tenant's dictionary entries with these names (exact match; the tenant's names are unique). Unknown names are absent. */
export async function dictionaryEntryIdsByName(db: DictionaryDb, tenantId: string, names: readonly string[]): Promise<Map<string, string>> {
  if (names.length === 0) return new Map();
  const entries = await db.fieldDictionaryEntry.findMany({
    where: { tenantId, name: { in: [...names] } },
    select: { id: true, name: true },
  });
  return new Map(entries.map((entry) => [entry.name, entry.id]));
}

/**
 * The nested `Field` create inputs of `fields`, each linked to the tenant's dictionary entry its `dictionaryEntryName` resolves to. A field
 * whose name is not in the tenant is created unlinked. Reads the tenant's entries through `db` (the caller's transaction, when there is one).
 */
export async function dictionaryLinkedFieldCreates(
  db: DictionaryDb,
  tenantId: string,
  fields: readonly CreateFieldInput[],
): Promise<Prisma.FieldCreateWithoutEntityInput[]> {
  const ids = await dictionaryEntryIdsByName(db, tenantId, requestedDictionaryNames(fields));
  // Created in one statement: every field gets its Protobuf number here, so a field without one never takes a number another field of
  // the batch states (the database trigger numbers rows one by one and would not see the later rows).
  return numberNewFields(fields).map((field, index) => {
    const data = mapFieldCreateInput(field, index);
    const name = typeof field.dictionaryEntryName === "string" ? field.dictionaryEntryName.trim() : "";
    const id = name ? ids.get(name) : undefined;
    return id ? { ...data, dictionaryEntry: { connect: { id } } } : data;
  });
}
