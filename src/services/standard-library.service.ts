/**
 * Tenant standard libraries and the enterprise model import (spec §4, §7, §8).
 *
 * A tenant library is a reference catalog of entity templates, imported from a spreadsheet: the wizard offers them next to the built-in
 * libraries, and instantiating one creates an ordinary entity in the product the user picks. The import also maintains the tenant's
 * enterprise attributes (field dictionary entries) and its domains.
 *
 * Permissions are checked here, by the context's assignments, in every function: `tenant.admin` for the import and the delete,
 * `tenant.access` (any tenant member) for the reads. Results are `Result`s; a refusal is never thrown.
 *
 * Apply runs in ONE transaction, after taking the tenant's advisory lock: the plan is rebuilt from what the tenant holds inside it, so
 * the preview and the write see the same state, and any failure rolls the whole import back (domains and their audit rows included).
 */

import { z } from "zod";

import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { ctxCan } from "@/lib/access";
import { getActiveTenantId } from "@/lib/active-tenant";
import { AuditUserMissingError } from "@/lib/audit";
import { redactCredentials } from "@/lib/audit-redaction";
import { DEFAULT_FIELD_NAME_STYLE, FIELD_NAME_STYLES } from "@/lib/field-name-style";
import { buildPlan, summarize, type ExistingLibrary, type ImportPlan, type ImportReport, type PlanState } from "@/lib/enterprise-import/plan";
import { readImportFiles, type ImportFileInput, type ImportTables } from "@/lib/enterprise-import/read";
import { LibraryFieldsSchema, type LibraryField } from "@/lib/enterprise-import/types";
import type { StandardTemplate } from "@/lib/schema-standards/types";
import { isGitStorage } from "@/services/deployments/config-in-git";
import { createDomainRow } from "@/services/domain-row.service";
import { IMPORT_TRANSACTION_OPTIONS } from "@/services/imported-entities";
import { err, ok, type Result, type ServiceError } from "@/types/result";
import type { ServiceContext } from "@/types/service-context";

export type { ImportFileInput } from "@/lib/enterprise-import/read";

// ─── Types ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The options of an import, as the dialog sends them (form values arrive as text: zod coerces nothing, the route converts). */
export const EnterpriseImportOptionsSchema = z.object({
  libraryName: z.string().trim().min(1, "Library name is required").max(64, "Library name must be 64 characters or less"),
  /** An existing tenant library to replace (its name is then the one given). Absent: found by slug, or created. */
  libraryId: z.string().min(1).nullish(),
  createDomains: z.boolean().default(true),
  updateExisting: z.boolean().default(false),
  /** How attribute names become field names; the sheet's spelling is kept as each field's display name. */
  fieldNameStyle: z.enum(FIELD_NAME_STYLES).default(DEFAULT_FIELD_NAME_STYLE),
});
export type EnterpriseImportOptionsInput = z.input<typeof EnterpriseImportOptionsSchema>;
export type EnterpriseImportOptions = z.infer<typeof EnterpriseImportOptionsSchema>;

/** A tenant library as the Dictionaries page lists it. */
export interface TenantLibrarySummary {
  id: string;
  name: string;
  slug: string;
  description: string;
  version: string;
  sourceName: string | null;
  entityCount: number;
  /** The subject areas of the library's entities, sorted. */
  categories: string[];
  /** The same subject areas with how many of the library's entities fall in each, sorted by name. */
  categoryCounts: { name: string; count: number }[];
  createdAt: Date;
  updatedAt: Date;
}

/**
 * A tenant library entity as a wizard template: the shape of `StandardTemplate` (src/lib/schema-standards/types.ts), with the library's
 * slug as `source` (a string, not a built-in source: the wizard widens its StandardSource to accept it) and the library's identity, the
 * entity's category and its full field list (each field a `LibraryField`, which extends `StandardField`).
 */
