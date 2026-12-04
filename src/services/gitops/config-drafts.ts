import { prisma } from "@/lib/db";
import type { ChangeSet } from "@/generated/prisma/client";
import type { ServiceContext } from "@/types/service-context";
import { GitOpsError, type CanonicalDocument } from "@/lib/gitops/contracts";
import { configPath, parseConfigFile, serializeConfigFile, type ConfigBodies, type ConfigKind } from "@/lib/gitops/config-files";
import { resolveTenantStorage } from "@/lib/gitops/tenant-mode";
import { GitContentStore, openSet, STALE_DRAFT, tenantBinding } from "./content-store";
import { bindingFor, json } from "./settings";

export type ConfigDraftInput = {
  tenantId: string;
  productId?: string;
  kind: ConfigKind;
  /** The file's body, or null to delete the file. */
  body: unknown | null;
  /** The change set revision the caller read the draft at; a save from an older read is refused as a conflict. */
  revision?: number;
};


/** The binding and repository path of a tenant's (or product's) configuration file. */
async function locate(input: Pick<ConfigDraftInput, "tenantId" | "productId" | "kind">) {
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: input.tenantId } });
  let owner: { tenant: string; domain?: string; product?: string } = { tenant: tenant.slug },
    binding;
  if (input.productId) {
    const found = await bindingFor(input.productId);
    binding = found.binding;
    owner = { tenant: tenant.slug, domain: found.product.domain.slug, product: found.product.slug };
  } else binding = await tenantBinding(input.tenantId);
  return { binding, path: configPath(binding.basePath, owner, input.kind) };
}

/**
 * The body of a configuration file as the author sees it: their open draft of it if they have one (undefined when that draft deletes
 * the file), else the indexed file, else undefined. Never creates a change set.
 */
export async function readConfigBody<K extends ConfigKind>(
  scope: { tenantId: string; productId?: string },
  kind: K,
  ctx: ServiceContext,
): Promise<ConfigBodies[K] | undefined> {
  const openKey = `${ctx.userId}:${scope.productId ?? `tenant:${scope.tenantId}`}:EDIT`;
  const open = await prisma.changeSet.findUnique({ where: { openKey } });
  const objectKey = `Config:${kind}:${scope.productId ?? scope.tenantId}`;
  if (open && !["MERGED", "CLOSED"].includes(open.state)) {
    const item = await prisma.changeSetItem.findUnique({ where: { changeSetId_objectKey: { changeSetId: open.id, objectKey } } });
    if (item) return item.operation === "DELETE" ? undefined : (item.document as ConfigBodies[K]);
  }
  const { binding, path } = await locate({ ...scope, kind });
  const indexed = await prisma.gitConfigDocument.findUnique({ where: { bindingId_path: { bindingId: binding.id, path } } });
  return indexed ? (indexed.body as ConfigBodies[K]) : undefined;
}

/**
 * Configuration changes open pull requests against the indexed repository. In a Git tenant whose root binding is not indexed yet there is
 * no file to base a draft on (it would be an orphan CREATE), so every configuration service refuses here, before it stores anything.
 */
export async function requireIndexedRepository(tenantId: string): Promise<void> {
  const root = await prisma.tenantGitBinding.findFirst({ where: { tenantId, productId: null }, select: { indexedSha: true } });
  if (!root?.indexedSha)
    throw new GitOpsError("Complete the initial import first; configuration changes open pull requests once the repository is indexed", "BOOTSTRAP_REQUIRED");
}

/**
 * Stage a configuration file as a private draft in the author's open change set (tenant scope, or product scope with a
 * `productId`). The body is validated as the file it will become; cross-file rules run when the draft is submitted.
 */
export async function saveConfigDraft(input: ConfigDraftInput, ctx: ServiceContext): Promise<ChangeSet> {
  await requireIndexedRepository(input.tenantId);
  const cs = await openSet({ tenantId: input.tenantId, productId: input.productId }, ctx);
  if (["MERGED", "CLOSED"].includes(cs.state)) throw new GitOpsError("This change set is closed");
  const { binding, path } = await locate(input);
  const content = input.body === null ? null : serializeConfigFile({ kind: input.kind, body: input.body as never });
  if (content !== null) parseConfigFile(binding.basePath, path, content);
  const base = await prisma.gitConfigDocument.findUnique({ where: { bindingId_path: { bindingId: binding.id, path } } });
  const objectId = input.productId ?? input.tenantId;
  const objectKey = `Config:${input.kind}:${objectId}`;
  const pending = await prisma.changeSetItem.findUnique({ where: { changeSetId_objectKey: { changeSetId: cs.id, objectKey } } });
  // A draft begun on an older file would replace whatever Git has now: refuse until it is refreshed (a re-save never re-seeds its base).
  if (pending && (pending.baseBlobSha ?? null) !== (base?.blobSha ?? null)) throw new GitOpsError(STALE_DRAFT, "OUT_OF_DATE");
  if (content === null && !base) {
    if (pending?.operation !== "CREATE") throw new GitOpsError(`There is no ${path.split("/").at(-1)} to delete`);
  }
  return stageItem(
    cs,
    {
    objectKey,
    objectKind: `Config:${input.kind}`,
    objectId,
    path,
    operation: content === null ? "DELETE" : base ? "UPDATE" : "CREATE",
    document: content === null ? null : input.body,
    content,
    base: base ? { blobSha: base.blobSha, document: base.body } : null,
    },
    input.revision,
  );
}

