/**
 * Tenant details: display name, description and slug.
 *
 * The slug is a public identifier: Git repository paths (`<root>/<tenant>/…`), GitOps document scopes, generated code
 * packages and event namespaces embed it. Only a platform administrator may change it, and only while nothing in flight
 * or stored in Git still depends on the current value. Earlier deliveries keep the identifiers they were written with.
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { ctxCan } from "@/lib/access/context";
import { segment } from "@/lib/deployments/contracts";
import { err, ok, type Result } from "@/types/result";
import type { ServiceContext } from "@/types/service-context";
import type { Prisma } from "@/generated/prisma/client";
import { AuditUserMissingError, withAudit } from "@/lib/audit";
import { dbErrorResult } from "@/lib/db-error";
import { GITOPS_AUTHORING_MESSAGE, isTenantGitWriteError } from "@/lib/gitops/tenant-mode";
import { GitOpsError } from "@/lib/gitops/contracts";
import { readOpenLevelDraft } from "@/services/gitops/config-drafts";
import { isGitStorage, type ConfigDraft } from "@/services/deployments/config-in-git";
import { draftFirstGovernance, draftGovernanceSetting, draftTenantDetails } from "@/services/governance/settings-in-git";
import type { ChangeSet } from "@/generated/prisma/client";
import { TenantSchemaPolicySchema, type TenantSchemaPolicy } from "@/types/schemas/schema-policy";

export type TenantDetails = {
  id: string;
  name: string;
  slug: string;
  description: string;
  isSystem: boolean;
  /** The caller may change the slug (platform administrator). */
  canChangeSlug: boolean;
  /** Why the slug cannot change right now; null when it can. Only computed for callers who may change it. */
  slugLock: string | null;
};
/** `draft` is set when the tenant stores content in Git: the name and description are saved as a draft of the tenant level file. */
export type SavedTenantDetails = { name: string; slug: string; description: string; notice?: string; draft?: ChangeSet };

// The slug is a directory name in Git repositories that may be checked out on Windows.
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/;
const slugSchema = z.string().trim().pipe(segment).refine((s) => !WINDOWS_RESERVED.test(s), "That slug is a reserved device name on Windows; choose another");

const DetailsSchema = z
  .object({
    name: z.string().trim().min(1, "Enter a tenant name").max(100, "Use at most 100 characters for the name"),
    description: z.string().trim().max(2000, "Use at most 2000 characters for the description").default(""),
    /** The slug the editor loaded. A save based on an outdated slug is refused instead of silently reverting a newer change. */
    expectedSlug: z.string().trim().min(1),
    /** The new slug; omitted or equal to `expectedSlug` keeps the slug. */
    slug: slugSchema.optional(),
  })
  .strict();

const SELECT = { id: true, name: true, slug: true, description: true, isSystem: true } as const;
type Db = Pick<Prisma.TransactionClient, "gitCanonicalDocument" | "changeSet" | "deploymentRun">;

/** Git runs whose frozen plan still writes under the current slug: in flight, or previewed and not yet expired. */
const pendingGitRuns = () => ({
  method: "git",
  OR: [{ status: { in: ["QUEUED", "RUNNING", "UNKNOWN"] } }, { status: "PREVIEWED", expiresAt: { gt: new Date() } }],
});

async function slugLock(db: Db, tenantId: string): Promise<string | null> {
  const [documents, changes, runs] = await Promise.all([
    db.gitCanonicalDocument.count({ where: { tenantId } }),
    // Same test as switching storage back to the database: Git history or open drafts.
    db.changeSet.count({ where: { tenantId, OR: [{ prNumber: { not: null } }, { state: { notIn: ["MERGED", "CLOSED"] } }] } }),
    db.deploymentRun.count({ where: { tenantId, ...pendingGitRuns() } }),
  ]);
  if (documents || changes)
    return "This tenant stores content in Git, and its documents record the current slug. Migrate that content before changing the slug.";
  if (runs)
    return `${runs} Git ${runs === 1 ? "deployment is" : "deployments are"} previewed or in progress with paths under the current slug. Run, cancel or let ${runs === 1 ? "it" : "them"} expire before changing the slug.`;
  return null;
}

