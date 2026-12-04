import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import type { TestDb } from "../../helpers/pglite-db";

const holder = vi.hoisted(() => ({ db: undefined as undefined | TestDb }));
vi.mock("@/lib/db", async () => {
  holder.db = await (await import("../../helpers/pglite-db")).createPgliteDb();
  return { prisma: holder.db.prisma };
});

import { updateProduct } from "@/services/product.service";
import { GITOPS_AUTHORING_MESSAGE } from "@/lib/gitops/tenant-mode";
import type { ServiceContext } from "@/types/service-context";

const prisma = () => holder.db!.prisma;
let ctx: ServiceContext;
beforeAll(async () => {
  const user = await prisma().user.create({ data: { email: "roles-guard@example.test" } });
  ctx = { userId: user.id, userRole: "AUTHOR", tenantId: "t", prisma: prisma() };
}, 120_000);
afterAll(async () => { await holder.db?.close(); });

async function product(contentStorage: "database" | "git") {
  const tenant = await prisma().tenant.create({ data: { id: `t-${contentStorage}`, name: contentStorage, slug: `s-${contentStorage}`, contentStorage } });
  const domain = await prisma().domain.create({ data: { name: "d", slug: "d", tenantId: tenant.id } });
  return prisma().product.create({ data: { domainId: domain.id, name: "P", slug: "p" } });
}

describe("updateProduct requiredRoles against the real database", () => {
  it("stores sorted roles for a database tenant", async () => {
    const p = await product("database");
    const r = await updateProduct(p.id, { requiredRoles: [" roles/b", "roles/a"] }, ctx);
    expect(r.success).toBe(true);
    expect((await prisma().product.findUniqueOrThrow({ where: { id: p.id } })).requiredRoles).toEqual(["roles/a", "roles/b"]);
  });

  it("is refused for a Git-mode tenant and leaves the row unchanged", async () => {
    const p = await product("git");
    const r = await updateProduct(p.id, { requiredRoles: ["roles/a"] }, ctx);
    expect(r).toEqual({ success: false, error: { code: "GITOPS_AUTHORING_REQUIRED", message: GITOPS_AUTHORING_MESSAGE } });
    expect((await prisma().product.findUniqueOrThrow({ where: { id: p.id } })).requiredRoles).toEqual([]);
  });
});
