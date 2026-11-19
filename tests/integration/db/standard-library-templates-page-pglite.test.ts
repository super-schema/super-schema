// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { TestDb } from "../../helpers/pglite-db";

// The service is always given its tenant by the context; the cookie-reading resolver is not on this path.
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
import { getTenantLibraryTemplates, listTenantLibraries } from "@/services/standard-library.service";

const db = () => holder.db!.prisma;

const FIELD = {
  name: "id",
  type: "integer",
  nullable: false,
  isKey: true,
  isForeignKey: false,
  role: "data",
  description: "",
  dictionaryEntryName: "Identifier",
};

let n = 0;
/** A tenant with one user, who holds the given role in it. */
async function tenantWith(role: "ADMIN" | "VIEWER" = "VIEWER") {
  const id = ++n;
  const tenant = await db().tenant.create({ data: { name: `Tenant ${id}`, slug: `tenant-${id}` } });
  const user = await db().user.create({ data: { email: `reader-${id}@example.test` } });
  const assignments: Assignment[] = [{ role, scope: { kind: "TENANT", tenantId: tenant.id } }];
  const ctx: ServiceContext = { userId: user.id, userRole: role, assignments, tenantId: tenant.id, prisma: db() };
  return { tenant, user, ctx };
}

type Seed = { name: string; description: string; category: string | null };

/** A library with its entities, stored as the import stores them (a field list per entity). */
async function seedLibrary(tenantId: string, name: string, slug: string, entities: Seed[]) {
  return db().standardLibrary.create({
    data: {
      tenantId,
      name,
      slug,
      createdBy: "seed",
      entities: {
        create: entities.map((e) => ({ name: e.name, description: e.description, category: e.category, fields: [FIELD] })),
      },
    },
  });
}

const SALES_LIBRARY: Seed[] = [
  { name: "Order", description: "Customer orders placed online", category: "Sales" },
  { name: "Customer", description: "Buyers of the company", category: "Sales" },
  { name: "Invoice", description: "Bills issued to customers", category: "Finance" },
  { name: "Refund 50%", description: "Money given back", category: "Finance" },
  { name: "Product", description: "Catalogue entry", category: null },
];

/** Thirty entities in one subject area, to page through. */
const LONG_LIBRARY: Seed[] = Array.from({ length: 30 }, (_, i) => ({
  name: `Entity ${String(i).padStart(2, "0")}`,
  description: `Entity number ${i}`,
  category: "Bulk",
}));

beforeEach(async () => {
  await db().tenant.deleteMany({ where: { isSystem: false } });
});

afterAll(async () => {
  await holder.db?.close();
});

