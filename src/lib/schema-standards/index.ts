/**
 * Schema Standards Library — Story 11.2
 * Bundled reference data for industry schema standards.
 * Fully offline-compatible, no runtime fetching.
 */

import commonFieldsData from "./common-fields.json";
import commonPatternsData from "./common-patterns.json";
import schemaOrgData from "./schema-org.json";
import financialData from "./financial.json";
import healthcareFhirData from "./healthcare-fhir.json";
import fastData from "./fast.json";
import icaewFmcData from "./icaew-fmc.json";
import smartData from "./smart.json";
import wsoFormattingData from "./wso-formatting.json";
import fiboData from "./fibo.json";
import type {
  StandardTemplate,
  StandardSource,
  StandardField as StandardFieldType,
} from "./types";

// ── Legacy exports (pre-11.2) ──────────────────────────────────────────

export interface StandardField {
  name: string;
  suggestedType: string;
  suggestedClassification?: string;
  description: string;
}

export const commonFields: StandardField[] =
  commonFieldsData as StandardField[];
export const commonPatterns: StandardField[] =
  commonPatternsData as StandardField[];

// ── Standards Library API (Story 11.2) ─────────────────────────────────

const allStandards: StandardTemplate[] = [
  ...(schemaOrgData as StandardTemplate[]),
  ...(financialData as StandardTemplate[]),
  ...(healthcareFhirData as StandardTemplate[]),
  ...(fastData as StandardTemplate[]),
  ...(icaewFmcData as StandardTemplate[]),
  ...(smartData as StandardTemplate[]),
  ...(wsoFormattingData as StandardTemplate[]),
  ...(fiboData as StandardTemplate[]),
];

/**
 * Get all bundled standard templates.
 */
export function getAllStandards(): StandardTemplate[] {
  return allStandards;
}

/**
 * Filter standard templates by source.
 */
export function getStandardsBySource(
  source: StandardSource
): StandardTemplate[] {
  return allStandards.filter((t) => t.source === source);
}

/**
 * Find a standard template by entity name (case-insensitive).
 */
export function findStandardByName(
  entityName: string
): StandardTemplate | undefined {
  const lower = entityName.toLowerCase();
  return allStandards.find((t) => t.entityName.toLowerCase() === lower);
}

const ENTITY_SYNONYMS: Record<string, string> = {
  customer: "Person",
  user: "Person",
  client: "Person",
  company: "Organization",
  business: "Organization",
  firm: "Organization",
  order: "Transaction",
  purchase: "Transaction",
  item: "Product",
  good: "Product",
};

/**
 * Find the standard template an entity name stands for: exact name, then without a trailing "s" (plural), then a common synonym
 * (customer -> Person, company -> Organization, ...).
 */
export function findStandardForEntity(
  entityName: string
): StandardTemplate | undefined {
  let template = findStandardByName(entityName);
  if (!template && entityName.endsWith("s")) {
    template = findStandardByName(entityName.slice(0, -1));
  }
  if (!template) {
    const synonym = ENTITY_SYNONYMS[entityName.toLowerCase()];
    if (synonym) template = findStandardByName(synonym);
  }
  return template;
}

/**
 * Search standards by query string across entity names and descriptions.
 * Simple substring matching for MVP.
 */
export function searchStandards(query: string): StandardTemplate[] {
  if (!query || query.trim().length === 0) return allStandards;

  const q = query.toLowerCase().trim();
  return allStandards.filter(
    (t) =>
      t.entityName.toLowerCase().includes(q) ||
      t.description.toLowerCase().includes(q)
  );
}

// Re-export types
export type { StandardTemplate, StandardSource, StandardFieldType };
