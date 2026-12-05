import type { TaxonomyPack } from "@/lib/ai/taxonomy/types";
import { CLASSIFICATION_OPTIONS, SUPPORTED_TYPES } from "@/lib/ai/vocabulary";
import { getAllStandards } from "@/lib/schema-standards";

/** The pack every bench run uses: the bundled standards, the supported types, no dictionary and no server engine. */
export function benchPack(): TaxonomyPack {
  return {
    preferredTypes: [...SUPPORTED_TYPES],
    classifications: [...CLASSIFICATION_OPTIONS],
    standards: getAllStandards().map((s) => ({
      entityName: s.entityName,
      source: s.source,
      fields: s.fields.map((f) => ({ name: f.name, type: f.type, classification: f.classification ?? null, description: f.description ?? null, origin: "standard" as const })),
    })),
    dictionary: [],
    existingEntityNames: [],
    enterprise: null,
    serverEngine: null,
  };
}
