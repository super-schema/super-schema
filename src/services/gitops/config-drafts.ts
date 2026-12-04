import { prisma } from "@/lib/db";
import type { ChangeSet } from "@/generated/prisma/client";
import type { ServiceContext } from "@/types/service-context";
import { GitOpsError, type CanonicalDocument } from "@/lib/gitops/contracts";
import { configPath, parseConfigFile, serializeConfigFile, type ConfigKind } from "@/lib/gitops/config-files";
import { GitContentStore, openSet, tenantBinding } from "./content-store";
import { bindingFor, json } from "./settings";

export type ConfigDraftInput = {
  tenantId: string;
  productId?: string;
  kind: ConfigKind;
  /** The file's body, or null to delete the file. */
  body: unknown | null;
};

/**
 * Stage a configuration file as a private draft in the author's open change set (tenant scope, or product scope with a
 * `productId`). The body is validated as the file it will become; cross-file rules run when the draft is submitted.
 */
export async function saveConfigDraft(input: ConfigDraftInput, ctx: ServiceContext): Promise<ChangeSet> {
  const cs = await openSet({ tenantId: input.tenantId, productId: input.productId }, ctx);
  if (["MERGED", "CLOSED"].includes(cs.state)) throw new GitOpsError("This change set is closed");
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: input.tenantId } });
  let owner: { tenant: string; domain?: string; product?: string } = { tenant: tenant.slug },
    binding;
  if (input.productId) {
    const found = await bindingFor(input.productId);
    binding = found.binding;
    owner = { tenant: tenant.slug, domain: found.product.domain.slug, product: found.product.slug };
  } else binding = await tenantBinding(input.tenantId);
  if (!binding.indexedSha)
    throw new GitOpsError("Merge and synchronize the bootstrap PR before editing this binding", "BOOTSTRAP_REQUIRED");
  const path = configPath(binding.basePath, owner, input.kind);
  const content = input.body === null ? null : serializeConfigFile({ kind: input.kind, body: input.body as never });
  if (content !== null) parseConfigFile(binding.basePath, path, content);
  const base = await prisma.gitConfigDocument.findUnique({ where: { bindingId_path: { bindingId: binding.id, path } } });
  const objectId = input.productId ?? input.tenantId;
  const objectKey = `Config:${input.kind}:${objectId}`;
  if (content === null && !base) {
    const pending = await prisma.changeSetItem.findUnique({ where: { changeSetId_objectKey: { changeSetId: cs.id, objectKey } } });
    if (pending?.operation !== "CREATE") throw new GitOpsError(`There is no ${path.split("/").at(-1)} to delete`);
  }
  const fields = {
    operation: content === null ? "DELETE" : base ? "UPDATE" : "CREATE",
    path,
    document: content === null ? PrismaDbNull() : json(input.body),
    contentOverride: content,
    outOfDate: false,
    conflicts: [],
  };
  return prisma.$transaction(async (tx) => {
    if (
      (
        await tx.changeSet.updateMany({
          where: { id: cs.id, revision: cs.revision, OR: [{ leasedUntil: null }, { leasedUntil: { lt: new Date() } }] },
          data: { revision: { increment: 1 }, state: cs.prNumber ? cs.state : "DRAFT" },
        })
      ).count !== 1
    )
      throw new GitOpsError("The change set changed in another tab; refresh before saving", "CONFLICT");
    await tx.changeSetItem.upsert({
      where: { changeSetId_objectKey: { changeSetId: cs.id, objectKey } },
      create: {
        changeSetId: cs.id,
        objectKey,
        objectKind: `Config:${input.kind}`,
        objectId,
        baseBlobSha: base?.blobSha,
        baseDocument: base ? json(base.body) : PrismaDbNull(),
        ...fields,
      },
      // A re-save rebases the draft onto the file currently indexed.
      update: { ...fields, baseBlobSha: base?.blobSha ?? null, baseDocument: base ? json(base.body) : PrismaDbNull() },
    });
    return tx.changeSet.findUniqueOrThrow({ where: { id: cs.id } });
  });
}

/**
 * Stage a Tenant, Domain or Product level document. Tenant and Domain documents go to the tenant-scope change set; a Product
 * document goes to its product's, or to the tenant's when `scope: "TENANT"` (a tenant administrator editing level files).
 */
export function saveLevelDraft(
  document: CanonicalDocument,
  ctx: ServiceContext,
  options: { scope?: "TENANT" | "PRODUCT"; productId?: string; revision?: number } = {},
): Promise<ChangeSet> {
  const tenantLevel = document.kind === "Tenant" || document.kind === "Domain";
  const scope = tenantLevel ? "TENANT" : (options.scope ?? "PRODUCT");
  const productId = scope === "TENANT" ? undefined : (options.productId ?? document.scope.productId);
  if (scope === "PRODUCT" && !productId) throw new GitOpsError("A product level draft needs a productId");
  return new GitContentStore().saveDraft({ productId, scope, document }, options.revision, ctx);
}

import { Prisma } from "@/generated/prisma/client";
const PrismaDbNull = () => Prisma.DbNull;
