// @vitest-environment node
/**
 * The field dictionary list read on PGlite: the search (name, description, exact alias), the stable order (name, then id), the page
 * windows with the total, and the usage counts of a page's entries only.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TestDb } from "../../helpers/pglite-db";

const holder = vi.hoisted(() => ({ db: undefined as undefined | TestDb }));
vi.mock("@/lib/db", async () => {
  holder.db = await (await import("../../helpers/pglite-db")).createPgliteDb();
  return { prisma: holder.db.prisma };
});

import { createFieldDictionaryEntry, dictionaryUsageCounts, listFieldDictionaryPage } from "@/services/field-dictionary.service";

const db = () => holder.db!.prisma;
let n = 0;
const mkTenant = () => db().tenant.create({ data: { name: `P${++n}`, slug: `p${n}` } });

afterAll(async () => {
  await holder.db?.close();
});
beforeEach(async () => {
  await db().field.deleteMany();
  await db().entity.deleteMany();
  await db().user.deleteMany({ where: { email: "dict-page@example.test" } });
  await db().fieldDictionaryEntry.deleteMany();
  await db().tenant.deleteMany({ where: { isSystem: false } });
});

async function seed(tenantId: string, rows: { name: string; description?: string; aliases?: string[] }[]) {
  for (const r of rows) {
    const created = await createFieldDictionaryEntry(tenantId, { name: r.name, type: "string", description: r.description ?? "", aliases: r.aliases ?? [] });
    if (!created.success) throw new Error(created.error.message);
  }
}

describe("field dictionary list page on PGlite", () => {
  it("pages in name order with the total, and a page past the end is served as the last page", async () => {
    const t = await mkTenant();
    await seed(t.id, Array.from({ length: 7 }, (_, i) => ({ name: `f${i}` })).reverse());
    const first = await listFieldDictionaryPage(t.id, { page: 1, pageSize: 3 });
    expect(first.success && first.data.items.map((e) => e.name)).toEqual(["f0", "f1", "f2"]);
    expect(first.success && first.data.total).toBe(7);
    const last = await listFieldDictionaryPage(t.id, { page: 3, pageSize: 3 });
    expect(last.success && last.data.items.map((e) => e.name)).toEqual(["f6"]);
    const beyond = await listFieldDictionaryPage(t.id, { page: 9, pageSize: 3 });
    expect(beyond.success && beyond.data.items.map((e) => e.name)).toEqual(["f6"]);
    expect(beyond.success && beyond.data).toMatchObject({ page: 3, total: 7 });
  });

  it("searches the name and the description case-insensitively, and an alias exactly", async () => {
    const t = await mkTenant();
    await seed(t.id, [
      { name: "Email", description: "Where the invoice goes" },
      { name: "phone", description: "Contact number" },
      { name: "zip", description: "Postal code", aliases: ["postcode"] },
    ]);
    const byName = await listFieldDictionaryPage(t.id, { q: "EMAIL" });
    expect(byName.success && byName.data.items.map((e) => e.name)).toEqual(["Email"]);
    const byDescription = await listFieldDictionaryPage(t.id, { q: "invoice" });
    expect(byDescription.success && byDescription.data.items.map((e) => e.name)).toEqual(["Email"]);
    const byAlias = await listFieldDictionaryPage(t.id, { q: "postcode" });
    expect(byAlias.success && byAlias.data.items.map((e) => e.name)).toEqual(["zip"]);
    const none = await listFieldDictionaryPage(t.id, { q: "nothing-like-this" });
    expect(none.success && none.data).toMatchObject({ items: [], total: 0 });
  });

  it("the search counts every match, not just the page; the text is trimmed", async () => {
    const t = await mkTenant();
    await seed(t.id, Array.from({ length: 12 }, (_, i) => ({ name: `item${String(i).padStart(2, "0")}`, description: "shared" })));
    const page = await listFieldDictionaryPage(t.id, { q: "  SHARED ", page: 2, pageSize: 10 });
    expect(page.success && page.data.total).toBe(12);
    expect(page.success && page.data.items.map((e) => e.name)).toEqual(["item10", "item11"]);
    expect(page.success && page.data.q).toBe("SHARED");
  });

  it("scopes the list and its search to the tenant", async () => {
    const a = await mkTenant();
    const b = await mkTenant();
    await seed(a.id, [{ name: "shared-name" }]);
    await seed(b.id, [{ name: "shared-name-b" }]);
    const list = await listFieldDictionaryPage(a.id, { q: "shared" });
    expect(list.success && list.data.items.map((e) => e.name)).toEqual(["shared-name"]);
  });

  it("the usage counts are read for the given entries only", async () => {
    const t = await mkTenant();
    await seed(t.id, [{ name: "a" }, { name: "b" }]);
    const entries = await db().fieldDictionaryEntry.findMany({ where: { tenantId: t.id } });
    const owner = await db().user.create({ data: { email: "dict-page@example.test" } });
    const entity = await db().entity.create({ data: { name: "Customer", slug: "customer", tenantId: t.id, ownerId: owner.id } });
    await db().field.create({ data: { entityId: entity.id, name: "x", slug: "x", type: "string", sortOrder: 0, dictionaryEntryId: entries[0].id } });
    const onlyFirst = await dictionaryUsageCounts(t.id, [entries[0].id]);
    expect(onlyFirst).toEqual({ [entries[0].id]: 1 });
    expect(await dictionaryUsageCounts(t.id, [])).toEqual({});
  });
});
