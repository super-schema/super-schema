import type { EnterpriseTaxonomy } from "./enterprise";

/** The taxonomy pack the browser fetches once: what grounds the on-device model's field suggestions. Browser-safe types only. */
export interface TaxonomyField {
  name: string;
  type: string;
  classification?: string | null;
  description?: string | null;
  aliases?: string[];
  origin: "dictionary" | "standard";
}

export interface TaxonomyPack {
  preferredTypes: string[];
  classifications: string[];
  standards: { entityName: string; source: string; fields: TaxonomyField[] }[];
  dictionary: TaxonomyField[];
  existingEntityNames: string[];
  /** The tenant's enterprise model as matching concepts; null when the tenant has none. */
  enterprise: EnterpriseTaxonomy | null;
  /** The server engine to use instead of the on-device one, or null when the engine is builtin. */
  serverEngine: { provider: "ollama" | "vllm" | "custom"; model: string } | null;
}
