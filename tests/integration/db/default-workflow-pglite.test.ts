import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPGlite } from "@/lib/pglite-adapter";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";
import type { ServiceContext } from "@/types/service-context";

const h = vi.hoisted(() => ({ db: null as unknown as PrismaClient }));
vi.mock("@/lib/db", () => ({ prisma: new Proxy({}, { get(_t, p) { const v = Reflect.get(h.db, p); return typeof v === "function" ? v.bind(h.db) : v; } }) }));
import { resolveDefaultWorkflow } from "@/services/deployments/default-workflow";
import { saveTenantDeploymentWorkflow } from "@/services/deployment-workflow.service";

let pg: PGlite;
const ctx = (): ServiceContext => ({ userId: "actor", userRole: "VIEWER", assignments: [{ role: "ADMIN", scope: { kind: "TENANT", tenantId: "tenant" } }], tenantId: "tenant", prisma: h.db });
const originalKey = process.env.SECRETS_ENCRYPTION_KEY;

beforeAll(async () => {
  process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
  pg = new PGlite();
  await applyPgliteMigrations(pg);
  h.db = new PrismaClient({ adapter: new PrismaPGlite(pg) });
}, 120000);
afterAll(async () => { await h.db?.$disconnect(); await pg?.close(); if (originalKey === undefined) delete process.env.SECRETS_ENCRYPTION_KEY; else process.env.SECRETS_ENCRYPTION_KEY = originalKey; });

let connectionId: string;
beforeEach(async () => {
  for (const remove of [() => h.db.deploymentWorkflow.deleteMany(), () => h.db.deploymentConnection.deleteMany(), () => h.db.userRole.deleteMany(), () => h.db.eventSpec.deleteMany(), () => h.db.entity.deleteMany(), () => h.db.product.deleteMany(), () => h.db.domain.deleteMany(), () => h.db.tenant.deleteMany()]) await remove();
  await h.db.user.upsert({ where: { id: "actor" }, update: {}, create: { id: "actor", email: "actor@example.test" } });
  await h.db.tenant.create({ data: { id: "tenant", name: "T", slug: "t", deploymentEnvironments: ["development", "staging", "production"], deploymentTargetMethods: { avro: ["registry"], asyncapi: ["registry", "git"] } } });
  await h.db.userRole.create({ data: { userId: "actor", role: "ADMIN", scopeKey: "T:tenant", tenantId: "tenant" } });
  await h.db.domain.create({ data: { id: "domain", tenantId: "tenant", name: "D", slug: "d" } });
  await h.db.product.create({ data: { id: "product", domainId: "domain", name: "P", slug: "p" } });
  await h.db.eventSpec.create({ data: { id: "event", name: "orders", tenantId: "tenant", domainId: "domain", productId: "product", document: {} } });
  await h.db.entity.create({ data: { id: "shared", name: "Money", slug: "money", tenantId: "tenant", ownerId: "actor" } });
  connectionId = (await h.db.deploymentConnection.create({ data: { tenantId: "tenant", name: "Registry", method: "registry", config: { url: "https://registry.example" }, credentials: "sealed", createdBy: "actor" } })).id;
});

const workflow = (data: { name: string; productId?: string; isDefault?: boolean; active?: boolean; environment?: string; targets?: string[] }) =>
  h.db.deploymentWorkflow.create({ data: { tenantId: "tenant", connectionId, format: data.targets?.[0] ?? "asyncapi", supportedTargets: data.targets ?? ["asyncapi"], environment: data.environment ?? "development", settings: {}, createdBy: "actor", name: data.name, productId: data.productId, isDefault: data.isDefault ?? false, active: data.active ?? true } });
const event = { kind: "event" as const, id: "event", productId: "product" };

describe("resolveDefaultWorkflow", () => {
  it("uses the product default", async () => {
    await workflow({ name: "Tenant", isDefault: true });
    const product = await workflow({ name: "Product", productId: "product", isDefault: true, environment: "staging" });
    expect(await resolveDefaultWorkflow(h.db, event)).toMatchObject({ id: product.id, name: "Product", environment: "staging", method: "registry", source: "product" });
  });

  it("falls back to the tenant default when the product has none or it is inactive", async () => {
    const tenant = await workflow({ name: "Tenant", isDefault: true });
    expect(await resolveDefaultWorkflow(h.db, event)).toMatchObject({ id: tenant.id, source: "tenant" });
    await workflow({ name: "Product", productId: "product", isDefault: true, active: false });
    expect(await resolveDefaultWorkflow(h.db, event)).toMatchObject({ id: tenant.id, source: "tenant" });
  });

  it("skips a default that cannot deliver an event (no AsyncAPI target), falling back to the tenant default", async () => {
    await workflow({ name: "Product avro", productId: "product", isDefault: true, targets: ["avro"] });
    expect(await resolveDefaultWorkflow(h.db, event)).toBeNull();
    const tenant = await workflow({ name: "Tenant", isDefault: true });
    expect(await resolveDefaultWorkflow(h.db, event)).toMatchObject({ id: tenant.id, source: "tenant", skippedProductDefault: "Product avro" });
  });

  it("returns null when neither exists", async () => {
    await workflow({ name: "Product, not default", productId: "product" });
    expect(await resolveDefaultWorkflow(h.db, event)).toBeNull();
  });

  it("uses the tenant default for a tenant-level entity", async () => {
    const tenant = await workflow({ name: "Tenant", isDefault: true });
    expect(await resolveDefaultWorkflow(h.db, { kind: "entity", id: "shared" })).toMatchObject({ id: tenant.id, source: "tenant" });
  });

  it("lists the tenant environments, in order, for a workflow GitOps does not manage", async () => {
    await workflow({ name: "Product", productId: "product", isDefault: true });
    expect((await resolveDefaultWorkflow(h.db, event))?.environments).toEqual(["development", "staging", "production"]);
  });
});

describe("saveTenantDeploymentWorkflow", () => {
  it("saving a tenant default replaces the previous one", async () => {
    const first = (await saveTenantDeploymentWorkflow("tenant", { name: "Tenant dev", connectionId, supportedTargets: ["asyncapi"], environment: "development", active: true, isDefault: true, settings: {} }, ctx())) as { id: string };
    const second = (await saveTenantDeploymentWorkflow("tenant", { name: "Tenant staging", connectionId, supportedTargets: ["asyncapi"], environment: "staging", active: true, isDefault: true, settings: {} }, ctx())) as { id: string };
    const rows = await h.db.deploymentWorkflow.findMany({ where: { tenantId: "tenant", productId: null, entityId: null }, orderBy: { name: "asc" } });
    expect(rows.map((r) => [r.id, r.isDefault])).toEqual([[first.id, false], [second.id, true]]);
  });
});
