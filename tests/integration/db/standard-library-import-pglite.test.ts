// @vitest-environment node
import ExcelJS from "exceljs";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { TestDb } from "../../helpers/pglite-db";

// The services are always given their tenant by the context; the cookie-reading resolver is not on this path.
vi.mock("@/lib/active-tenant", () => ({
  getActiveTenantId: async () => {
    throw new Error("the tenant is passed in the context in this test");
  },
}));

const holder = vi.hoisted(() => ({ db: undefined as undefined | TestDb }));
vi.mock("@/lib/db", async () => {
  holder.db = await (await import("../../helpers/pglite-db")).createPgliteDb();
  return { prisma: holder.db.prisma };
});

import type { ServiceContext } from "@/types/service-context";
import type { Assignment } from "@/types/schemas/rbac";
import { createFieldDictionaryEntry, listFieldDictionary, updateFieldDictionaryEntry } from "@/services/field-dictionary.service";
import {
  applyEnterpriseImport,
  deleteTenantLibrary,
  getTenantLibraryTemplates,
  listTenantLibraries,
  previewEnterpriseImport,
} from "@/services/standard-library.service";

const db = () => holder.db!.prisma;

/** A small workbook built in the test: the same shape as the template a user downloads. */
async function workbook(attributeRows: (string | number | null)[][], entityRows: (string | null)[][] = []): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const entities = wb.addWorksheet("Entities");
  entities.addRow(["Name", "Subject Area", "Comment"]);
  for (const row of entityRows) entities.addRow(row);
  const attributes = wb.addWorksheet("Attributes");
  attributes.addRow(["Entity", "Attribute", "Data Type", "Primary Key", "Mandatory", "Comment"]);
  for (const row of attributeRows) attributes.addRow(row);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

const BASE_ENTITIES = [
  ["Customer", "Sales", "A buyer"],
  ["Order", "Sales", "An order"],
  ["Product", "Catalog", ""],
];
const BASE_ATTRIBUTES: (string | number | null)[][] = [
  ["Customer", "Customer ID", "Number (10)", "Y", "Y", "Unique id"],
  ["Customer", "Email", "Variable characters (120)", null, null, "Contact"],
  ["Order", "Customer ID", "Number (10)", null, "Y", "Customer reference"],
  ["Order", "Total", "Money", null, null, "Amount"],
  ["Product", "SKU", "Varchar(30)", "Y", "Y", null],
];

let n = 0;
async function tenantWith(role: "ADMIN" | "VIEWER") {
  const id = ++n;
  const tenant = await db().tenant.create({ data: { name: `Tenant ${id}`, slug: `tenant-${id}` } });
  const user = await db().user.create({ data: { email: `importer-${id}@example.test` } });
  const assignments: Assignment[] = [{ role, scope: { kind: "TENANT", tenantId: tenant.id } }];
  const ctx: ServiceContext = { userId: user.id, userRole: role, assignments, tenantId: tenant.id, prisma: db() };
  return { tenant, user, ctx };
}

const file = async (rows = BASE_ATTRIBUTES, entities = BASE_ENTITIES) => [{ name: "model.xlsx", data: await workbook(rows, entities) }];

afterAll(async () => {
  await holder.db?.close();
});

beforeEach(async () => {
  await db().tenant.deleteMany({ where: { isSystem: false } });
});

