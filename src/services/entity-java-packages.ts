// src/services/entity-java-packages.ts
// The Java package of each entity: its own override, else the tenant's package pattern over its place in the hierarchy (the same
// rule as the deploy panel's Packages table, codegen-packages.service). Event payloads use it as the Avro namespace of the entity's
// records, so the published Avro full name, the registry's schema and the generated SpecificRecord class all agree.
import type { PrismaClient, Prisma } from "@/generated/prisma/client";
import { packageFor } from "@/lib/codegen/packages";
import { parseTenantCodegen } from "@/lib/codegen/settings";

type Db = PrismaClient | Prisma.TransactionClient;

export async function entityJavaPackages(db: Db, tenantId: string, entityIds: readonly string[]): Promise<Map<string, string>> {
  if (!entityIds.length) return new Map();
  const [tenant, entities, overrides] = await Promise.all([
    db.tenant.findUnique({ where: { id: tenantId }, select: { slug: true, deploymentCodeGenerators: true } }),
    db.entity.findMany({ where: { id: { in: [...entityIds] }, tenantId }, select: { id: true, slug: true, domain: { select: { slug: true } }, product: { select: { slug: true } } } }),
    db.codegenPackageOverride.findMany({ where: { entityId: { in: [...entityIds] }, language: "java" }, select: { entityId: true, packageName: true } }),
  ]);
  if (!tenant) return new Map();
  const pattern = parseTenantCodegen(tenant.deploymentCodeGenerators).packagePattern;
  const override = new Map(overrides.map((o) => [o.entityId, o.packageName]));
  return new Map(entities.map((e) => [e.id, packageFor("java", { tenant: tenant.slug, domain: e.domain?.slug ?? "shared", product: e.product?.slug ?? "shared", schema: e.slug }, { pattern, override: override.get(e.id) ?? undefined })]));
}
