import { CLASSIFICATION_OPTIONS, SUPPORTED_TYPES } from "@/lib/ai/vocabulary";
import type { TaxonomyField, TaxonomyPack } from "@/lib/ai/taxonomy/types";
import { getAllStandards } from "@/lib/schema-standards";
import { prisma } from "@/lib/db";
import { resolveAiEngine } from "@/services/ai-config.service";
import { loadEnterpriseTaxonomy } from "@/services/enterprise-taxonomy.service";
import { listFieldDictionary } from "@/services/field-dictionary.service";
import { err, ok } from "@/types/result";
import type { Result } from "@/types/result";

/**
 * What grounds the on-device model for a domain: preferred types, standards, the tenant's dictionary, the domain's entity names, the tenant's
 * enterprise concepts (null when it has none or they cannot be read: matching is then skipped, nothing else changes) and the engine to use.
 */
export async function buildTaxonomyPack(tenantId: string, domainId: string): Promise<Result<TaxonomyPack>> {
  const dictionary = await listFieldDictionary(tenantId);
  if (!dictionary.success) return err(dictionary.error);
  let entities: { name: string }[];
  let engine: Awaited<ReturnType<typeof resolveAiEngine>>;
  try {
    entities = await prisma.entity.findMany({ where: { domainId, domain: { tenantId } }, select: { name: true }, orderBy: { name: "asc" } });
    engine = await resolveAiEngine();
  } catch {
    return err({ code: "DB_ERROR", message: "Could not load the domain's AI context", suggestedFix: "Try again. If it keeps failing, check the database connection." });
  }

  const enterprise = await loadEnterpriseTaxonomy(tenantId);
  if (!enterprise.success) console.error("[ai-taxonomy] could not load the enterprise model; field matching is off for this pack", enterprise.error.message);

  const standards = getAllStandards().map((t) => ({
    entityName: t.entityName,
    source: t.source,
    fields: t.fields.map(
      (f): TaxonomyField => ({ name: f.name, type: f.type, classification: f.classification ?? null, description: f.description ?? null, origin: "standard" })
    ),
  }));

  return ok({
    preferredTypes: [...SUPPORTED_TYPES],
    classifications: [...CLASSIFICATION_OPTIONS],
    standards,
    dictionary: dictionary.data.map(
      (e): TaxonomyField => ({ name: e.name, type: e.type, classification: e.classification, description: e.description, aliases: e.aliases, origin: "dictionary" })
    ),
    existingEntityNames: entities.map((e) => e.name),
    enterprise: enterprise.success ? enterprise.data : null,
    serverEngine: engine.kind === "server" ? { provider: engine.config.provider, model: engine.config.model } : null,
  });
}
