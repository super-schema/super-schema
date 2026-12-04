/**
 * Tenant secret store. Configuration in Git names secrets (`credentialRef`, `secretRef`); the values live here, sealed, and never in Git.
 * A listing shows names and where each is used, never a value.
 */
import { prisma } from "@/lib/db";
import { ctxCan } from "@/lib/access/context";
import { openSecret, sealSecret } from "@/lib/crypto/secret-box";
import { GitOpsError } from "@/lib/gitops/contracts";
import type { ServiceContext } from "@/types/service-context";

const SECRET_FIELD = "TenantSecret.value" as const;
const NAME = /^[a-z0-9][a-z0-9-]{0,99}$/;

function requireAdmin(tenantId: string, ctx: ServiceContext): void {
  if (!ctxCan(ctx, "tenant.admin", { tenantId })) throw new GitOpsError("Only a tenant administrator can manage tenant secrets.", "FORBIDDEN");
}

export async function listTenantSecrets(tenantId: string, ctx: ServiceContext): Promise<{ name: string; updatedAt: Date; usedBy: string[] }[]> {
  requireAdmin(tenantId, ctx);
  const [secrets, connections, endpoints] = await Promise.all([
    prisma.tenantSecret.findMany({ where: { tenantId }, select: { name: true, updatedAt: true }, orderBy: { name: "asc" } }),
    prisma.deploymentConnection.findMany({ where: { tenantId, credentialRef: { not: null } }, select: { name: true, credentialRef: true } }),
    prisma.webhookEndpoint.findMany({ where: { tenantId, secretRef: { not: null } }, select: { name: true, url: true, secretRef: true } }),
  ]);
  return secrets.map(({ name, updatedAt }) => ({
    name,
    updatedAt,
    usedBy: [
      ...connections.filter((c) => c.credentialRef === name).map((c) => c.name),
      ...endpoints.filter((e) => e.secretRef === name).map((e) => e.name ?? e.url),
    ].sort(),
  }));
}

export async function setTenantSecret(tenantId: string, name: string, value: string, ctx: ServiceContext): Promise<void> {
  requireAdmin(tenantId, ctx);
  if (!NAME.test(name))
    throw new GitOpsError("A secret name uses lowercase letters, digits and hyphens, starts with a letter or digit, and has at most 100 characters", "SECRET_NAME_INVALID");
  if (value === "") throw new GitOpsError("Enter a value for the secret", "SECRET_VALUE_EMPTY");
  const sealed = sealSecret(value, SECRET_FIELD);
  await prisma.tenantSecret.upsert({
    where: { tenantId_name: { tenantId, name } },
    create: { tenantId, name, value: sealed, updatedBy: ctx.userId },
    update: { value: sealed, updatedBy: ctx.userId },
  });
}

export async function deleteTenantSecret(tenantId: string, name: string, ctx: ServiceContext): Promise<void> {
  requireAdmin(tenantId, ctx);
  await prisma.tenantSecret.deleteMany({ where: { tenantId, name } });
}

/** The secret's value, opened. For the places that use it (delivery, signing); never for an answer shown to a person. */
export async function resolveTenantSecret(tenantId: string, name: string): Promise<string> {
  const row = await prisma.tenantSecret.findUnique({ where: { tenantId_name: { tenantId, name } }, select: { value: true } });
  if (!row) throw new GitOpsError(`Secret "${name}" is not set for this tenant`, "SECRET_MISSING");
  return openSecret(row.value, SECRET_FIELD);
}