export type TenantStandardTemplate = Omit<StandardTemplate, "source" | "fields"> & {
  source: string;
  fields: LibraryField[];
  libraryId: string;
  libraryName: string;
  librarySlug: string;
  category: string | null;
};

/** The outcome of an import: the report only (the plan itself is not returned; a large import has many fields). */
export interface EnterpriseImportOutcome {
  report: ImportReport;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const forbidden = <T>(): Result<T> =>
  err({ code: "FORBIDDEN", message: "You do not have permission to do this", suggestedFix: "Contact your administrator" });

const notFound = <T>(): Result<T> =>
  err({ code: "NOT_FOUND", message: "Library not found", suggestedFix: "Refresh the page and try again." });

/** The tenant the caller works in: the one the action put in the context, else the one in view. */
const GIT_IMPORT_REFUSED = {
  code: "CONFLICT",
  message: "Enterprise import is not available for tenants that store configuration in Git; add the entries to dictionary.yaml in a pull request",
  suggestedFix: "Edit .config/dictionary.yaml in the tenant's repository.",
};
/** The import writes dictionary rows, which a Git tenant keeps in dictionary.yaml: it is refused before anything is read or written. */
const storesInGit = async (ctx: ServiceContext, tenantId: string): Promise<boolean> => {
  const tenant = await ctx.prisma.tenant.findUnique({ where: { id: tenantId }, select: { contentStorage: true } });
  return !!tenant && isGitStorage(tenant);
};

const tenantOf = async (ctx: ServiceContext): Promise<string> => ctx.tenantId ?? (await getActiveTenantId());

/** A refusal raised inside the import transaction: the transaction rolls back and the caller gets the refusal. */
class ImportRefused extends Error {
  constructor(readonly refusal: ServiceError) {
    super(refusal.message);
    this.name = "ImportRefused";
  }
}

type Db = PrismaClient | Prisma.TransactionClient;

/** The audit row of a library change, written through the caller's client (so it commits or rolls back with the change). */
async function auditLibrary(
  db: Db,
  actor: { userId: string; tenantId: string },
  entry: { action: "CREATE" | "UPDATE" | "DELETE"; libraryId: string; beforeState?: object; afterState?: object },
): Promise<void> {
  const user = await db.user.findUnique({ where: { id: actor.userId }, select: { id: true } });
  if (!user) throw new AuditUserMissingError(actor.userId);
  await db.auditLog.create({
    data: {
      action: entry.action,
      entityType: "StandardLibrary",
      entityId: entry.libraryId,
      userId: actor.userId,
      tenantId: actor.tenantId,
      ...(entry.beforeState !== undefined ? { beforeState: redactCredentials(entry.beforeState) as Prisma.InputJsonValue } : {}),
      ...(entry.afterState !== undefined ? { afterState: redactCredentials(entry.afterState) as Prisma.InputJsonValue } : {}),
    },
  });
}

/** What the planner needs to know about the tenant, read through `db` (the transaction, for an apply). */
async function loadPlanState(db: Db, tenantId: string): Promise<PlanState> {
  const [domains, dictionary, libraries] = await Promise.all([
    db.domain.findMany({ where: { tenantId }, select: { name: true, slug: true } }),
    db.fieldDictionaryEntry.findMany({
      where: { tenantId },
      select: { id: true, name: true, aliases: true, type: true, description: true, precision: true, scale: true, maxLength: true },
    }),
    db.standardLibrary.findMany({
      where: { tenantId },
      select: {
        id: true,
        name: true,
        slug: true,
        version: true,
        entities: { select: { name: true, description: true, category: true, fields: true } },
      },
    }),
  ]);
  return {
    domains,
    dictionary,
    libraries: libraries.map((lib): ExistingLibrary => ({
      id: lib.id,
      name: lib.name,
      slug: lib.slug,
      version: lib.version,
      entities: lib.entities.map((e) => {
        const parsed = LibraryFieldsSchema.safeParse(e.fields);
        if (!parsed.success) console.error(`[standard-library] entity "${e.name}" of library "${lib.name}" has fields that do not parse; they are not compared`);
        return { name: e.name, description: e.description, category: e.category, fields: parsed.success ? parsed.data : [] };
      }),
    })),
  };
}

/** The options as the planner takes them, or the refusal naming the first invalid one. */
function parseOptions(options: unknown): Result<EnterpriseImportOptions> {
  const parsed = EnterpriseImportOptionsSchema.safeParse(options);
  if (!parsed.success) {
    return err({ code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid import options", suggestedFix: "Check the import options." });
  }
  return ok(parsed.data);
}

/** Plans the import of the read tables against the tenant's state, read through `db` (the transaction, for an apply). */
async function planAgainst(db: Db, tenantId: string, tables: ImportTables, options: EnterpriseImportOptions): Promise<Result<ImportPlan>> {
  const state = await loadPlanState(db, tenantId);
  return buildPlan(
    tables,
    {
      libraryName: options.libraryName,
      libraryId: options.libraryId ?? null,
      createDomains: options.createDomains,
      updateExisting: options.updateExisting,
      fieldNameStyle: options.fieldNameStyle,
    },
    state,
  );
}

// ─── Reads ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The tenant's libraries, by name. Any tenant member may read them. */
export async function listTenantLibraries(ctx: ServiceContext): Promise<Result<TenantLibrarySummary[]>> {
  const tenantId = await tenantOf(ctx);
  if (!ctxCan(ctx, "tenant.access", { tenantId })) return forbidden();
  const [rows, groups] = await Promise.all([
    ctx.prisma.standardLibrary.findMany({ where: { tenantId }, orderBy: { name: "asc" } }),
    // The counts are read in the database (one row per library and subject area), not by loading every entity.
    ctx.prisma.standardLibraryEntity.groupBy({
      by: ["libraryId", "category"],
      where: { library: { tenantId } },
      _count: { _all: true },
    }),
  ]);
  const byLibrary = new Map<string, { entityCount: number; counts: Map<string, number> }>();
  for (const g of groups) {
    const entry = byLibrary.get(g.libraryId) ?? { entityCount: 0, counts: new Map<string, number>() };
    entry.entityCount += g._count._all;
    if (g.category) entry.counts.set(g.category, g._count._all);
    byLibrary.set(g.libraryId, entry);
  }
  return ok(
    rows.map((row) => {
      const { entityCount = 0, counts = new Map<string, number>() } = byLibrary.get(row.id) ?? {};
      const categoryCounts = [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
      return {
        id: row.id,
        name: row.name,
        slug: row.slug,
        description: row.description,
        version: row.version,
        sourceName: row.sourceName,
        entityCount,
        categories: categoryCounts.map((c) => c.name),
        categoryCounts,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    }),
  );
}

/** The default and the largest page of tenant templates. */
export const TENANT_TEMPLATE_PAGE_SIZE = 24;
const TENANT_TEMPLATE_PAGE_SIZE_MAX = 100;

/**
 * The query of a page of tenant templates. A URL carries numbers as text: `z.coerce` reads them, and a value that is not a whole number in
 * range is refused (VALIDATION_ERROR), not clamped.
 */
export const TenantTemplateQuerySchema = z.object({
  /** A tenant library's slug. Absent: the templates of every tenant library. */
  library: z.string().trim().max(128).optional(),
  /** A subject area, matched exactly. Absent or empty: every subject area. */
  category: z.string().trim().max(128).optional(),
  /** Matched, case-insensitively, against the entity's name and description. */
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(TENANT_TEMPLATE_PAGE_SIZE_MAX).default(TENANT_TEMPLATE_PAGE_SIZE),
});

/** One page of tenant templates. `page` is the page served: the requested one, or the last page when the filter matches fewer. */
export interface TenantTemplatePage {
  items: TenantStandardTemplate[];
  /** Every template matching the filter, including the skipped ones below. */
  total: number;
  page: number;
  pageSize: number;
  /** Templates of this page left out because their stored fields do not parse (they still count in `total`). */
  skipped: number;
}

/**
 * A page of the tenant's library templates, ordered by name then id, filtered by library, subject area and search text. The tenant is part
 * of the filter through the library relation, so another tenant's library matches nothing. An entity whose stored field list does not parse
 * is logged and left out of its page (it still counts in `total`), so one bad row does not hide the rest.
 */
export async function getTenantLibraryTemplates(ctx: ServiceContext, query: Record<string, unknown> = {}): Promise<Result<TenantTemplatePage>> {
  const tenantId = await tenantOf(ctx);
  if (!ctxCan(ctx, "tenant.access", { tenantId })) return forbidden();
  const parsed = TenantTemplateQuerySchema.safeParse(query);
  if (!parsed.success) {
    return err({ code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid query", suggestedFix: "Check the page and page size." });
  }
  const { pageSize } = parsed.data;
  const library = parsed.data.library || undefined;
  const category = parsed.data.category || undefined;
  const q = parsed.data.q || undefined;
  const where: Prisma.StandardLibraryEntityWhereInput = {
    library: { tenantId, ...(library ? { slug: library } : {}) },
    ...(category ? { category } : {}),
    ...(q
      ? {
          OR: [
            { name: { contains: q, mode: "insensitive" } },
            { description: { contains: q, mode: "insensitive" } },
          ],
        }
      : {}),
  };
  const total = await ctx.prisma.standardLibraryEntity.count({ where });
  const page = Math.min(parsed.data.page, Math.max(1, Math.ceil(total / pageSize)));
  const rows = await ctx.prisma.standardLibraryEntity.findMany({
    where,
    orderBy: [{ name: "asc" }, { id: "asc" }],
    skip: (page - 1) * pageSize,
    take: pageSize,
    include: { library: { select: { id: true, name: true, slug: true, version: true } } },
  });
  const items: TenantStandardTemplate[] = [];
  let skipped = 0;
  for (const entity of rows) {
    const fields = LibraryFieldsSchema.safeParse(entity.fields);
    if (!fields.success) {
      console.error(`[standard-library] entity "${entity.name}" of library "${entity.library.name}" has fields that do not parse; left out`);
      skipped += 1;
      continue;
    }
    items.push({
      standardName: entity.library.name,
      entityName: entity.name,
      description: entity.description,
      fields: fields.data,
      source: entity.library.slug,
      version: entity.library.version,
      libraryId: entity.library.id,
      libraryName: entity.library.name,
      librarySlug: entity.library.slug,
      category: entity.category,
    });
  }
  return ok({ items, total, page, pageSize, skipped });
}

// ─── Writes ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Deletes a tenant library and its templates. The enterprise attributes and domains it was imported with are kept. */
export async function deleteTenantLibrary(ctx: ServiceContext, libraryId: string): Promise<Result<{ id: string; name: string }>> {
  const tenantId = await tenantOf(ctx);
  if (!ctxCan(ctx, "tenant.admin", { tenantId })) return forbidden();
  const row = await ctx.prisma.standardLibrary.findFirst({
    where: { id: libraryId, tenantId },
    select: { id: true, name: true, slug: true, version: true, _count: { select: { entities: true } } },
  });
  if (!row) return notFound();
  try {
    await ctx.prisma.$transaction(async (tx) => {
      await tx.standardLibrary.delete({ where: { id: row.id } });
      await auditLibrary(tx, { userId: ctx.userId, tenantId }, {
        action: "DELETE",
        libraryId: row.id,
        beforeState: { name: row.name, slug: row.slug, version: row.version, entityCount: row._count.entities },
      });
    });
  } catch (e) {
    if (e instanceof AuditUserMissingError) return err({ code: "USER_MISSING", message: e.message, suggestedFix: "Sign out and sign in again." });
    throw e;
  }
  return ok({ id: row.id, name: row.name });
}

/** Plans an import without writing anything: the counts, every warning and the type mapping. Needs `tenant.admin`. */
export async function previewEnterpriseImport(
  ctx: ServiceContext,
  files: readonly ImportFileInput[],
  options: unknown,
): Promise<Result<EnterpriseImportOutcome>> {
  const tenantId = await tenantOf(ctx);
  if (!ctxCan(ctx, "tenant.admin", { tenantId })) return forbidden();
  if (await storesInGit(ctx, tenantId)) return err(GIT_IMPORT_REFUSED);
  const parsed = parseOptions(options);
  if (!parsed.success) return parsed;
  const tables = await readImportFiles(files);
  if (!tables.success) return tables;
  const plan = await planAgainst(ctx.prisma, tenantId, tables.data, parsed.data);
  if (!plan.success) return plan;
  return ok({ report: summarize(plan.data) });
}

/**
 * Imports in one transaction: domains (through `createDomainRow`, with its audit rows), enterprise attributes (created or, with
 * `updateExisting`, updated), and the library (created, or replaced: its entities are upserted by name and the ones no longer in the sheet
 * are removed; its version is bumped). One audit row describes the library change. Any refusal or error rolls everything back.
 * Needs `tenant.admin`.
 */
export async function applyEnterpriseImport(
  ctx: ServiceContext,
  files: readonly ImportFileInput[],
  options: unknown,
): Promise<Result<EnterpriseImportOutcome>> {
  const tenantId = await tenantOf(ctx);
  if (!ctxCan(ctx, "tenant.admin", { tenantId })) return forbidden();
  if (await storesInGit(ctx, tenantId)) return err(GIT_IMPORT_REFUSED);
  // Parsing is pure and can be long for a large file: it happens before the transaction, which only reads the state, plans and writes.
  const parsed = parseOptions(options);
  if (!parsed.success) return parsed;
  const tables = await readImportFiles(files);
  if (!tables.success) return tables;
  try {
    return await ctx.prisma.$transaction(async (tx) => {
      // Serialize with the writers of this tenant's names that take the same lock (domain actions, the name registry, the events import) for
      // the rest of the transaction. The field dictionary writers take no lock: a name they insert concurrently fails the write, and the
      // apply reports it as CONFLICT (see the catch below).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}))`;
      const plan = await planAgainst(tx, tenantId, tables.data, parsed.data);
      if (!plan.success) return plan;
      await writePlan(tx, { userId: ctx.userId, tenantId }, plan.data, tables.data);
      return ok({ report: summarize(plan.data) });
    }, IMPORT_TRANSACTION_OPTIONS);
  } catch (e) {
    if (e instanceof ImportRefused) return err(e.refusal);
    if (e instanceof AuditUserMissingError) return err({ code: "USER_MISSING", message: e.message, suggestedFix: "Sign out and sign in again." });
    // A name written by another writer between the read and the write (the field dictionary takes no lock), or a library removed meanwhile:
    // the transaction rolled back; the user is told to preview again rather than shown an internal failure.
    if (e instanceof Prisma.PrismaClientKnownRequestError && (e.code === "P2002" || e.code === "P2025")) return err(CHANGED_DURING_APPLY);
    throw e;
  }
}

const CHANGED_DURING_APPLY = {
  code: "CONFLICT",
  message: "The tenant changed while this import was being applied. Nothing was written.",
  suggestedFix: "Preview the import again and apply it.",
};

/** Writes a plan inside the caller's transaction. Every write follows the plan's action; nothing the plan does not name is touched. */
async function writePlan(tx: Prisma.TransactionClient, actor: { userId: string; tenantId: string }, plan: ImportPlan, tables: ImportTables): Promise<void> {
  // 1. Domains: created through the one domain writer, with its own audit row.
  for (const domain of plan.domains) {
    if (domain.action !== "create") continue;
    const made = await createDomainRow({ name: domain.name, userId: actor.userId, tenantId: actor.tenantId }, tx);
    if (!made.success) throw new ImportRefused(made.error);
  }

  // 2. Enterprise attributes: new entries, and (when the plan says so) the type, description and limits of existing ones.
  const created = plan.attributes.filter((a) => a.action === "create");
  if (created.length > 0) {
    await tx.fieldDictionaryEntry.createMany({
      data: created.map((a) => ({
        tenantId: actor.tenantId,
        name: a.name,
        aliases: [],
        type: a.mapped.type,
        description: a.description,
        precision: a.mapped.precision ?? null,
        scale: a.mapped.scale ?? null,
        maxLength: a.mapped.maxLength ?? null,
      })),
    });
  }
  for (const a of plan.attributes) {
    if (a.action !== "update" || !a.existingId) continue;
    await tx.fieldDictionaryEntry.update({
      where: { id: a.existingId },
      data: {
        type: a.mapped.type,
        description: a.description,
        precision: a.mapped.precision ?? null,
        scale: a.mapped.scale ?? null,
        maxLength: a.mapped.maxLength ?? null,
      },
    });
  }

  // 3. The library: created, or replaced in place.
  const counts = summarize(plan).counts;
  const libraryId = plan.library.id;
  let library: { id: string };
  let before: { name: string; slug: string; version: string } | null = null;
  if (plan.library.action === "create" || !libraryId) {
    library = await tx.standardLibrary.create({
      data: {
        tenantId: actor.tenantId,
        name: plan.library.name,
        slug: plan.library.slug,
        version: plan.library.version,
        sourceName: tables.sourceName,
        createdBy: actor.userId,
      },
      select: { id: true },
    });
  } else {
    // The tenant is part of every lookup and write of the library: a library of another tenant is never read or changed here.
    before = await tx.standardLibrary.findFirst({ where: { id: libraryId, tenantId: actor.tenantId }, select: { name: true, slug: true, version: true } });
    library = await tx.standardLibrary.update({
      where: { id: libraryId, tenantId: actor.tenantId },
      data: { name: plan.library.name, slug: plan.library.slug, version: plan.library.version, sourceName: tables.sourceName },
      select: { id: true },
    });
  }

  const existing = plan.library.action === "update" ? await tx.standardLibraryEntity.findMany({ where: { libraryId: library.id }, select: { id: true, name: true } }) : [];
  const existingIds = new Map(existing.map((e) => [e.name, e.id]));
  const newEntities = plan.entities.filter((e) => e.action === "create");
  if (newEntities.length > 0) {
    await tx.standardLibraryEntity.createMany({
      data: newEntities.map((e) => ({
        libraryId: library.id,
        name: e.name,
        description: e.description,
        category: e.category,
        fields: e.fields as unknown as Prisma.InputJsonValue,
      })),
    });
  }
  for (const e of plan.entities) {
    if (e.action !== "update") continue;
    const id = existingIds.get(e.name);
    if (!id) continue;
    await tx.standardLibraryEntity.update({
      where: { id },
      data: { description: e.description, category: e.category, fields: e.fields as unknown as Prisma.InputJsonValue },
    });
  }
  if (plan.library.removedEntities.length > 0) {
    await tx.standardLibraryEntity.deleteMany({ where: { libraryId: library.id, name: { in: plan.library.removedEntities } } });
  }

  await auditLibrary(tx, actor, {
    action: before ? "UPDATE" : "CREATE",
    libraryId: library.id,
    ...(before ? { beforeState: before } : {}),
    afterState: {
      name: plan.library.name,
      slug: plan.library.slug,
      version: plan.library.version,
      sourceName: tables.sourceName,
      counts,
      rows: plan.rowCounts,
    },
  });
}
