/** Loads the policy levels of an entity, an event or a product and resolves them (src/lib/compatibility/policy.ts). */
import type { PrismaClient, Prisma } from "@/generated/prisma/client";
import { err, ok, type Result } from "@/types/result";
import {
  isCompatibilityMode,
  majorApprovalRequired,
  resolveCompatibility,
  type EffectiveCompatibility,
} from "@/lib/compatibility/policy";
import type { CompatibilityMode } from "@/lib/compatibility/types";

type Db = PrismaClient | Prisma.TransactionClient;

export interface EffectivePolicy extends EffectiveCompatibility {
  requireMajorApproval: boolean;
}

/**
 * A compatibility mode a writer chose: one of the modes, or `null` for "inherit from the level above". Anything else is a
 * VALIDATION_ERROR, so a mistyped mode is never stored (the resolver would read it as unset and skip the level silently).
 */
export function compatibilityModeInput(value: unknown): Result<CompatibilityMode | null> {
  if (value === null) return ok(null);
  if (isCompatibilityMode(value)) return ok(value);
  return err({ code: "VALIDATION_ERROR", message: "Choose a compatibility mode, or inherit the one above it." });
}

const levelSelect = {
  product: { select: { compatibilityMode: true } },
  domain: { select: { policyTemplate: true } },
  tenant: { select: { schemaPolicy: true } },
} as const;

/** The effective policy of an entity (null when it does not exist). */
export async function entityPolicy(db: Db, entityId: string): Promise<EffectivePolicy | null> {
  const row = await db.entity.findUnique({ where: { id: entityId }, select: { metadata: true, ...levelSelect } });
  if (!row) return null;
  const levels = { entityMetadata: row.metadata, productMode: row.product?.compatibilityMode, domainPolicy: row.domain?.policyTemplate, tenantPolicy: row.tenant?.schemaPolicy };
  return { ...resolveCompatibility(levels), requireMajorApproval: majorApprovalRequired(levels) };
}

/** The effective policy of an event (null when it does not exist). */
export async function eventPolicy(db: Db, eventSpecId: string): Promise<EffectivePolicy | null> {
  const row = await db.eventSpec.findUnique({ where: { id: eventSpecId }, select: { compatibilityMode: true, ...levelSelect } });
  if (!row) return null;
  const levels = { eventMode: row.compatibilityMode, productMode: row.product?.compatibilityMode, domainPolicy: row.domain?.policyTemplate, tenantPolicy: row.tenant?.schemaPolicy };
  return { ...resolveCompatibility(levels), requireMajorApproval: majorApprovalRequired(levels) };
}

/** The effective policy of a product, as its page shows it (null when it does not exist). A product's own mode is its only level below the domain. */
export async function productPolicy(db: Db, productId: string): Promise<EffectivePolicy | null> {
  const row = await db.product.findUnique({
    where: { id: productId },
    select: { compatibilityMode: true, domain: { select: { policyTemplate: true, tenant: { select: { schemaPolicy: true } } } } },
  });
  if (!row) return null;
  const levels = { productMode: row.compatibilityMode, domainPolicy: row.domain?.policyTemplate, tenantPolicy: row.domain?.tenant?.schemaPolicy };
  return { ...resolveCompatibility(levels), requireMajorApproval: majorApprovalRequired(levels) };
}