describe("paged tenant library templates on PGlite", () => {
  it("answers only the caller's tenant: another tenant's library with the same slug is never read", async () => {
    const a = await tenantWith();
    const b = await tenantWith();
    await seedLibrary(a.tenant.id, "Enterprise Schema", "enterprise-schema", SALES_LIBRARY);
    await seedLibrary(b.tenant.id, "Enterprise Schema", "enterprise-schema", [
      { name: "Shadow Order", description: "Belongs to tenant B", category: "Sales" },
    ]);

    const ofA = await getTenantLibraryTemplates(a.ctx, { library: "enterprise-schema" });
    expect(ofA.success && ofA.data.total).toBe(5);
    expect(ofA.success && ofA.data.items.map((t) => t.entityName)).not.toContain("Shadow Order");

    const ofB = await getTenantLibraryTemplates(b.ctx, { library: "enterprise-schema" });
    expect(ofB.success && ofB.data.items.map((t) => t.entityName)).toEqual(["Shadow Order"]);

    // Without a library, A's query covers A's libraries only, and B's search finds nothing of A's.
    const allOfA = await getTenantLibraryTemplates(a.ctx);
    expect(allOfA.success && allOfA.data.total).toBe(5);
    const searchB = await getTenantLibraryTemplates(b.ctx, { q: "customer" });
    expect(searchB.success && searchB.data.items.map((t) => t.entityName)).toEqual([]);
  });

  it("filters by subject area and by a search over name and description, case-insensitively, with the search text taken literally", async () => {
    const { tenant, ctx } = await tenantWith();
    await seedLibrary(tenant.id, "Enterprise Schema", "enterprise-schema", SALES_LIBRARY);

    const finance = await getTenantLibraryTemplates(ctx, { library: "enterprise-schema", category: "Finance" });
    expect(finance.success && finance.data.items.map((t) => t.entityName)).toEqual(["Invoice", "Refund 50%"]);
    expect(finance.success && finance.data.total).toBe(2);

    // A name match and a description match; the case of the query does not matter.
    const byDescription = await getTenantLibraryTemplates(ctx, { library: "enterprise-schema", q: "  ONLINE " });
    expect(byDescription.success && byDescription.data.items.map((t) => t.entityName)).toEqual(["Order"]);
    const byName = await getTenantLibraryTemplates(ctx, { library: "enterprise-schema", q: "REFUND" });
    expect(byName.success && byName.data.items.map((t) => t.entityName)).toEqual(["Refund 50%"]);
    const byDescriptionOnly = await getTenantLibraryTemplates(ctx, { library: "enterprise-schema", q: "buyers" });
    expect(byDescriptionOnly.success && byDescriptionOnly.data.items.map((t) => t.entityName)).toEqual(["Customer"]);

    // The subject area and the search combine.
    // Sales has Order (its description says "Customer orders") and Customer (its name); Finance's Invoice is left out by the subject area.
    const combined = await getTenantLibraryTemplates(ctx, { library: "enterprise-schema", category: "Sales", q: "customer" });
    expect(combined.success && combined.data.items.map((t) => t.entityName)).toEqual(["Customer", "Order"]);
    const nothingLeft = await getTenantLibraryTemplates(ctx, { library: "enterprise-schema", category: "Sales", q: "invoice" });
    expect(nothingLeft.success && nothingLeft.data.total).toBe(0);

    // "%" is a literal character of the search, not a wildcard.
    const percent = await getTenantLibraryTemplates(ctx, { q: "50%" });
    expect(percent.success && percent.data.items.map((t) => t.entityName)).toEqual(["Refund 50%"]);
  });

  it("pages in name order with a stable total, serves the last page for a page past the end, and carries the library facts", async () => {
    const { tenant, ctx } = await tenantWith();
    await seedLibrary(tenant.id, "Long Schema", "long-schema", LONG_LIBRARY);

    const first = await getTenantLibraryTemplates(ctx, { library: "long-schema", page: 1, pageSize: 24 });
    expect(first.success).toBe(true);
    if (!first.success) return;
    expect(first.data).toMatchObject({ total: 30, page: 1, pageSize: 24 });
    expect(first.data.items).toHaveLength(24);
    expect(first.data.items[0]).toMatchObject({ entityName: "Entity 00", libraryName: "Long Schema", librarySlug: "long-schema", category: "Bulk" });

    const second = await getTenantLibraryTemplates(ctx, { library: "long-schema", page: "2", pageSize: "24" });
    expect(second.success && second.data.page).toBe(2);
    const names = [...(first.data.items), ...(second.success ? second.data.items : [])].map((t) => t.entityName);
    expect(new Set(names).size).toBe(30);
    expect(names).toEqual([...names].sort());

    // Page 9 of a 2-page result is served as page 2.
    const past = await getTenantLibraryTemplates(ctx, { library: "long-schema", page: 9, pageSize: 24 });
    expect(past.success && past.data).toMatchObject({ page: 2, total: 30 });
    expect(past.success && past.data.items.map((t) => t.entityName)).toEqual(["Entity 24", "Entity 25", "Entity 26", "Entity 27", "Entity 28", "Entity 29"]);

    // A filter that matches nothing: total 0, page 1.
    const none = await getTenantLibraryTemplates(ctx, { library: "long-schema", q: "no such template" });
    expect(none.success && none.data).toEqual({ items: [], total: 0, page: 1, pageSize: 24, skipped: 0 });
  });

  it("refuses a malformed page or page size, and a caller with no assignment in the tenant", async () => {
    const { tenant, ctx } = await tenantWith();
    await seedLibrary(tenant.id, "Enterprise Schema", "enterprise-schema", SALES_LIBRARY);

    expect(await getTenantLibraryTemplates(ctx, { pageSize: "0" })).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
    expect(await getTenantLibraryTemplates(ctx, { pageSize: "500" })).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
    expect(await getTenantLibraryTemplates(ctx, { page: "abc" })).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });

    const stranger: ServiceContext = { ...ctx, assignments: [] };
    expect(await getTenantLibraryTemplates(stranger, { library: "enterprise-schema" })).toMatchObject({ success: false, error: { code: "FORBIDDEN" } });
  });

  it("the library list carries each library's entity count and its subject areas with counts", async () => {
    const { tenant, ctx } = await tenantWith();
    await seedLibrary(tenant.id, "Enterprise Schema", "enterprise-schema", SALES_LIBRARY);

    const libraries = await listTenantLibraries(ctx);
    expect(libraries.success && libraries.data).toEqual([
      expect.objectContaining({
        name: "Enterprise Schema",
        entityCount: 5,
        categories: ["Finance", "Sales"],
        categoryCounts: [
          { name: "Finance", count: 2 },
          { name: "Sales", count: 2 },
        ],
      }),
    ]);
  });
});
