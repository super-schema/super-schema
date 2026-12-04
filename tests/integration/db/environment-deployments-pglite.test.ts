import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPGlite } from "@/lib/pglite-adapter";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";
import { recordEnvironmentDeployment } from "@/services/deployments/environment-deployments";

// The one "version on environment" table (spec 2026-11-26-publish-is-deploy-design.md §Data) and the tenant default workflow.
let pg: PGlite;
let db: PrismaClient;

beforeAll(async () => {
  pg = new PGlite();
  await applyPgliteMigrations(pg);
  db = new PrismaClient({ adapter: new PrismaPGlite(pg) });
}, 120000);
afterAll(async () => { await db?.$disconnect(); await pg?.close(); });

let versionId: string, otherVersionId: string, connectionId: string;
beforeEach(async () => {
  for (const remove of [() => db.environmentDeployment.deleteMany(), () => db.deploymentRun.deleteMany(), () => db.deploymentWorkflow.deleteMany(), () => db.deploymentConnection.deleteMany(), () => db.eventSpec.deleteMany(), () => db.entity.deleteMany(), () => db.product.deleteMany(), () => db.domain.deleteMany(), () => db.tenant.deleteMany()]) await remove();
  await db.user.upsert({ where: { id: "actor" }, update: {}, create: { id: "actor", email: "actor@example.test" } });
  await db.tenant.create({ data: { id: "tenant", name: "T", slug: "t" } });
  await db.domain.create({ data: { id: "domain", tenantId: "tenant", name: "D", slug: "d" } });
  await db.product.create({ data: { id: "product", domainId: "domain", name: "P", slug: "p" } });
  await db.eventSpec.create({ data: { id: "event", name: "orders", tenantId: "tenant", domainId: "domain", productId: "product", document: {} } });
  await db.entity.create({ data: { id: "entity", name: "Order", slug: "order", tenantId: "tenant", domainId: "domain", productId: "product", ownerId: "actor" } });
  const version = (sequence: number) => db.eventSpecVersion.create({ data: { eventSpecId: "event", major: 1, minor: sequence - 1, patch: 0, stage: sequence === 1 ? "RELEASED" : "SNAPSHOT", ...(sequence === 1 ? { releasedAt: new Date(), releasedById: "actor" } : {}), sequence, document: {}, sourceDocument: {}, frozenTraits: [], changeKind: "INITIAL", publishedById: "actor" } });
  versionId = (await version(1)).id;
  otherVersionId = (await version(2)).id;
  connectionId = (await db.deploymentConnection.create({ data: { tenantId: "tenant", name: "Registry", method: "registry", config: {}, credentials: "sealed", createdBy: "actor" } })).id;
});

const record = (data: Record<string, unknown>) => db.environmentDeployment.create({ data: { tenantId: "tenant", environment: "development", source: "RUN", recordedBy: "actor", ...data } as never });

describe("environment deployments", () => {
  it("keeps one row per subject, environment and version, refuses a row with both or neither subject", async () => {
    await record({ eventSpecId: "event", eventSpecVersionId: versionId });
    await record({ eventSpecId: "event", eventSpecVersionId: otherVersionId }); // same environment, other version: allowed
    await expect(record({ eventSpecId: "event", eventSpecVersionId: versionId })).rejects.toThrow(); // duplicate
    await record({ eventSpecId: "event", eventSpecVersionId: otherVersionId, environment: "staging" });
    await expect(record({})).rejects.toThrow();
    await expect(record({ eventSpecId: "event", eventSpecVersionId: versionId, entityId: "entity", environment: "qa" })).rejects.toThrow();
    // An event row must carry an event version, not an entity version.
    await expect(record({ eventSpecId: "event", environment: "qa" })).rejects.toThrow();
    expect(await db.environmentDeployment.count()).toBe(3);
  });

  it("recording a version again replaces only its own row", async () => {
    const again = (id: string) => recordEnvironmentDeployment(db, { tenantId: "tenant", subject: { eventSpecId: "event" }, environment: "development", versionId: id, source: "RUN", userId: "actor" });
    await again(versionId);
    await again(otherVersionId);
    await again(versionId);
    expect(await db.environmentDeployment.count({ where: { eventSpecId: "event", environment: "development" } })).toBe(2);
  });

  it("allows one tenant default workflow without product or entity, and refuses a second", async () => {
    const workflow = (name: string, isDefault: boolean) => db.deploymentWorkflow.create({ data: { tenantId: "tenant", connectionId, name, format: "avro", environment: "development", settings: {}, isDefault, createdBy: "actor" } });
    await workflow("Tenant dev", true);
    await workflow("Tenant other", false);
    await expect(workflow("Tenant second default", true)).rejects.toThrow();
    // A product default is unaffected by the tenant default.
    await db.deploymentWorkflow.create({ data: { tenantId: "tenant", productId: "product", connectionId, name: "Product dev", format: "avro", environment: "development", settings: {}, isDefault: true, createdBy: "actor" } });
    // Still never both a product and an entity.
    await expect(db.deploymentWorkflow.create({ data: { tenantId: "tenant", productId: "product", entityId: "entity", connectionId, name: "Both", format: "avro", environment: "development", settings: {}, createdBy: "actor" } })).rejects.toThrow();
  });

  it("deletes the rows with their event, and nulls runId when the run goes", async () => {
    const workflowId = (await db.deploymentWorkflow.create({ data: { tenantId: "tenant", productId: "product", connectionId, name: "W", format: "asyncapi", environment: "development", settings: {}, createdBy: "actor" } })).id;
    const run = await db.deploymentRun.create({ data: { tenantId: "tenant", eventSpecId: "event", eventSpecVersionId: versionId, workflowId, connectionId, connectionRevision: 1, method: "registry", format: "asyncapi", artifactVersion: 1, environment: "development", snapshot: {}, planHash: "h", idempotencyKey: crypto.randomUUID(), expiresAt: new Date(), createdBy: "actor" } });
    const row = await record({ eventSpecId: "event", eventSpecVersionId: versionId, runId: run.id });
    await db.deploymentRun.delete({ where: { id: run.id } });
    expect((await db.environmentDeployment.findUniqueOrThrow({ where: { id: row.id } })).runId).toBeNull();
    await db.eventSpec.delete({ where: { id: "event" } });
    expect(await db.environmentDeployment.count()).toBe(0);
  });
});