export async function loadTenantDetails(tenantId: string, ctx: ServiceContext): Promise<Result<TenantDetails>> {
  if (!ctxCan(ctx, "tenant.admin", { tenantId }))
    return err({ code: "FORBIDDEN", message: "Only a tenant administrator can view tenant details." });
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: SELECT });
  if (!tenant) return err({ code: "NOT_FOUND", message: "Tenant not found." });
  const canChangeSlug = ctxCan(ctx, "platform.admin");
  // A Git tenant's form shows the author's open draft of the tenant level file (name and description) until the change set merges.
  const owner = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { contentStorage: true } });
  const drafted = owner && isGitStorage(owner) ? (await readOpenLevelDraft(tenantId, "Tenant", ctx))?.spec.record : undefined;
  if (drafted) {
    if (typeof drafted.name === "string") tenant.name = drafted.name;
    if (typeof drafted.description === "string") tenant.description = drafted.description;
  }
  return ok({ ...tenant, canChangeSlug, slugLock: canChangeSlug ? await slugLock(prisma, tenantId) : null });
}

const isUniqueViolation = (e: unknown) => !!e && typeof e === "object" && "code" in e && e.code === "P2002";

export async function updateTenantDetails(tenantId: string, input: unknown, ctx: ServiceContext): Promise<Result<SavedTenantDetails>> {
  if (!ctxCan(ctx, "tenant.admin", { tenantId }))
    return err({ code: "FORBIDDEN", message: "Only a tenant administrator can change tenant details." });
  const parsed = DetailsSchema.safeParse(input);
  if (!parsed.success) return err({ code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Check the tenant details." });
  const { name, description, expectedSlug, slug } = parsed.data;
  const newSlug = slug !== undefined && slug !== expectedSlug ? slug : undefined;
  if (newSlug && !ctxCan(ctx, "platform.admin"))
    return err({ code: "FORBIDDEN", message: "Only a platform administrator can change a tenant's slug." });
  const git = isGitStorage((await prisma.tenant.findUnique({ where: { id: tenantId }, select: { contentStorage: true } })) ?? { contentStorage: null });
  if (git && newSlug) return err({ code: "CONFLICT", message: "The tenant slug names its folder in Git; rename it by moving the folder in a pull request" });
  try {
    const result = await prisma.$transaction(async (tx): Promise<Result<SavedTenantDetails>> => {
      // Row lock: serializes with other edits and with Git deployment previews, which take a share lock before recording a run.
      const [locked] = await tx.$queryRaw<{ slug: string }[]>`SELECT slug FROM "tenants" WHERE id=${tenantId} FOR UPDATE`;
      if (!locked) return err({ code: "NOT_FOUND", message: "Tenant not found." });
      if (locked.slug !== expectedSlug)
        return err({ code: "CONFLICT", message: `The slug was changed to "${locked.slug}" elsewhere. Reload the page before saving.` });
      if (newSlug) {
        const lock = await slugLock(tx, tenantId);
        if (lock) return err({ code: "MIGRATION_REQUIRED", message: lock });
      }
      const taken = await tx.tenant.findFirst({
        where: { id: { not: tenantId }, OR: [{ name }, ...(newSlug ? [{ slug: newSlug }] : [])] },
        select: { name: true, slug: true },
      });
      if (taken)
        return err({
          code: "CONFLICT",
          message: newSlug && taken.slug === newSlug ? `Another tenant already uses the slug "${newSlug}".` : `Another tenant is already named "${name}".`,
        });
      // A Git tenant's name and description are in its tenant level file; the rows follow the merged file.
      if (git) return ok({ name, slug: locked.slug, description });
      const saved = await tx.tenant.update({
        where: { id: tenantId },
        data: { name, description, ...(newSlug ? { slug: newSlug } : {}) },
        select: { name: true, slug: true, description: true },
      });
      if (!newSlug) return ok(saved);
      // Runs that may have written to a repository: succeeded, or ended without a known outcome.
      const delivered = await tx.deploymentRun.count({ where: { tenantId, method: "git", status: { in: ["SUCCEEDED", "UNKNOWN"] } } });
      return ok({
        ...saved,
        notice: [
          `New deployments write under "${newSlug}/", and newly generated packages and event namespaces use "${newSlug}".`,
          delivered
            ? `${delivered} earlier Git ${delivered === 1 ? "deployment" : "deployments"} wrote under "${locked.slug}/"; those files and pull requests are not moved.`
            : "",
        ].filter(Boolean).join(" "),
      });
    });
    // The draft is staged after the transaction: it reads and writes through other connections, which the row lock must not wait on.
    if (git && result.success) return ok({ ...result.data, draft: await draftTenantDetails(tenantId, { name, description }, ctx) });
    return result;
  } catch (e) {
    if (e instanceof GitOpsError) return err({ code: e.code ?? "VALIDATION_ERROR", message: e.message });
    if (isUniqueViolation(e)) return err({ code: "CONFLICT", message: "That name or slug is already used by another tenant." });
    return err({ code: "DB_ERROR", message: "Could not save the tenant details. Try again." });
  }
}

// ── tenant default schema policy (`tenants.schemaPolicy`) ────────────────────────────────────────────────────────────────

/** A stored value that no longer parses reads as nothing set, so the tenant's levels below it still decide. */
function storedSchemaPolicy(value: unknown): TenantSchemaPolicy {
  const parsed = TenantSchemaPolicySchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

export async function loadTenantSchemaPolicy(tenantId: string, ctx: ServiceContext): Promise<Result<TenantSchemaPolicy>> {
  if (!ctxCan(ctx, "tenant.admin", { tenantId }))
    return err({ code: "FORBIDDEN", message: "Only a tenant administrator can view the schema policy." });
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { schemaPolicy: true } });
  if (!tenant) return err({ code: "NOT_FOUND", message: "Tenant not found." });
  // A Git tenant's form shows the author's open draft of governance.yaml (else the indexed file) until the change set merges.
  const owner = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { contentStorage: true } });
  const governance = owner && isGitStorage(owner) ? await draftFirstGovernance(tenantId, ctx) : undefined;
  return ok(storedSchemaPolicy(governance?.schemaPolicy ?? tenant.schemaPolicy));
}

