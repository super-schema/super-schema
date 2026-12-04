// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPGlite } from "@/lib/pglite-adapter";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";
import { projectionTransaction } from "@/lib/gitops/projection-transaction";

let pg: PGlite;
let db: PrismaClient;

beforeAll(async () => {
  pg = new PGlite();
  await applyPgliteMigrations(pg);
  db = new PrismaClient({ adapter: new PrismaPGlite(pg) });
}, 120000);
afterAll(async () => {
  await db?.$disconnect();
  await pg?.close();
});
beforeEach(async () => {
  await db.tenant.updateMany({ data: { contentStorage: "database" } });
  for (const clear of [() => db.deploymentWorkflow.deleteMany(), () => db.deploymentConnection.deleteMany(), () => db.productTier.deleteMany(), () => db.tenant.deleteMany(), () => db.user.deleteMany()]) await clear();
  await db.user.create({ data: { id: "u", email: "u@example.test" } });
  await db.tenant.create({ data: { id: "git", name: "Git", slug: "git" } });
  await db.tenant.create({ data: { id: "db", name: "Db", slug: "db" } });
  await db.tenant.update({ where: { id: "git" }, data: { contentStorage: "git" } });
});

const connection = (tenantId: string, extra: Record<string, unknown> = {}) => ({ data: { tenantId, name: `c-${Math.random()}`, method: "http", config: { url: "https://x.example" }, credentialRef: "r", createdBy: "u", ...extra } });

describe("Git-mode write guard covers configuration", () => {
  it("rejects a direct connection write in a Git tenant", async () => {
    await expect(db.deploymentConnection.create(connection("git"))).rejects.toThrow("GITOPS_AUTHORING_REQUIRED");
  });

  it("rejects a write to a configuration column of the tenant row", async () => {
    for (const data of [{ deploymentEnvironments: ["a"] }, { deploymentEnvironmentDetails: { a: { description: "x" } } }, { deploymentTargetMethods: { avro: ["git"] } }, { schemaPolicy: { compatibility: "FULL" } }])
      await expect(db.tenant.update({ where: { id: "git" }, data }), Object.keys(data)[0]).rejects.toThrow("GITOPS_AUTHORING_REQUIRED");
  });

  it("allows the tenant's storage bookkeeping", async () => {
    await db.tenant.update({ where: { id: "git" }, data: { storageRevision: { increment: 1 } } });
  });

  it("allows the same writes inside a projection transaction", async () => {
    await projectionTransaction(db, async (tx) => {
      await tx.deploymentConnection.create(connection("git"));
      await tx.tenant.update({ where: { id: "git" }, data: { deploymentEnvironments: ["a", "b"] } });
    });
    expect(await db.deploymentConnection.count({ where: { tenantId: "git" } })).toBe(1);
    expect((await db.tenant.findUniqueOrThrow({ where: { id: "git" } })).deploymentEnvironments).toEqual(["a", "b"]);
  });

  it("lets the app's own (system) rows change", async () => {
    await db.tenant.update({ where: { id: "git" }, data: { contentStorage: "database" } });
    const row = await db.deploymentConnection.create(connection("git", { system: true }));
    await db.tenant.update({ where: { id: "git" }, data: { contentStorage: "git" } });
    await db.deploymentConnection.update({ where: { id: row.id }, data: { active: false, revision: { increment: 1 } } });
    await db.deploymentConnection.create(connection("git", { system: true }));
    await db.deploymentConnection.delete({ where: { id: row.id } });
  });

  it("does not guard a database-mode tenant", async () => {
    await db.deploymentConnection.create(connection("db"));
    await db.tenant.update({ where: { id: "db" }, data: { deploymentEnvironments: ["x"], schemaPolicy: {} } });
    expect(await db.deploymentConnection.count({ where: { tenantId: "db" } })).toBe(1);
  });

  it("guards a tenant's tier and leaves a built-in tier writable", async () => {
    await db.productTier.create({ data: { name: "Built-in", displayColor: "#000", bgColor: "#fff", textColor: "#000" } });
    await db.productTier.updateMany({ where: { tenantId: null }, data: { description: "edited" } });
    await expect(db.productTier.create({ data: { tenantId: "git", name: "Own", displayColor: "#000", bgColor: "#fff", textColor: "#000" } })).rejects.toThrow("GITOPS_AUTHORING_REQUIRED");
    await db.productTier.create({ data: { tenantId: "db", name: "Own", displayColor: "#000", bgColor: "#fff", textColor: "#000" } });
  });
});