/**
 * Put one file change into the author's open change set, replacing their earlier draft of the same object. A re-save rebases the draft onto
 * `base` (the file as currently indexed; null when there is none).
 */
export async function stageItem(
  cs: ChangeSet,
  item: { objectKey: string; objectKind: string; objectId: string; path: string; operation: "CREATE" | "UPDATE" | "DELETE"; document: unknown | null; content: string | null; base: { blobSha: string; document: unknown } | null },
  revision?: number,
): Promise<ChangeSet> {
  const { base } = item;
  const fields = {
    operation: item.operation,
    path: item.path,
    document: item.document === null ? PrismaDbNull() : json(item.document),
    contentOverride: item.content,
    outOfDate: false,
    conflicts: [],
  };
  return prisma.$transaction(async (tx) => {
    if (
      (
        await tx.changeSet.updateMany({
          where: { id: cs.id, revision: revision ?? cs.revision, OR: [{ leasedUntil: null }, { leasedUntil: { lt: new Date() } }] },
          data: { revision: { increment: 1 }, state: cs.prNumber ? cs.state : "DRAFT" },
        })
      ).count !== 1
    )
      throw new GitOpsError("The change set changed in another tab; refresh before saving", "CONFLICT");
    await tx.changeSetItem.upsert({
      where: { changeSetId_objectKey: { changeSetId: cs.id, objectKey: item.objectKey } },
      create: {
        changeSetId: cs.id,
        objectKey: item.objectKey,
        objectKind: item.objectKind,
        objectId: item.objectId,
        baseBlobSha: base?.blobSha,
        baseDocument: base ? json(base.document) : PrismaDbNull(),
        ...fields,
      },
      update: { ...fields, baseBlobSha: base?.blobSha ?? null, baseDocument: base ? json(base.document) : PrismaDbNull() },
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

/**
 * The author's open change set when it carries configuration changes (tenant scope, or the product's), for the notice on the
 * configuration screens; null when the tenant stores in the database, or there is nothing pending. Never creates a change set.
 */
export async function openConfigDraft(scope: { tenantId: string; productId?: string }, ctx: ServiceContext): Promise<ChangeSet | null> {
  const tenant = await prisma.tenant.findUnique({ where: { id: scope.tenantId }, select: { contentStorage: true } });
  if (!tenant || resolveTenantStorage(tenant.contentStorage) !== "git") return null;
  const open = await prisma.changeSet.findUnique({ where: { openKey: `${ctx.userId}:${scope.productId ?? `tenant:${scope.tenantId}`}:EDIT` } });
  if (!open || ["MERGED", "CLOSED"].includes(open.state)) return null;
  return (await prisma.changeSetItem.count({ where: { changeSetId: open.id } })) ? open : null;
}

/** The author's open change set for a scope, when it is still open; never creates one. */
async function openSetOf(scope: { tenantId: string; productId?: string }, ctx: ServiceContext) {
  const open = await prisma.changeSet.findUnique({ where: { openKey: `${ctx.userId}:${scope.productId ?? `tenant:${scope.tenantId}`}:EDIT` } });
  return open && !["MERGED", "CLOSED"].includes(open.state) ? open : null;
}

/**
 * The body of a configuration file in the author's open draft: `{ body }` (undefined when the draft deletes the file), or undefined when
 * they have no draft of it. Unlike `readConfigBody` it never falls back to the indexed file, so a screen can overlay a draft on the rows
 * (the projection of the indexed file) and leave them alone when there is none.
 */
export async function readOpenDraft<K extends ConfigKind>(
  scope: { tenantId: string; productId?: string },
  kind: K,
  ctx: ServiceContext,
): Promise<{ body: ConfigBodies[K] | undefined } | undefined> {
  const open = await openSetOf(scope, ctx);
  if (!open) return undefined;
  const item = await prisma.changeSetItem.findUnique({ where: { changeSetId_objectKey: { changeSetId: open.id, objectKey: `Config:${kind}:${scope.productId ?? scope.tenantId}` } } });
  if (!item) return undefined;
  return { body: item.operation === "DELETE" ? undefined : (item.document as ConfigBodies[K]) };
}

/** The Tenant level document in the author's open tenant change set, if they have drafted it. */
export async function readOpenLevelDraft(tenantId: string, kind: "Tenant", ctx: ServiceContext): Promise<CanonicalDocument | undefined> {
  const open = await openSetOf({ tenantId }, ctx);
  if (!open) return undefined;
  const item = await prisma.changeSetItem.findFirst({ where: { changeSetId: open.id, objectKind: kind, objectId: tenantId } });
  return item?.document ? (item.document as unknown as CanonicalDocument) : undefined;
}