/** Replaces the tenant default: the form sends the whole policy, and an absent key means "not set" (the domain or the product decides). */
export async function updateTenantSchemaPolicy(tenantId: string, input: unknown, ctx: ServiceContext): Promise<Result<TenantSchemaPolicy | ConfigDraft>> {
  if (!ctxCan(ctx, "tenant.admin", { tenantId }))
    return err({ code: "FORBIDDEN", message: "Only a tenant administrator can change the schema policy." });
  const parsed = TenantSchemaPolicySchema.safeParse(input);
  if (!parsed.success) return err({ code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Check the schema policy." });
  try {
    const before = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { schemaPolicy: true } });
    if (!before) return err({ code: "NOT_FOUND", message: "Tenant not found." });
    // A Git tenant's schema policy is in governance.yaml: the save is a draft of that file.
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { contentStorage: true } });
    if (tenant && isGitStorage(tenant)) return ok(await draftGovernanceSetting(tenantId, "schemaPolicy", parsed.data as Record<string, unknown>, ctx));
    const saved = await withAudit({
      action: "UPDATE",
      entityType: "Tenant",
      entityId: tenantId,
      tenantId,
      userId: ctx.userId,
      beforeState: { schemaPolicy: before.schemaPolicy },
      fn: () => prisma.tenant.update({ where: { id: tenantId }, data: { schemaPolicy: parsed.data as Prisma.InputJsonValue }, select: { schemaPolicy: true } }),
    });
    return ok(storedSchemaPolicy(saved.schemaPolicy));
  } catch (e: unknown) {
    if (e instanceof AuditUserMissingError) return err({ code: "UNAUTHORIZED", message: e.message });
    if (e instanceof GitOpsError) return err({ code: e.code ?? "VALIDATION_ERROR", message: e.message });
    if (isTenantGitWriteError(e)) return err({ code: "GITOPS_AUTHORING_REQUIRED", message: GITOPS_AUTHORING_MESSAGE });
    return dbErrorResult(`updateTenantSchemaPolicy ${tenantId}`, e);
  }
}
