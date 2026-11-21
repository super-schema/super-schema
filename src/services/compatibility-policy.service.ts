/** Loads the policy levels of an entity or an event and resolves them (src/lib/compatibility/policy.ts). */
import type { PrismaClient, Prisma } from "@/generated/prisma/client";
import { majorApprovalRequired, resolveCompatibility, type EffectiveCompatibility } from "@/lib/compatibility/policy";

type Db = PrismaClient | Prisma.TransactionClient;

export interface EffectivePolicy extends EffectiveCompatibility {
  requireMajorApproval: boolean;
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
