import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPGlite } from "@/lib/pglite-adapter";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";
import type { Principal } from "@/lib/access/principal";

const h = vi.hoisted(() => ({ db: null as unknown as PrismaClient }));
vi.mock("@/lib/db", () => ({ prisma: new Proxy({}, { get(_target, property) { const value = Reflect.get(h.db, property); return typeof value === "function" ? value.bind(h.db) : value; } }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
// The session lookup (next-auth) is not under test: the principal is handed in.
vi.mock("@/lib/access/principal", () => ({ getPrincipal: vi.fn() }));
import { loadTenantTabs } from "@/services/tenant-tabs.service";

let pg: PGlite;
const tab = (id: string, name: string, description = "") => ({ id, name, slug: id, description });

beforeAll(async () => {
  pg = new PGlite();
  await applyPgliteMigrations(pg);
  h.db = new PrismaClient({ adapter: new PrismaPGlite(pg) });
}, 120000);
afterAll(async () => { await h.db?.$disconnect(); await pg?.close(); });
beforeEach(async () => {
  await h.db.tenant.deleteMany();
  await h.db.tenant.create({ data: { id: "acme", name: "Acme", slug: "acme", description: "Payments and identity" } });
  await h.db.tenant.create({ data: { id: "globex", name: "Globex", slug: "globex" } });
  await h.db.tenant.create({ data: { id: "initech", name: "Initech", slug: "initech", isActive: false } });
});

describe("tenant tabs", () => {
  it("lists only the tenants the viewer administers", async () => {
    const viewer: Principal = { userId: "u", email: "u@example.test", isGlobalAdmin: false, assignments: [
      { role: "ADMIN", scope: { kind: "TENANT", tenantId: "acme" } },
      { role: "VIEWER", scope: { kind: "TENANT", tenantId: "globex" } },
    ] };
    expect(await loadTenantTabs(viewer, "acme")).toEqual({ tenants: [tab("acme", "Acme", "Payments and identity")], active: tab("acme", "Acme", "Payments and identity") });
  });

  it("a platform administrator sees every active tenant, plus the active one when it is inactive", async () => {
    const admin: Principal = { userId: "a", email: "a@example.test", isGlobalAdmin: true, assignments: [{ role: "ADMIN", scope: { kind: "GLOBAL" } }] };
    expect((await loadTenantTabs(admin, "globex")).tenants.map((t) => t.id)).toEqual(["acme", "globex"]);
    const inactive = await loadTenantTabs(admin, "initech");
    expect(inactive.tenants.map((t) => t.id)).toEqual(["acme", "globex", "initech"]);
    expect(inactive.active).toEqual(tab("initech", "Initech"));
  });
});
