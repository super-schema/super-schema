/**
 * The tenant's enterprise model for AI field matching: concepts built from every standard library and the field dictionary
 * (`buildEnterpriseTaxonomy`), and a server-side index over them cached per tenant until a library or the dictionary changes.
 */
import { loadEmbedderFromDisk } from "@/lib/ai/embed/load-node";
import { buildEnterpriseTaxonomy, createEnterpriseIndex, type EnterpriseIndex, type EnterpriseTaxonomy, type LibraryInput } from "@/lib/ai/taxonomy/enterprise";
import { prisma } from "@/lib/db";
import { LibraryFieldsSchema } from "@/lib/enterprise-import/types";
import { listFieldDictionary } from "@/services/field-dictionary.service";
import { err, ok, type Result } from "@/types/result";

/** Concepts of the tenant's libraries and dictionary; null when the tenant has none. */
export async function loadEnterpriseTaxonomy(tenantId: string): Promise<Result<EnterpriseTaxonomy | null>> {
  let rows: { name: string; entities: { name: string; fields: unknown }[] }[];
  try {
    rows = await prisma.standardLibrary.findMany({
      where: { tenantId },
      select: { name: true, entities: { select: { name: true, fields: true }, orderBy: { name: "asc" } } },
      orderBy: { name: "asc" },
    });
  } catch {
    return err({ code: "DB_ERROR", message: "Could not load the enterprise model", suggestedFix: "Try again. If it keeps failing, check the database connection." });
  }
  const dictionary = await listFieldDictionary(tenantId);
  if (!dictionary.success) return err(dictionary.error);

  // Matching embeds readable names: a field's display name ("Payment Status Code") when the import gave its name a style.
  const libraries: LibraryInput[] = rows.map((library) => ({
    name: library.name,
    entities: library.entities.flatMap((entity) => {
      const fields = LibraryFieldsSchema.safeParse(entity.fields);
      if (!fields.success) {
        console.error(`[enterprise-taxonomy] entity "${entity.name}" of library "${library.name}" has fields that do not parse; left out`);
        return [];
      }
      return [{ name: entity.name, fields: fields.data.map((f) => ({ name: f.displayName ?? f.name, type: f.type, dictionaryEntryName: f.dictionaryEntryName })) }];
    }),
  }));
  const taxonomy = buildEnterpriseTaxonomy(
    libraries,
    dictionary.data.map((e) => ({ name: e.name, type: e.type, classification: e.classification ?? null })),
  );
  return ok(taxonomy.concepts.length > 0 ? taxonomy : null);
}

const cache = new Map<string, { key: string; index: Promise<EnterpriseIndex | null> }>();

/** What changes the tenant's enterprise model: library and dictionary counts and their latest update. */
async function versionKey(tenantId: string): Promise<string> {
  const [libraries, entities, dictionary] = await Promise.all([
    prisma.standardLibrary.aggregate({ where: { tenantId }, _count: { _all: true }, _max: { updatedAt: true } }),
    prisma.standardLibraryEntity.count({ where: { library: { tenantId } } }),
    prisma.fieldDictionaryEntry.aggregate({ where: { tenantId }, _count: { _all: true }, _max: { updatedAt: true } }),
  ]);
  return [libraries._count._all, libraries._max.updatedAt?.getTime() ?? 0, entities, dictionary._count._all, dictionary._max.updatedAt?.getTime() ?? 0].join(":");
}

/** The tenant's enterprise index for server-side matching; null when the tenant has no enterprise model or it cannot be read. */
export async function getEnterpriseIndex(tenantId: string): Promise<EnterpriseIndex | null> {
  let key: string;
  try {
    key = await versionKey(tenantId);
  } catch {
    return null;
  }
  const hit = cache.get(tenantId);
  if (hit && hit.key === key) return hit.index;
  const index = (async () => {
    const taxonomy = await loadEnterpriseTaxonomy(tenantId);
    // A read error must not be cached as "no enterprise model": the catch below drops the entry so the next call retries.
    if (!taxonomy.success) throw new Error(taxonomy.error.message);
    if (!taxonomy.data) return null;
    return createEnterpriseIndex(taxonomy.data, await loadEmbedderFromDisk());
  })().catch((e) => {
    console.error("[enterprise-taxonomy] could not build the enterprise index", e);
    cache.delete(tenantId);
    return null;
  });
  cache.set(tenantId, { key, index });
  return index;
}
