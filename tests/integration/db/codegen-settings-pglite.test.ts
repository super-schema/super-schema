import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPGlite } from "@/lib/pglite-adapter";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";
import { setGeneratorRunnerForTests } from "@/lib/codegen/runner";
import type { ServiceContext } from "@/types/service-context";

const h = vi.hoisted(() => ({ db: null as unknown as PrismaClient }));
vi.mock("@/lib/db", () => ({ prisma: new Proxy({}, { get(_target, property) { const value = Reflect.get(h.db, property); return typeof value === "function" ? value.bind(h.db) : value; } }) }));
import { getCodeGeneratorSettings, loadCodegenSettings, saveCodeGeneratorSettings } from "@/services/codegen-settings.service";
import { getTenantWorkflowConfiguration } from "@/services/deployment-workflow.service";

let pg: PGlite;
const platformAdmin = (): ServiceContext => ({ userId: "actor", userRole: "ADMIN", assignments: [{ role: "ADMIN", scope: { kind: "GLOBAL" } }], tenantId: "acme", prisma: h.db });
const tenantAdmin = (tenantId: string): ServiceContext => ({ userId: "actor", userRole: "VIEWER", assignments: [{ role: "ADMIN", scope: { kind: "TENANT", tenantId } }], tenantId, prisma: h.db });

beforeAll(async () => {
  pg = new PGlite();
  expect(await applyPgliteMigrations(pg)).toContain("20261130100000_platform_code_generators");
  h.db = new PrismaClient({ adapter: new PrismaPGlite(pg) });
}, 120000);
afterAll(async () => { await h.db?.$disconnect(); await pg?.close(); });
beforeEach(async () => {
  await h.db.codegenConfig.deleteMany();
  await h.db.tenant.deleteMany();
  await h.db.user.upsert({ where: { id: "actor" }, update: {}, create: { id: "actor", email: "actor@example.test" } });
  await h.db.tenant.create({ data: { id: "acme", name: "Acme", slug: "acme" } });
  await h.db.tenant.create({ data: { id: "globex", name: "Globex", slug: "globex" } });
});

describe("platform code generation settings", () => {
  it("are empty until a platform administrator saves them", async () => {
    expect(await loadCodegenSettings()).toEqual({ enabled: {}, defaults: {}, locked: {} });
  });

  it("a platform administrator's settings apply to every tenant", async () => {
    setGeneratorRunnerForTests({ availability: async (ids) => Object.fromEntries(ids.map((id) => [id, { available: true }])), run: vi.fn() });
    try {
      await saveCodeGeneratorSettings({ enabled: { code: true }, packagePattern: "com.{tenant}.{product}.{schema}" }, platformAdmin());
      expect(await loadCodegenSettings()).toEqual({ enabled: { code: true }, defaults: {}, locked: {}, packagePattern: "com.{tenant}.{product}.{schema}" });
      const globex = await getTenantWorkflowConfiguration("globex", tenantAdmin("globex"));
      expect(globex.codeGenerators.map((g) => g.id)).toEqual(["code"]);
      const view = await getCodeGeneratorSettings(platformAdmin());
      expect(view.generators.find((g) => g.id === "code")).toMatchObject({ enabled: true, available: true, label: "Java code generation", category: "code" });
      // Only generators that passed the smoke test are catalogued and offered; removed ones are unknown.
      expect(view.generators.find((g) => g.id === "asyncapi-nodejs")).toBeUndefined();
    } finally { setGeneratorRunnerForTests(null); }
  });

  it("a tenant administrator cannot read or change them", async () => {
    await expect(saveCodeGeneratorSettings({ enabled: { code: true } }, tenantAdmin("acme"))).rejects.toThrow("Platform administrator access is required to configure code generation");
    await expect(getCodeGeneratorSettings(tenantAdmin("acme"))).rejects.toThrow("Platform administrator access is required to configure code generation");
    expect(await h.db.codegenConfig.count()).toBe(0);
  });
});
