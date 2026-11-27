/**
 * Whether an entity is in production: a successful deployment of it to a production environment, a deployment record that says so, or
 * an event whose version pinning it is deployed or recorded there. Retiring what production uses needs care (deprecate with a sunset
 * date and take it out of production first); retiring what never reached production does not.
 */
import type { PrismaClient, Prisma } from "@/generated/prisma/client";
import { EnvironmentDetailsSchema } from "@/lib/deployments/contracts";
import { productionEnvironments } from "@/lib/deployments/environments";

type Db = PrismaClient | Prisma.TransactionClient;

/** One sentence per production use; empty when production uses nothing of the entity. */
export async function entityProductionUses(db: Db, entity: { id: string; tenantId: string }): Promise<string[]> {
  const tenant = await db.tenant.findUnique({ where: { id: entity.tenantId }, select: { deploymentEnvironments: true, deploymentEnvironmentDetails: true } });
  if (!tenant) return [];
  const production = productionEnvironments(tenant.deploymentEnvironments, EnvironmentDetailsSchema.parse(tenant.deploymentEnvironmentDetails));
  if (production.length === 0) return [];
  const uses: string[] = [];

  const runs = await db.deploymentRun.findMany({
    where: { entityId: entity.id, status: "SUCCEEDED", environment: { in: production } },
    select: { environment: true, format: true, artifactVersionLabel: true, artifactVersion: true },
    distinct: ["environment", "format"],
  });
  for (const r of runs) uses.push(`${r.format} v${r.artifactVersionLabel ?? r.artifactVersion} was deployed to ${r.environment}`);
  const records = await db.deploymentRecord.findMany({ where: { entityId: entity.id, status: "DEPLOYED", environment: { in: production } }, select: { environment: true, target: true } });
  for (const r of records) uses.push(`it is recorded as deployed to ${r.environment}`);

  // Events whose versions pin any version of the entity, and whose such version production runs.
  const versionIds = (await db.entityVersion.findMany({ where: { entityId: entity.id }, select: { id: true } })).map((v) => v.id);
  if (versionIds.length > 0) {
    const edges = await db.schemaReference.findMany({ where: { toKind: "ENTITY_VERSION", toId: { in: versionIds }, fromKind: "EVENT_SPEC_VERSION", isDraft: false }, select: { fromId: true } });
    const pinning = [...new Set(edges.map((e) => e.fromId))];
    if (pinning.length > 0) {
      const versions = await db.eventSpecVersion.findMany({
        where: { id: { in: pinning }, eventSpec: { tenantId: entity.tenantId } },
        select: { id: true, sequence: true, eventSpecId: true, eventSpec: { select: { name: true } } },
      });
      const recorded = (await db.environmentDeployment.findMany({ where: { eventSpecVersionId: { in: versions.map((v) => v.id) }, environment: { in: production } }, select: { eventSpecVersionId: true, environment: true } }))
        .map((r) => ({ versionId: r.eventSpecVersionId!, environment: r.environment }));
      const delivered = await db.deploymentRun.findMany({
        where: { status: "SUCCEEDED", environment: { in: production }, OR: versions.map((v) => ({ eventSpecId: v.eventSpecId, artifactVersion: v.sequence })) },
        select: { eventSpecId: true, artifactVersion: true, environment: true },
      });
      const nameOf = (id: string) => versions.find((v) => v.id === id || v.eventSpecId === id)?.eventSpec.name ?? id;
      const seen = new Set<string>();
      for (const r of recorded) {
        const text = `event ${nameOf(r.versionId)} pins it and runs in ${r.environment}`;
        if (!seen.has(text)) { seen.add(text); uses.push(text); }
      }
      for (const r of delivered) {
        const text = `event ${nameOf(r.eventSpecId ?? "")} pins it and runs in ${r.environment}`;
        if (!seen.has(text)) { seen.add(text); uses.push(text); }
      }
    }
  }
  return uses;
}