describe("enterprise model import on PGlite", () => {
  it("applies the workbook: attributes with their full types, domains, and a library of entity templates with audit rows", async () => {
    const { tenant, user, ctx } = await tenantWith("ADMIN");
    const outcome = await applyEnterpriseImport(ctx, await file(), { libraryName: "Enterprise Schema", createDomains: true, updateExisting: false });
    expect(outcome.success).toBe(true);
    if (!outcome.success) return;
    expect(outcome.data.report.counts.attributes).toEqual({ create: 4, update: 0, keep: 0, skip: 0 });
    expect(outcome.data.report.counts.domains).toEqual({ create: 2, update: 0, keep: 0, skip: 0 });
    expect(outcome.data.report.counts.entities).toEqual({ create: 3, update: 0, keep: 0, skip: 0, removed: 0 });

    const dictionary = await db().fieldDictionaryEntry.findMany({ where: { tenantId: tenant.id }, orderBy: { name: "asc" } });
    expect(dictionary.map((d) => [d.name, d.type, d.precision, d.scale, d.maxLength])).toEqual([
      ["Customer ID", "integer", null, null, null],
      ["Email", "string", null, null, 120],
      ["SKU", "string", null, null, 30],
      ["Total", "decimal", 19, 4, null],
    ]);

    const domains = await db().domain.findMany({ where: { tenantId: tenant.id }, orderBy: { name: "asc" } });
    expect(domains.map((d) => d.name)).toEqual(["Catalog", "Sales"]);
    const domainAudit = await db().auditLog.findMany({ where: { entityType: "Domain", tenantId: tenant.id } });
    expect(domainAudit).toHaveLength(2);
    expect(domainAudit[0].userId).toBe(user.id);

    const library = await db().standardLibrary.findFirstOrThrow({ where: { tenantId: tenant.id }, include: { entities: { orderBy: { name: "asc" } } } });
    expect(library).toMatchObject({ name: "Enterprise Schema", slug: "enterprise-schema", version: "1", sourceName: "model.xlsx", createdBy: user.id });
    expect(library.entities.map((e) => [e.name, e.category])).toEqual([
      ["Customer", "Sales"],
      ["Order", "Sales"],
      ["Product", "Catalog"],
    ]);
    const customer = library.entities.find((e) => e.name === "Customer");
    expect(customer?.fields).toEqual([
      expect.objectContaining({ name: "Customer ID", type: "integer", nullable: false, isKey: true, dictionaryEntryName: "Customer ID" }),
      expect.objectContaining({ name: "Email", type: "string", maxLength: 120, nullable: true, dictionaryEntryName: "Email" }),
    ]);

    const libraryAudit = await db().auditLog.findMany({ where: { entityType: "StandardLibrary", entityId: library.id } });
    expect(libraryAudit.map((a) => a.action)).toEqual(["CREATE"]);
  });

  it("is idempotent: a re-import keeps every attribute, domain and entity, keeps the entity ids, and bumps the version", async () => {
    const { tenant, ctx } = await tenantWith("ADMIN");
    const options = { libraryName: "Enterprise Schema", createDomains: true, updateExisting: false };
    await applyEnterpriseImport(ctx, await file(), options);
    const before = await db().standardLibraryEntity.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } });

    const again = await applyEnterpriseImport(ctx, await file(), options);
    expect(again.success).toBe(true);
    if (!again.success) return;
    expect(again.data.report.counts).toEqual({
      domains: { create: 0, update: 0, keep: 2, skip: 0 },
      attributes: { create: 0, update: 0, keep: 4, skip: 0 },
      entities: { create: 0, update: 0, keep: 3, skip: 0, removed: 0 },
    });
    const after = await db().standardLibraryEntity.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } });
    expect(after).toEqual(before);
    expect(await db().fieldDictionaryEntry.count({ where: { tenantId: tenant.id } })).toBe(4);
    expect(await db().domain.count({ where: { tenantId: tenant.id } })).toBe(2);
    const library = await db().standardLibrary.findFirstOrThrow({ where: { tenantId: tenant.id } });
    expect(library.version).toBe("2");
  });

  it("keeps existing attributes unless updateExisting is on, and then overwrites type, description and limits", async () => {
    const { tenant, ctx } = await tenantWith("ADMIN");
    await applyEnterpriseImport(ctx, await file(), { libraryName: "Enterprise Schema", createDomains: true, updateExisting: false });
    const wider = BASE_ATTRIBUTES.map((r) => (r[1] === "Email" ? ["Customer", "Email", "Variable characters (200)", null, null, "Contact address"] : r));

    const kept = await applyEnterpriseImport(ctx, await file(wider), { libraryName: "Enterprise Schema", createDomains: true, updateExisting: false });
    expect(kept.success && kept.data.report.counts.attributes).toEqual({ create: 0, update: 0, keep: 4, skip: 0 });
    const email = await db().fieldDictionaryEntry.findFirstOrThrow({ where: { tenantId: tenant.id, name: "Email" } });
    expect(email).toMatchObject({ maxLength: 120, description: "Contact" });

    const updated = await applyEnterpriseImport(ctx, await file(wider), { libraryName: "Enterprise Schema", createDomains: true, updateExisting: true });
    expect(updated.success && updated.data.report.counts.attributes).toEqual({ create: 0, update: 1, keep: 3, skip: 0 });
    const email2 = await db().fieldDictionaryEntry.findFirstOrThrow({ where: { tenantId: tenant.id, name: "Email" } });
    expect(email2).toMatchObject({ maxLength: 200, description: "Contact address" });
  });

  it("creates no domain when domain creation is off, and warns that the domain is not created", async () => {
    const { tenant, ctx } = await tenantWith("ADMIN");
    const options = { libraryName: "Enterprise Schema", createDomains: false, updateExisting: false };
    const preview = await previewEnterpriseImport(ctx, await file(), options);
    expect(preview.success && preview.data.report.warnings.map((w) => w.code)).toContain("domain-skipped");
    const applied = await applyEnterpriseImport(ctx, await file(), options);
    expect(applied.success && applied.data.report.counts.domains).toEqual({ create: 0, update: 0, keep: 0, skip: 2 });
    expect(await db().domain.count({ where: { tenantId: tenant.id } })).toBe(0);
    // The library still lists its entities under their subject areas.
    const library = await db().standardLibrary.findFirstOrThrow({ where: { tenantId: tenant.id }, include: { entities: true } });
    expect(library.entities.map((e) => e.category).sort()).toEqual(["Catalog", "Sales", "Sales"]);
  });

  it("previews without writing anything", async () => {
    const { tenant, ctx } = await tenantWith("ADMIN");
    const preview = await previewEnterpriseImport(ctx, await file(), { libraryName: "Enterprise Schema", createDomains: true, updateExisting: false });
    expect(preview.success).toBe(true);
    if (preview.success) expect(preview.data.report.typeMapping.map((t) => t.source)).toEqual(expect.arrayContaining(["Number (10)", "Money"]));
    expect(await db().standardLibrary.count({ where: { tenantId: tenant.id } })).toBe(0);
    expect(await db().fieldDictionaryEntry.count({ where: { tenantId: tenant.id } })).toBe(0);
  });

  it("replaces a library: entities no longer in the sheet are removed, and their enterprise attributes are kept", async () => {
    const { tenant, ctx } = await tenantWith("ADMIN");
    const options = { libraryName: "Enterprise Schema", createDomains: true, updateExisting: false };
    await applyEnterpriseImport(ctx, await file(), options);
    const reduced = BASE_ATTRIBUTES.filter((r) => r[0] !== "Product");
    const replaced = await applyEnterpriseImport(ctx, await file(reduced, BASE_ENTITIES.slice(0, 2)), options);
    expect(replaced.success && replaced.data.report.counts.entities).toEqual({ create: 0, update: 0, keep: 2, skip: 0, removed: 1 });
    const library = await db().standardLibrary.findFirstOrThrow({ where: { tenantId: tenant.id }, include: { entities: { orderBy: { name: "asc" } } } });
    expect(library.entities.map((e) => e.name)).toEqual(["Customer", "Order"]);
    expect(await db().fieldDictionaryEntry.findFirst({ where: { tenantId: tenant.id, name: "SKU" } })).not.toBeNull();
  });

  it("rolls back everything when a write fails: no domain, attribute or library is left behind", async () => {
    const { tenant, ctx } = await tenantWith("ADMIN");
    const ghost: ServiceContext = { ...ctx, userId: "no-such-user" };
    const applied = await applyEnterpriseImport(ghost, await file(), { libraryName: "Enterprise Schema", createDomains: true, updateExisting: false });
    expect(applied).toMatchObject({ success: false, error: { code: "USER_MISSING" } });
    expect(await db().domain.count({ where: { tenantId: tenant.id } })).toBe(0);
    expect(await db().fieldDictionaryEntry.count({ where: { tenantId: tenant.id } })).toBe(0);
    expect(await db().standardLibrary.count({ where: { tenantId: tenant.id } })).toBe(0);
  });

  it("refuses another tenant's library on preview and on apply, and changes neither tenant", async () => {
    const owner = await tenantWith("ADMIN");
    const other = await tenantWith("ADMIN");
    const first = await applyEnterpriseImport(owner.ctx, await file(), { libraryName: "Enterprise Schema" });
    expect(first.success).toBe(true);
    const foreign = await db().standardLibrary.findFirstOrThrow({ where: { tenantId: owner.tenant.id } });

    const preview = await previewEnterpriseImport(other.ctx, await file(), { libraryName: "Enterprise Schema", libraryId: foreign.id });
    expect(preview).toMatchObject({ success: false, error: { code: "LIBRARY_NOT_FOUND" } });
    const applied = await applyEnterpriseImport(other.ctx, await file(BASE_ATTRIBUTES.slice(0, 2)), {
      libraryName: "Renamed by another tenant",
      libraryId: foreign.id,
    });
    expect(applied).toMatchObject({ success: false, error: { code: "LIBRARY_NOT_FOUND" } });

    expect(await db().standardLibrary.count({ where: { tenantId: other.tenant.id } })).toBe(0);
    const unchanged = await db().standardLibrary.findUniqueOrThrow({ where: { id: foreign.id }, select: { name: true, version: true } });
    expect(unchanged).toEqual({ name: "Enterprise Schema", version: "1" });
  });

  it("refuses a built-in library name and a viewer, and writes nothing", async () => {
    const admin = await tenantWith("ADMIN");
    const reserved = await applyEnterpriseImport(admin.ctx, await file(), { libraryName: "Financial", createDomains: true, updateExisting: false });
    expect(reserved).toMatchObject({ success: false, error: { code: "LIBRARY_NAME_RESERVED" } });
    expect(await db().standardLibrary.count({ where: { tenantId: admin.tenant.id } })).toBe(0);

    const viewer = await tenantWith("VIEWER");
    const denied = await applyEnterpriseImport(viewer.ctx, await file(), { libraryName: "Enterprise Schema", createDomains: true, updateExisting: false });
    expect(denied).toMatchObject({ success: false, error: { code: "FORBIDDEN" } });
    const previewDenied = await previewEnterpriseImport(viewer.ctx, await file(), { libraryName: "Enterprise Schema", createDomains: true, updateExisting: false });
    expect(previewDenied).toMatchObject({ success: false, error: { code: "FORBIDDEN" } });
    expect(await db().domain.count({ where: { tenantId: viewer.tenant.id } })).toBe(0);
  });

  it("lets a tenant member read the libraries and their templates, and lets only an administrator delete one", async () => {
    const admin = await tenantWith("ADMIN");
    await applyEnterpriseImport(admin.ctx, await file(), { libraryName: "Enterprise Schema", createDomains: true, updateExisting: false });

    const member: ServiceContext = { ...admin.ctx, userRole: "VIEWER", assignments: [{ role: "VIEWER", scope: { kind: "TENANT", tenantId: admin.tenant.id } }] };
    const libraries = await listTenantLibraries(member);
    expect(libraries.success && libraries.data).toEqual([
      expect.objectContaining({ name: "Enterprise Schema", slug: "enterprise-schema", entityCount: 3, categories: ["Catalog", "Sales"] }),
    ]);
    const templates = await getTenantLibraryTemplates(member);
    expect(templates.success).toBe(true);
    if (templates.success) {
      expect(templates.data.items.map((t) => [t.entityName, t.source, t.category, t.fields.length])).toEqual([
        ["Customer", "enterprise-schema", "Sales", 2],
        ["Order", "enterprise-schema", "Sales", 2],
        ["Product", "enterprise-schema", "Catalog", 1],
      ]);
      expect(templates.data.items[0]).toMatchObject({ standardName: "Enterprise Schema", libraryName: "Enterprise Schema", librarySlug: "enterprise-schema" });
    }

    const library = await db().standardLibrary.findFirstOrThrow({ where: { tenantId: admin.tenant.id } });
    expect(await deleteTenantLibrary(member, library.id)).toMatchObject({ success: false, error: { code: "FORBIDDEN" } });
    const deleted = await deleteTenantLibrary(admin.ctx, library.id);
    expect(deleted.success).toBe(true);
    expect(await db().standardLibraryEntity.count({ where: { libraryId: library.id } })).toBe(0);
    expect(await db().fieldDictionaryEntry.count({ where: { tenantId: admin.tenant.id } })).toBe(4);
    const audit = await db().auditLog.findMany({ where: { entityType: "StandardLibrary", entityId: library.id }, orderBy: { timestamp: "asc" } });
    expect(audit.map((a) => a.action)).toEqual(["CREATE", "DELETE"]);
  });

  it("keeps precision, scale and maximum length on dictionary entries through create, list and update", async () => {
    const { tenant } = await tenantWith("ADMIN");
    const created = await createFieldDictionaryEntry(tenant.id, { name: "Amount", type: "decimal", precision: 12, scale: 2 });
    expect(created.success && created.data).toMatchObject({ precision: 12, scale: 2, maxLength: null });
    const short = await createFieldDictionaryEntry(tenant.id, { name: "Code", type: "string", maxLength: 8 });
    expect(short.success && short.data).toMatchObject({ precision: null, scale: null, maxLength: 8 });

    const listed = await listFieldDictionary(tenant.id);
    expect(listed.success && listed.data.map((e) => [e.name, e.precision, e.scale, e.maxLength])).toEqual([
      ["Amount", 12, 2, null],
      ["Code", null, null, 8],
    ]);

    const patched = await updateFieldDictionaryEntry(tenant.id, created.success ? created.data.id : "", { scale: 4 });
    expect(patched.success && patched.data).toMatchObject({ precision: 12, scale: 4 });
    const bad = await updateFieldDictionaryEntry(tenant.id, created.success ? created.data.id : "", { precision: 3, scale: 5 });
    expect(bad).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
    const orphanScale = await createFieldDictionaryEntry(tenant.id, { name: "Bad", type: "decimal", scale: 2 });
    expect(orphanScale).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
  });
});
