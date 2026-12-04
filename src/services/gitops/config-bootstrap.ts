/**
 * The configuration half of a bootstrap: export the tenant's rows as `.config/*.yaml`, check the files like the repository would, move the
 * secrets into the store (before any PR exists) and give unnamed webhooks the name their file entry uses. Returns the change-set items.
 */
import { prisma } from "@/lib/db";
import type { ServiceContext } from "@/types/service-context";
import { canonicalPath } from "@/lib/gitops/canonical";
import { parseConfigFile } from "@/lib/gitops/config-files";
import { GitOpsError, type CanonicalDocument } from "@/lib/gitops/contracts";
import { renderLevelDocument } from "@/lib/gitops/level-documents";
import { projectionTransaction } from "@/lib/gitops/projection-transaction";
import { readSourceFiles } from "@/lib/gitops/source-files";
import { setTenantSecret } from "@/services/tenant-secret.service";
import { exportTenantConfiguration } from "./config-export";

export type ConfigItem = { objectKey: string; objectKind: string; objectId: string; path: string; document: unknown; content: string };

/** Whether this bootstrap carries the tenant's configuration: only the first, for a tenant whose repository has none yet. */
export async function carriesConfiguration(binding: { id: string; tenantId: string; productId: string | null }): Promise<boolean> {
  if (binding.productId) return false; // a product-only repository carries no tenant files
  if (await prisma.gitConfigDocument.count({ where: { bindingId: binding.id } })) return false;
  // Another bootstrap PR already carries it (a second product is bootstrapped while the first is unmerged).
  return !(await prisma.changeSet.findFirst({
    where: { tenantId: binding.tenantId, scope: "TENANT", kind: "BOOTSTRAP", prNumber: { not: null }, state: { notIn: ["MERGED", "CLOSED"] } },
    select: { id: true },
  }));
}

export async function bootstrapConfigurationItems(
  binding: { id: string; tenantId: string; basePath: string },
  levels: CanonicalDocument[],
  ctx: ServiceContext,
): Promise<ConfigItem[]> {
  const { tenantId, basePath } = binding;
  const exported = await prisma.$transaction((tx) => exportTenantConfiguration(tx, tenantId, basePath));
  const known = {
    tiers: (await prisma.productTier.findMany({ where: { tenantId: null } })).map((t) => t.name),
    classifications: (await prisma.classificationLevel.findMany({ where: { tenantId: null } })).map((c) => c.name),
  };
  const levelFiles = levels
    .filter((d) => d.kind === "Tenant" || d.kind === "Domain" || d.kind === "Product")
    .map((d) => ({ path: canonicalPath(basePath, d), content: renderLevelDocument(d, undefined, { authoritative: true }) }));
  const checked = readSourceFiles(basePath, [...levelFiles, ...exported.files], [], [], known);
  const bad = checked.errors.filter((e) => exported.files.some((f) => f.path === e.path));
  if (bad.length) throw new GitOpsError(`The exported configuration is invalid: ${bad.map((e) => `${e.path}: ${e.message}`).join("; ")}`);
  const present = new Set((await prisma.gitConfigDocument.findMany({ where: { bindingId: binding.id }, select: { path: true } })).map((r) => r.path));
  const files = exported.files.filter((f) => !present.has(f.path));
  // Secrets first: the files name them, and a merged PR must find every value in place.
  for (const secret of exported.secrets) await setTenantSecret(tenantId, secret.name, secret.value, ctx);
  if (exported.webhookNames.length)
    await projectionTransaction(prisma, async (tx) => {
      for (const { id, name } of exported.webhookNames) await tx.webhookEndpoint.update({ where: { id }, data: { name } });
    });
  const ids = new Map((await prisma.product.findMany({ where: { domain: { tenantId } }, include: { domain: true } })).map((p) => [`${p.domain.slug}/${p.slug}`, p.id]));
  return files.map((f) => {
    const parsed = parseConfigFile(basePath, f.path, f.content);
    // Product files are keyed by the product's id, like drafts (`saveConfigDraft`).
    const objectId = parsed.kind === "ProductWorkflow" ? ids.get(`${parsed.owner.domain}/${parsed.owner.product}`)! : tenantId;
    return { objectKey: `Config:${parsed.kind}:${objectId}`, objectKind: `Config:${parsed.kind}`, objectId, path: f.path, document: parsed.body, content: f.content };
  });
}
