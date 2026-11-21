/**
 * The effective schema policy of an entity or event: the first level that sets it, from the most specific (the entity's or event's own)
 * to the tenant default. Pure and client-safe; the loaders live in src/services/compatibility-policy.service.ts.
 */
import { COMPATIBILITY_MODES, type CompatibilityMode } from "./types";

export type PolicyLevel = "entity" | "event" | "product" | "domain" | "tenant";

export interface EffectiveCompatibility {
  /** The mode applied; null when no level sets one (advisory: checked against BACKWARD, never refused). */
  mode: CompatibilityMode | null;
  /** The level the mode comes from; null when none sets it. */
  source: PolicyLevel | null;
}

/** What each level stores, as read from its row (any JSON; malformed values read as unset). */
export interface PolicyLevels {
  /** `entities.metadata.compatibility`. */
  entityMetadata?: unknown;
  /** `event_specs.compatibilityMode`. */
  eventMode?: unknown;
  /** `products.compatibilityMode`. */
  productMode?: unknown;
  /** `domains.policyTemplate`. */
  domainPolicy?: unknown;
  /** `tenants.schemaPolicy`. */
  tenantPolicy?: unknown;
}

export function isCompatibilityMode(value: unknown): value is CompatibilityMode {
  return typeof value === "string" && (COMPATIBILITY_MODES as readonly string[]).includes(value);
}

const key = (value: unknown, name: string): unknown =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>)[name] : undefined;

/** The effective compatibility mode and where it comes from. */
export function resolveCompatibility(levels: PolicyLevels): EffectiveCompatibility {
  const candidates: [PolicyLevel, unknown][] = [
    ["entity", key(levels.entityMetadata, "compatibility")],
    ["event", levels.eventMode],
    ["product", levels.productMode],
    ["domain", key(levels.domainPolicy, "compatibility")],
    ["tenant", key(levels.tenantPolicy, "compatibility")],
  ];
  for (const [source, mode] of candidates) if (isCompatibilityMode(mode)) return { mode, source };
  return { mode: null, source: null };
}

/** Whether a MAJOR release needs an approved governance request: the domain's setting, else the tenant's. Default: no. */
export function majorApprovalRequired(levels: Pick<PolicyLevels, "domainPolicy" | "tenantPolicy">): boolean {
  const domain = key(levels.domainPolicy, "requireMajorApproval");
  if (typeof domain === "boolean") return domain;
  return key(levels.tenantPolicy, "requireMajorApproval") === true;
}

/** How the UI names a level. */
export const POLICY_LEVEL_LABEL: Record<PolicyLevel, string> = {
  entity: "this entity",
  event: "this event",
  product: "the product",
  domain: "the domain",
  tenant: "the tenant default",
};

/** "FULL (from the domain)", or "None set (advisory: checked against BACKWARD)". */
export function describeCompatibility(effective: EffectiveCompatibility): string {
  return effective.mode && effective.source
    ? `${effective.mode} (from ${POLICY_LEVEL_LABEL[effective.source]})`
    : "None set (advisory: checked against BACKWARD, never refused)";
}
