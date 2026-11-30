import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPGlite } from "@/lib/pglite-adapter";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";
import type { ServiceContext } from "@/types/service-context";
import { DeliveryError, type PreparedPlan } from "@/lib/deployments/contracts";
import { parseTenantCodegen } from "@/lib/codegen/settings";
import { setGeneratorRunnerForTests } from "@/lib/codegen/runner";

const h = vi.hoisted(() => ({ db: null as unknown as PrismaClient, prepare: vi.fn(), deliver: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: new Proxy({}, { get(_target, property) { const value = Reflect.get(h.db, property); return typeof value === "function" ? value.bind(h.db) : value; } }) }));
vi.mock("@/lib/deployments/adapters", () => ({ prepareDelivery: h.prepare, deliverPrepared: h.deliver }));
import { getDeploymentWorkspace, previewDeployment, processDeploymentRun, processDueDeployments, queueDeployment, saveDeploymentConnection, saveDeploymentWorkflow, saveProductDeploymentWorkflow, getProductDeploymentConfiguration, saveDeploymentEnvironments, getTenantDeploymentConfiguration, saveDeploymentTargetMethods } from "@/services/deployment-workflow.service";
import { renderSchemaLayout } from "@/lib/repository-layout";
import { insertVersion, loadSchemaVersions } from "@/services/schema-versions.store";

let pg: PGlite;
const originalSecretKey = process.env.SECRETS_ENCRYPTION_KEY;
const ctx = (): ServiceContext => ({ userId: "actor", userRole: "VIEWER", assignments: [{ role: "ADMIN", scope: { kind: "TENANT", tenantId: "tenant" } }], tenantId: "tenant", prisma: h.db });
/** The entity's generated schema versions (the `schema_versions` rows), replaced with `map` (target -> versions). */
async function seedVersions(entityId: string, map: Record<string, Array<Record<string, unknown>>>): Promise<void> {
  await h.db.schemaVersionRecord.deleteMany({ where: { entityId } });
  for (const [target, list] of Object.entries(map)) for (const v of list) await insertVersion(h.db, entityId, target, v as never);
}
const artifact = (version = 1, status = "published", output = '{"type":"record","name":"Account","fields":[]}') => ({ version, status, output, generatedAt: "2026-11-07", entityVersion: 1 });
let connectionId: string, workflowId: string;

beforeAll(async () => {
  process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
  pg = new PGlite();
  expect(await applyPgliteMigrations(pg)).toContain("20261107000000_deployment_workflows");
  expect(await applyPgliteMigrations(pg)).toEqual([]);
  h.db = new PrismaClient({ adapter: new PrismaPGlite(pg) });
}, 120000);
afterAll(async () => { await h.db?.$disconnect(); await pg?.close(); if (originalSecretKey === undefined) delete process.env.SECRETS_ENCRYPTION_KEY; else process.env.SECRETS_ENCRYPTION_KEY = originalSecretKey; });
beforeEach(async () => {
  h.prepare.mockReset(); h.deliver.mockReset();
  const clear = [() => h.db.schemaReference.deleteMany(), () => h.db.deploymentRecord.deleteMany(), () => h.db.deploymentRun.deleteMany(), () => h.db.deploymentWorkflow.deleteMany(), () => h.db.deploymentConnection.deleteMany(), () => h.db.userRole.deleteMany(), () => h.db.entity.deleteMany(), () => h.db.product.deleteMany(), () => h.db.domain.deleteMany(), () => h.db.tenant.deleteMany()];
  for (const remove of clear) await remove();
  // Audit entries are immutable and retain their actor, so preserve the actor across cases.
  await h.db.user.upsert({ where: { id: "actor" }, update: { disabledAt: null }, create: { id: "actor", email: "actor@example.test" } });
  await h.db.tenant.create({ data: { id: "tenant", name: "Acme", slug: "acme", deploymentTargetMethods: { avro: ["git", "http", "registry"] } } });
  await h.db.domain.create({ data: { id: "domain", tenantId: "tenant", name: "Identity", slug: "identity" } });
  await h.db.product.create({ data: { id: "product", domainId: "domain", name: "Accounts", slug: "accounts" } });
  await h.db.entity.create({ data: { id: "root", name: "Account", slug: "account", tenantId: "tenant", domainId: "domain", productId: "product", ownerId: "actor" } });
  await seedVersions("root", { avro: [artifact()] });
  await h.db.userRole.create({ data: { userId: "actor", role: "ADMIN", scopeKey: "T:tenant", tenantId: "tenant" } });
  const connection = await saveDeploymentConnection("root", { name: "Staging API", method: "http", config: { url: "https://receiver.example/schema", supportsIdempotency: false }, credentials: { authType: "bearer", token: "very-secret-token" } }, ctx());
  connectionId = connection.id;
  workflowId = (await saveDeploymentWorkflow("root", { name: "Staging", connectionId, format: "avro", environment: "staging", settings: {} }, ctx())).id;
  h.prepare.mockImplementation(async (input) => ({ bundle: input.bundle, connectionConfig: input.config, settings: input.settings, environment: input.environment, workflowRevision: input.revision, validation: ["Test destination prepared"] } satisfies PreparedPlan));
  h.deliver.mockResolvedValue({ outcome: "accepted", httpStatus: 202 });
});

const preview = () => previewDeployment("root", { workflowId, version: 1, idempotencyKey: crypto.randomUUID() }, ctx());
const queue = (run: { id: string; planHash: string }) => queueDeployment("root", { runId: run.id, planHash: run.planHash }, ctx());

const AVRO_PAYLOAD = { type: "record", name: "AccountChanged", fields: [{ name: "id", type: "string" }] };
/** The published `resolvedSpec` of a one-message Avro event (event Git PRs build their input files from it). */
const avroResolvedSpec = (key: string) => ({ productSlug: "accounts", info: { title: key, version: "1.2.0" }, servers: [], operations: [], channels: [], traits: [], components: {}, messages: [{ id: key, name: key, productSlug: "accounts", traitRefs: [], payloads: [{ format: "avro", schema: AVRO_PAYLOAD }] }] });

describe("snapshots stay out of production", () => {
  const registryWorkflow = async (environment: string) => {
    const registry = await saveDeploymentConnection("root", { name: `Registry ${environment}`, method: "registry", config: { url: "https://registry.example" }, credentials: { authType: "none" } }, ctx());
    return (await saveDeploymentWorkflow("root", { name: `Register ${environment}`, connectionId: registry.id, format: "avro", environment, settings: { subject: "account-value" } }, ctx())).id;
  };
  const snapshotEntityVersion = async () => {
    await h.db.entityVersion.create({ data: { entityId: "root", major: 1, minor: 0, patch: 0, stage: "SNAPSHOT", sequence: 1, resolvedSource: "", fieldSnapshot: [], changeKind: "INITIAL", publishedById: "actor" } });
  };

  it("refuses a snapshot for a production environment, and accepts it for staging (a QA or staging registry takes any version)", async () => {
    await snapshotEntityVersion();
    const prod = await registryWorkflow("production");
    await expect(previewDeployment("root", { workflowId: prod, version: 1, idempotencyKey: crypto.randomUUID() }, ctx())).rejects.toThrow(/v1\.0\.0_snapshot is a snapshot, and production is a production environment/);
    const staging = await registryWorkflow("staging");
    expect((await previewDeployment("root", { workflowId: staging, version: 1, idempotencyKey: crypto.randomUUID() }, ctx())).plan).toBeDefined();
  });

  it("follows the tenant's production marks", async () => {
    await snapshotEntityVersion();
    await h.db.tenant.update({ where: { id: "tenant" }, data: { deploymentEnvironments: ["development", "staging", "live"], deploymentEnvironmentDetails: { live: { production: true } } } });
    const live = await registryWorkflow("live");
    await expect(previewDeployment("root", { workflowId: live, version: 1, idempotencyKey: crypto.randomUUID() }, ctx())).rejects.toThrow(/live is a production environment/);
  });

  it("deploys a released version to production", async () => {
    await h.db.entityVersion.create({ data: { entityId: "root", major: 1, minor: 0, patch: 0, stage: "RELEASED", sequence: 1, resolvedSource: "", fieldSnapshot: [], changeKind: "INITIAL", publishedById: "actor", releasedAt: new Date(), releasedById: "actor" } });
    const prod = await registryWorkflow("production");
    expect((await previewDeployment("root", { workflowId: prod, version: 1, idempotencyKey: crypto.randomUUID() }, ctx())).plan).toBeDefined();
  });
});

describe("registry subject compatibility mode", () => {
  const registryWorkflow = async (settings: Record<string, unknown>) => {
    const registry = await saveDeploymentConnection("root", { name: "Registry", method: "registry", config: { url: "https://registry.example" }, credentials: { authType: "none" } }, ctx());
    return (await saveDeploymentWorkflow("root", { name: "Register", connectionId: registry.id, format: "avro", environment: "staging", settings: { subject: "account-value", ...settings } }, ctx())).id;
  };
  const previewWith = async (id: string) => (await previewDeployment("root", { workflowId: id, version: 1, idempotencyKey: crypto.randomUUID() }, ctx())).plan;

  it("freezes the domain's compatibility policy into a registry plan", async () => {
    await h.db.domain.update({ where: { id: "domain" }, data: { policyTemplate: { compatibility: "FULL_TRANSITIVE" } } });
    expect((await previewWith(await registryWorkflow({}))).bundle.registryCompatibility).toBe("FULL_TRANSITIVE");
  });
  it("lets the workflow's mode win over the domain's", async () => {
    await h.db.domain.update({ where: { id: "domain" }, data: { policyTemplate: { compatibility: "FULL" } } });
    expect((await previewWith(await registryWorkflow({ registryCompatibility: "BACKWARD" }))).bundle.registryCompatibility).toBe("BACKWARD");
  });
  it("leaves the registry's own mode when neither sets one", async () => {
    expect((await previewWith(await registryWorkflow({}))).bundle.registryCompatibility).toBeUndefined();
  });
  it("never sets a mode on a non-registry plan", async () => {
    await h.db.domain.update({ where: { id: "domain" }, data: { policyTemplate: { compatibility: "FULL" } } });
    expect((await preview()).plan.bundle.registryCompatibility).toBeUndefined();
  });
});

describe("durable deployment workflow on migrated PostgreSQL/PGlite tables", () => {
  it("cascades entity-owned runs and attempts when the entity is deleted", async () => {
    const result = await preview(); await queue(result.run); await processDeploymentRun(result.run.id);
    await h.db.entity.delete({ where: { id: "root" } });
    expect(await h.db.deploymentRun.count()).toBe(0); expect(await h.db.deploymentAttempt.count()).toBe(0); expect(await h.db.deploymentWorkflow.count()).toBe(0);
    expect(await h.db.deploymentConnection.count()).toBe(1);
  });
  it("cascades deployment data when the tenant is deleted", async () => {
    await preview();
    await h.db.tenant.delete({ where: { id: "tenant" } });
    expect(await h.db.deploymentRun.count()).toBe(0); expect(await h.db.deploymentWorkflow.count()).toBe(0); expect(await h.db.deploymentConnection.count()).toBe(0);
  });
  it("seals credentials and returns only a public connection view", async () => {
    const row = await h.db.deploymentConnection.findUniqueOrThrow({ where: { id: connectionId } });
    expect(row.credentials).toMatch(/^enc:v1:/); expect(row.credentials).not.toContain("very-secret-token");
    const workspace = await getDeploymentWorkspace("root", ctx());
    expect(JSON.stringify(workspace)).not.toContain("very-secret-token");
    expect(JSON.stringify(await h.db.auditLog.findMany())).not.toContain("very-secret-token");
    expect(workspace).toMatchObject({ canConfigure: true, canRun: true, formats: [{ key: "avro", versions: [1] }] });
  });
  it("pins an older published version through generation of a newer draft and a JSONB round trip", async () => {
    const result = await preview();
    await seedVersions("root", { avro: [artifact(2, "draft", "NEW DRAFT"), artifact()] });
    expect((await queue(result.run)).status).toBe("QUEUED");
    await processDeploymentRun(result.run.id);
    const row = await h.db.deploymentRun.findUniqueOrThrow({ where: { id: result.run.id } });
    expect(row.status).toBe("SUCCEEDED");
    expect(h.deliver.mock.calls[0][2].bundle).toMatchObject({ version: 1, files: [{ content: artifact().output }] });
    expect(await h.db.deploymentRecord.count()).toBe(0);
    expect((await loadSchemaVersions(h.db, "root")).avro.map((v) => v.status)).toEqual(["draft", "published"]);
  });
  it("uses one durable intent and claims a concurrently executed job exactly once", async () => {
    const key = crypto.randomUUID();
    const first = await previewDeployment("root", { workflowId, version: 1, idempotencyKey: key }, ctx());
    expect((await previewDeployment("root", { workflowId, version: 1, idempotencyKey: key }, ctx())).run.id).toBe(first.run.id);
    await queue(first.run); await queue(first.run);
    await Promise.all([processDeploymentRun(first.run.id), processDeploymentRun(first.run.id)]);
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(await h.db.deploymentAttempt.count({ where: { runId: first.run.id } })).toBe(1);
    expect((await queue(first.run)).status).toBe("SUCCEEDED");
  });
  it("refuses a changed configuration, expired preview and tampered plan", async () => {
    const first = await preview();
    await h.db.deploymentConnection.update({ where: { id: connectionId }, data: { revision: { increment: 1 } } });
    await expect(queue(first.run)).rejects.toThrow(/changed/);
    const second = await preview();
    await h.db.deploymentRun.update({ where: { id: second.run.id }, data: { expiresAt: new Date(0) } });
    await expect(queue(second.run)).rejects.toThrow(/expired/);
    const third = await preview();
    await h.db.deploymentRun.update({ where: { id: third.run.id }, data: { snapshot: {} } });
    await expect(queue(third.run)).rejects.toThrow(/preview not found/);
    expect(h.deliver).not.toHaveBeenCalled();
  });
  it("does not automatically retry an uncertain non-idempotent API delivery", async () => {
    const result = await preview(); await queue(result.run);
    h.deliver.mockRejectedValue(new DeliveryError("Response lost", true, true));
    await processDeploymentRun(result.run.id); await processDueDeployments();
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: result.run.id } })).status).toBe("UNKNOWN");
    expect(h.deliver).toHaveBeenCalledTimes(1);
  });
  it("retries an idempotent delivery with the same frozen bytes and records both attempts", async () => {
    await h.db.deploymentConnection.update({ where: { id: connectionId }, data: { config: { url: "https://receiver.example/schema", supportsIdempotency: true } } });
    const result = await preview(); await queue(result.run);
    h.deliver.mockRejectedValueOnce(new DeliveryError("Response lost", true, true)).mockResolvedValue({ outcome: "accepted", httpStatus: 202 });
    await processDeploymentRun(result.run.id);
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: result.run.id } })).status).toBe("QUEUED");
    await h.db.deploymentRun.update({ where: { id: result.run.id }, data: { nextAttemptAt: new Date(0) } });
    await processDueDeployments();
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: result.run.id } })).status).toBe("SUCCEEDED");
    expect(h.deliver.mock.calls[0]).toEqual(h.deliver.mock.calls[1]);
    expect(await h.db.deploymentAttempt.count({ where: { runId: result.run.id } })).toBe(2);
  });
  it("marks abandoned non-idempotent work unknown and preserves its attempt", async () => {
    const result = await preview();
    await h.db.deploymentRun.update({ where: { id: result.run.id }, data: { status: "RUNNING", attemptCount: 1, leaseUntil: new Date(0), leaseToken: "dead-worker" } });
    await h.db.deploymentAttempt.create({ data: { runId: result.run.id, number: 1, status: "RUNNING" } });
    await processDueDeployments();
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: result.run.id } })).status).toBe("UNKNOWN");
    expect((await h.db.deploymentAttempt.findFirstOrThrow({ where: { runId: result.run.id } })).status).toBe("UNKNOWN");
    expect(h.deliver).not.toHaveBeenCalled();
  });
  it("checks the creator's current role before any external side effect", async () => {
    const result = await preview(); await queue(result.run);
    await h.db.userRole.deleteMany({ where: { userId: "actor" } });
    await processDeploymentRun(result.run.id);
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: result.run.id } })).error).toMatch(/permission was revoked/);
    expect(h.deliver).not.toHaveBeenCalled();
  });
  it("refuses foreign connections and artifact references outside the caller's scope", async () => {
    await h.db.tenant.create({ data: { id: "other", name: "Other", slug: "other" } });
    const foreign = await h.db.deploymentConnection.create({ data: { tenantId: "other", name: "Other API", method: "http", config: {}, credentials: "secret", createdBy: "actor" } });
    await expect(saveDeploymentWorkflow("root", { name: "Foreign", connectionId: foreign.id, format: "avro", environment: "staging", settings: {} }, ctx())).rejects.toThrow(/Connection not found/);
    await h.db.entity.create({ data: { id: "hidden", tenantId: "other", ownerId: "actor", name: "Hidden", slug: "hidden" } });
    await seedVersions("root", { avro: [{ ...artifact(), files: [{ path: "Account.avsc", content: "root", target: "avro", entityId: "root" }, { path: "Hidden.avsc", content: "private", target: "avro", entityId: "hidden" }] }] });
    await expect(preview()).rejects.toThrow(/every referenced artifact/);
    expect(h.prepare).not.toHaveBeenCalled();
  });
  it("blocks drafts server-side even when the UI request is forged", async () => {
    await seedVersions("root", { avro: [artifact(1, "draft")] });
    await expect(preview()).rejects.toThrow(/Publish this schema/);
    expect(h.prepare).not.toHaveBeenCalled();
  });
});


describe("shared deployment configuration", () => {
  const define = async () => (await saveProductDeploymentWorkflow("product", { name: "Reusable API", connectionId, format: "avro", environment: "staging", settings: {} }, ctx())).id;
  it("reuses one product workflow for multiple schemas and freezes variables without changing its definition", async () => {
    const shared = await define();
    await h.db.entity.create({ data: { id: "second", name: "Second", slug: "second", tenantId: "tenant", domainId: "domain", productId: "product", ownerId: "actor" } });
    await seedVersions("second", { avro: [artifact()] });
    expect((await getDeploymentWorkspace("second", ctx())).workflows.map((w) => w.id)).toEqual([shared]);
    const result = await previewDeployment("second", { workflowId: shared, version: 1, environment: "production", variables: { title: "Second schema" }, idempotencyKey: crypto.randomUUID() }, ctx());
    expect(result.plan).toMatchObject({ environment: "production", settings: { title: "Second schema" } });
    const definition = await h.db.deploymentWorkflow.findUniqueOrThrow({ where: { id: shared } });
    expect(definition).toMatchObject({ entityId: null, productId: "product", environment: "staging", revision: 1, settings: { title: "" } });
    await queueDeployment("second", { runId: result.run.id, planHash: result.run.planHash }, ctx());
    await processDeploymentRun(result.run.id);
    expect(h.deliver).toHaveBeenCalledOnce();
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: result.run.id } })).status).toBe("SUCCEEDED");
  });
  it("blocks workflows from another product and invalidates a queued delivery if a schema moves", async () => {
    const shared = await define();
    const result = await previewDeployment("root", { workflowId: shared, version: 1, idempotencyKey: crypto.randomUUID() }, ctx());
    await queue(result.run);
    await h.db.product.create({ data: { id: "elsewhere", domainId: "domain", name: "Elsewhere", slug: "elsewhere" } });
    await h.db.entity.update({ where: { id: "root" }, data: { productId: "elsewhere" } });
    await expect(previewDeployment("root", { workflowId: shared, version: 1, idempotencyKey: crypto.randomUUID() }, ctx())).rejects.toThrow(/not found/);
    await processDeploymentRun(result.run.id);
    expect(h.deliver).not.toHaveBeenCalled();
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: result.run.id } })).status).toBe("FAILED");
  });
  it("validates the tenant environment enum and protects names in active workflows", async () => {
    await saveDeploymentEnvironments("tenant", ["staging", "qa"], ctx());
    expect((await getTenantDeploymentConfiguration("tenant", ctx())).environments).toEqual(["staging", "qa"]);
    await expect(previewDeployment("root", { workflowId, version: 1, environment: "invented", idempotencyKey: crypto.randomUUID() }, ctx())).rejects.toThrow(/configured in tenant settings/);
    await expect(saveDeploymentEnvironments("tenant", ["qa", "qa"], ctx())).rejects.toThrow(/unique/);
    const scoped = { ...ctx(), assignments: [{ role: "STEWARD" as const, scope: { kind: "PRODUCT" as const, tenantId: "tenant", domainId: "domain", productId: "product" } }] };
    await expect(saveDeploymentEnvironments("tenant", ["staging"], scoped)).rejects.toThrow(/access denied/);
    expect((await getProductDeploymentConfiguration("product", scoped)).canManage).toBe(true);
  });
  it("carries workflows through a rename, moves or disables those of a removed environment, and lists usage", async () => {
    const shared = await define();
    await saveDeploymentEnvironments("tenant", ["staging", "qa", "production"], ctx());
    const usage = (await getTenantDeploymentConfiguration("tenant", ctx())).environmentUsage!;
    expect(usage.staging.map((w) => w.name).sort()).toEqual(["Reusable API", "Staging"]);
    expect(usage.staging.find((w) => w.id === shared)).toMatchObject({ scope: expect.stringMatching(/^Product /), href: expect.stringContaining("tab=workflows") });
    await saveDeploymentEnvironments("tenant", { environments: [{ name: "pre-release" }, { name: "qa" }, { name: "production" }], renames: { staging: "pre-release" } }, ctx());
    expect(await h.db.deploymentWorkflow.findUniqueOrThrow({ where: { id: shared } })).toMatchObject({ environment: "pre-release", active: true, revision: 2 });
    await saveDeploymentEnvironments("tenant", { environments: [{ name: "qa" }, { name: "production" }], reassign: { "pre-release": "qa" } }, ctx());
    expect(await h.db.deploymentWorkflow.findUniqueOrThrow({ where: { id: shared } })).toMatchObject({ environment: "qa", active: true });
    await saveDeploymentEnvironments("tenant", ["production"], ctx());
    expect(await h.db.deploymentWorkflow.findUniqueOrThrow({ where: { id: shared } })).toMatchObject({ environment: "qa", active: false });
    await expect(saveDeploymentEnvironments("tenant", { environments: [{ name: "production" }], reassign: { production: "nowhere" } }, ctx())).rejects.toThrow(/new list/);
  });
  it("stores ordered environments with descriptions and branch overrides, and keeps details when only names are saved", async () => {
    await saveDeploymentEnvironments("tenant", [{ name: "staging", description: "Pre-release checks", branch: "release/staging" }, { name: "qa", description: "" }], ctx());
    let config = await getTenantDeploymentConfiguration("tenant", ctx());
    expect(config.environments).toEqual(["staging", "qa"]);
    expect(config.environmentDetails).toEqual({ staging: { description: "Pre-release checks", branch: "release/staging" }, qa: {} });
    await saveDeploymentEnvironments("tenant", ["qa", "staging"], ctx());
    config = await getTenantDeploymentConfiguration("tenant", ctx());
    expect(config.environments).toEqual(["qa", "staging"]);
    expect(config.environmentDetails?.staging).toEqual({ description: "Pre-release checks", branch: "release/staging" });
    await expect(saveDeploymentEnvironments("tenant", [{ name: "qa", branch: "bad..branch" }, { name: "staging" }], ctx())).rejects.toThrow();
    await saveDeploymentEnvironments("tenant", ["staging", "qa"], ctx());
  });
  it("pins a selected tenant connection and rejects a changed idempotent intent or structural override", async () => {
    const other = await saveDeploymentConnection("root", { name: "Production API", method: "http", config: { url: "https://production.example/schema" }, credentials: { authType: "none" } }, ctx());
    const key = crypto.randomUUID();
    const input = { workflowId, version: 1, environment: "production", connectionId: other.id, idempotencyKey: key };
    const result = await previewDeployment("root", input, ctx());
    expect(result.plan.connectionConfig.url).toBe("https://production.example/schema");
    expect((await previewDeployment("root", input, ctx())).run.id).toBe(result.run.id);
    await expect(previewDeployment("root", { ...input, connectionId }, ctx())).rejects.toThrow(/another request/);
    await expect(previewDeployment("root", { ...input, idempotencyKey: crypto.randomUUID(), variables: { eventContract: true } }, ctx())).rejects.toThrow();
    await h.db.deploymentConnection.update({ where: { id: other.id }, data: { revision: { increment: 1 } } });
    await expect(queue(result.run)).rejects.toThrow(/changed/);
  });
  it("reads target-local artifact versions and shared source versions in recorded state", async () => {
    await h.db.deploymentRecord.create({ data: { entityId: "root:avro", target: "root:avro", environment: "staging", version: 1 } });
    expect((await getDeploymentWorkspace("root", ctx())).recorded).toEqual([{ target: "avro", environment: "staging", version: 1, sourceVersion: 1 }]);
  });
});

it("enforces configured target methods at preview and execution, including settings changes after queueing", async () => {
  await expect(saveDeploymentTargetMethods("tenant", { avro: ["git", "registry"] }, ctx())).rejects.toThrow(/Update or disable/);
  await expect(saveDeploymentTargetMethods("tenant", { bigquery: ["registry"] }, ctx())).rejects.toThrow(/Avro, JSON Schema, Protobuf or AsyncAPI/);
  const result = await preview(); await queue(result.run);
  await h.db.tenant.update({ where: { id: "tenant" }, data: { deploymentTargetMethods: {} } });
  await expect(preview()).rejects.toThrow(/not enabled for the selected target/);
  await processDeploymentRun(result.run.id);
  expect(h.deliver).not.toHaveBeenCalled();
  expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: result.run.id } })).status).toBe("FAILED");
});

it("manages a legacy schema workflow from its product without broadening its ownership", async () => {
  const configuration = await getProductDeploymentConfiguration("product", ctx());
  expect(configuration.workflows.find((w) => w.id === workflowId)?.scope).toBe("schema");
  await saveProductDeploymentWorkflow("product", { id: workflowId, name: "Legacy disabled", connectionId, format: "avro", environment: "staging", settings: {}, active: false }, ctx());
  expect(await h.db.deploymentWorkflow.findUniqueOrThrow({ where: { id: workflowId } })).toMatchObject({ entityId: "root", productId: null, active: false });
  await saveDeploymentTargetMethods("tenant", { avro: ["git", "registry"] }, ctx());
});


describe("multi-target workflows and inherited Git destinations", () => {
  async function gitConnection(name = "Contracts") { return saveDeploymentConnection("root", { name, method: "git", config: { url: `https://github.com/acme/${name.toLowerCase()}` }, credentials: { authType: "bearer", token: "test-token" } }, ctx()); }
  it("uses one workflow for Avro and JSON Schema while each run pins its exact target and version", async () => {
    const connection = await gitConnection();
    const shared = await saveProductDeploymentWorkflow("product", { name: "Multi target", connectionId: connection.id, supportedTargets: ["avro", "json-schema"], environment: "staging", settings: {} }, ctx());
    await seedVersions("root", { avro: [artifact()], "json-schema": [artifact(2, "published", '{"type":"object","properties":{}}')] });
    const workspace = await getDeploymentWorkspace("root", ctx());
    expect(workspace.workflows.find((w) => w.id === shared.id)?.supportedTargets).toEqual(["avro", "json-schema"]);
    const first = await previewDeployment("root", { workflowId: shared.id, format: "avro", version: 1, idempotencyKey: crypto.randomUUID() }, ctx());
    const second = await previewDeployment("root", { workflowId: shared.id, format: "json-schema", version: 2, idempotencyKey: crypto.randomUUID() }, ctx());
    expect(first.run).toMatchObject({ format: "avro", artifactVersion: 1 });
    expect(second.run).toMatchObject({ format: "json-schema", artifactVersion: 2 });
    await expect(previewDeployment("root", { workflowId: shared.id, version: 1, idempotencyKey: crypto.randomUUID() }, ctx())).rejects.toThrow(/exact target/);
    await expect(previewDeployment("root", { workflowId: shared.id, format: "bigquery", version: 1, idempotencyKey: crypto.randomUUID() }, ctx())).rejects.toThrow(/does not support/);
    await expect(saveDeploymentTargetMethods("tenant", { avro: ["git", "http", "registry"], "json-schema": ["registry"] }, ctx())).rejects.toThrow(/Update or disable/);
  });
  it("refuses a client-selected alternate Git repository", async () => {
    const first = await gitConnection("First"), alternate = await gitConnection("Other");
    const saved = await saveProductDeploymentWorkflow("product", { name: "Pinned Git", connectionId: first.id, supportedTargets: ["avro"], environment: "staging", settings: {} }, ctx());
    await expect(previewDeployment("root", { workflowId: saved.id, format: "avro", version: 1, connectionId: alternate.id, idempotencyKey: crypto.randomUUID() }, ctx())).rejects.toThrow(/defined by the saved workflow/);
    expect(h.prepare).not.toHaveBeenCalled();
    const result = await previewDeployment("root", { workflowId: saved.id, format: "avro", version: 1, idempotencyKey: crypto.randomUUID() }, ctx());
    expect(result.plan.connectionConfig.url).toBe(first.config.url);
  });
  it("rejects a queued target removed from a workflow", async () => {
    const saved = await saveProductDeploymentWorkflow("product", { name: "Target guard", connectionId, supportedTargets: ["avro"], environment: "staging", settings: {} }, ctx());
    const result = await previewDeployment("root", { workflowId: saved.id, format: "avro", version: 1, idempotencyKey: crypto.randomUUID() }, ctx());
    await queue(result.run);
    await h.db.deploymentWorkflow.update({ where: { id: saved.id }, data: { supportedTargets: ["json-schema"] } });
    await processDeploymentRun(result.run.id);
    expect(h.deliver).not.toHaveBeenCalled();
  });
});

describe("event deployments share the durable delivery pipeline", () => {
  const subject = { kind: "event" as const, id: "event", productId: "product" };
  async function setup() {
    await h.db.eventSpec.create({ data: { id: "event", name: "AccountChanged", document: {}, tenantId: "tenant", domainId: "domain", productId: "product" } });
    await h.db.eventSpecVersion.create({ data: { id: "event-release", eventSpecId: "event", major: 1, minor: 2, patch: 0, sequence: 1, stage: "RELEASED", document: { asyncapi: "3.0.0", info: { title: "AccountChanged", version: "1.2.0" }, channels: {}, components: { messages: { AccountChanged: { name: "AccountChanged", payload: { schemaFormat: "application/vnd.apache.avro+json;version=1.9.0", schema: AVRO_PAYLOAD } } } } }, sourceDocument: {}, resolvedSpec: avroResolvedSpec("AccountChanged"), frozenTraits: [], changeKind: "INITIAL", publishedById: "actor", releasedById: "actor", releasedAt: new Date() } });
    await h.db.eventSpecVersion.create({ data: { id: "event-snapshot", eventSpecId: "event", major: 1, minor: 2, patch: 1, sequence: 2, stage: "SNAPSHOT", document: { unsaved: true }, sourceDocument: {}, frozenTraits: [], changeKind: "PATCH", publishedById: "actor" } });
    return (await saveProductDeploymentWorkflow("product", { name: "Event delivery", connectionId, supportedTargets: ["asyncapi"], environment: "staging", settings: {} }, ctx())).id;
  }
  const input = (id: string, version = 1) => ({ workflowId: id, format: "asyncapi", version, idempotencyKey: crypto.randomUUID() });
  it("offers releases and the snapshot candidate with product workflows, with semantic labels", async () => {
    const id = await setup();
    const data = await getDeploymentWorkspace(subject, ctx());
    expect(data).toMatchObject({ subjectKind: "event", formats: [{ key: "asyncapi", versions: [2, 1], versionLabels: { "2": "1.2.1_snapshot", "1": "1.2.0" } }] });
    expect(data.workflows.map((w) => w.id)).toEqual([id]);
    expect(data.runs).toEqual([]);
  });
  it("pins the released JSON/YAML through later draft edits and executes one durable intent", async () => {
    const id = await setup(), request = input(id);
    const result = await previewDeployment(subject, request, ctx());
    expect(result.run).toMatchObject({ artifactVersion: 1, artifactVersionLabel: "1.2.0" });
    expect(result.plan.bundle).toMatchObject({ subjectKind: "event", versionLabel: "1.2.0", primaryFile: "asyncapi.yaml" });
    expect(result.plan.bundle.files.map((f) => f.path)).toEqual(["asyncapi.json", "asyncapi.yaml"]);
    expect(JSON.parse(result.plan.bundle.files[0].content).info.version).toBe("1.2.0");
    await h.db.eventSpec.update({ where: { id: "event" }, data: { document: { changed: true } } });
    expect((await previewDeployment(subject, request, ctx())).run.id).toBe(result.run.id);
    await queueDeployment(subject, { runId: result.run.id, planHash: result.run.planHash }, ctx());
    await Promise.all([processDeploymentRun(result.run.id), processDeploymentRun(result.run.id)]);
    expect(h.deliver).toHaveBeenCalledOnce();
    expect(h.deliver.mock.calls[0][2].bundle).toEqual(result.plan.bundle);
    expect(await h.db.deploymentRun.findUniqueOrThrow({ where: { id: result.run.id } })).toMatchObject({ entityId: null, eventSpecId: "event", status: "SUCCEEDED" });
    // A delivery that is not a Git PR counts at once: the event's version is now recorded on the workflow's environment.
    expect(await h.db.environmentDeployment.findMany({ select: { eventSpecId: true, source: true, runId: true } })).toEqual([{ eventSpecId: "event", source: "RUN", runId: result.run.id }]);
    await expect(queueDeployment("root", { runId: result.run.id, planHash: result.run.planHash }, ctx())).rejects.toThrow(/not found/);
  });
  it("previews the snapshot candidate under its _snapshot label", async () => {
    const id = await setup();
    const result = await previewDeployment(subject, input(id, 2), ctx());
    expect(result.run).toMatchObject({ artifactVersion: 2, artifactVersionLabel: "1.2.1_snapshot" });
    expect(result.plan.bundle).toMatchObject({ subjectKind: "event", versionLabel: "1.2.1_snapshot" });
  });
  it("rejects unknown versions, wrong targets, products and revoked roles", async () => {
    const id = await setup();
    // Event Schema Central validation now applies to events too: the workflow saves.
    await expect(saveProductDeploymentWorkflow("product", { name: "ESC validated", connectionId, supportedTargets: ["asyncapi"], environment: "staging", settings: { eventContract: true } }, ctx())).resolves.toBeTruthy();
    await expect(previewDeployment(subject, input(id, 99), ctx())).rejects.toThrow(/released or snapshot/);
    await expect(previewDeployment(subject, { ...input(id), format: "avro" }, ctx())).rejects.toThrow(/does not support/);
    await expect(getDeploymentWorkspace({ ...subject, productId: "foreign" }, ctx())).rejects.toThrow(/not found/);
    await expect(getDeploymentWorkspace(subject, { ...ctx(), assignments: [] })).rejects.toThrow(/access denied/);
    const result = await previewDeployment(subject, input(id), ctx());
    await queueDeployment(subject, { runId: result.run.id, planHash: result.run.planHash }, ctx());
    await h.db.userRole.deleteMany();
    await processDeploymentRun(result.run.id);
    expect(h.deliver).not.toHaveBeenCalled();
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: result.run.id } })).status).toBe("FAILED");
  });
  it("refuses queued delivery after an event changes products", async () => {
    const id = await setup(), result = await previewDeployment(subject, input(id), ctx());
    await queueDeployment(subject, { runId: result.run.id, planHash: result.run.planHash }, ctx());
    await h.db.product.create({ data: { id: "other-product", domainId: "domain", name: "Other", slug: "other" } });
    await h.db.eventSpec.update({ where: { id: "event" }, data: { productId: "other-product" } });
    await processDeploymentRun(result.run.id);
    expect(h.deliver).not.toHaveBeenCalled();
  });
  describe("the workflow's environment path (environment lifecycle)", () => {
    const pathTenant = () => h.db.tenant.update({ where: { id: "tenant" }, data: { deploymentEnvironments: ["development", "staging", "integration", "production"] } });
    const onEnvironment = (environment: string, eventSpecVersionId = "event-release") =>
      h.db.environmentDeployment.create({ data: { tenantId: "tenant", eventSpecId: "event", eventSpecVersionId, environment, source: "RUN", recordedBy: "actor" } });

    it("starts at the workflow's environment, refusing earlier ones, and keeps snapshots on it", async () => {
      await pathTenant();
      const id = await setup();
      expect((await getDeploymentWorkspace(subject, ctx())).pipelines?.[id]).toEqual(["staging", "integration", "production"]);
      await expect(previewDeployment(subject, { ...input(id), environment: "development" }, ctx())).rejects.toThrow(/development comes before staging, where this workflow starts/);
      await expect(previewDeployment(subject, { ...input(id, 2), environment: "integration" }, ctx())).rejects.toThrow(/v1\.2\.1_snapshot is a snapshot: only staging takes snapshots/);
      expect((await previewDeployment(subject, input(id, 2), ctx())).plan).toBeDefined();
    });

    it("promotes a released version only from the environment before, and shows what each environment has", async () => {
      await pathTenant();
      const id = await setup();
      await expect(previewDeployment(subject, { ...input(id), environment: "integration" }, ctx())).rejects.toThrow(/v1\.2\.0 is not on staging yet: promote it to staging before integration/);
      await onEnvironment("staging");
      expect((await previewDeployment(subject, { ...input(id), environment: "integration" }, ctx())).plan.environment).toBe("integration");
      await expect(previewDeployment(subject, { ...input(id), environment: "production" }, ctx())).rejects.toThrow(/not on integration yet/);
      expect((await getDeploymentWorkspace(subject, ctx())).recorded).toEqual([expect.objectContaining({ target: "asyncapi", environment: "staging", version: 1, label: "1.2.0", current: true, prNumber: null })]);
    });
  });
  it("cascades event delivery runs and environment records when the event is deleted", async () => {
    const id = await setup();
    const result = await previewDeployment(subject, input(id), ctx());
    await expect(h.db.deploymentRun.update({ where: { id: result.run.id }, data: { entityId: "root" } })).rejects.toThrow();
    await h.db.environmentDeployment.create({ data: { tenantId: "tenant", eventSpecId: "event", eventSpecVersionId: "event-release", environment: "staging", source: "RUN", recordedBy: "actor" } });
    await h.db.eventSpec.delete({ where: { id: "event" } });
    expect(await h.db.deploymentRun.count()).toBe(0);
    expect(await h.db.environmentDeployment.count()).toBe(0);
  });
});

describe("tenant code generator settings", () => {
  it("saves enabled generators and reports them with availability", async () => {
    const { saveCodeGeneratorSettings, getCodeGeneratorSettings } = await import("@/services/deployment-workflow.service");
    expect((await saveCodeGeneratorSettings("tenant", { enabled: { "code": true } }, ctx())).settings.enabled).toEqual({ "code": true });
    expect((await h.db.tenant.findUniqueOrThrow({ where: { id: "tenant" } })).deploymentCodeGenerators).toEqual({ enabled: { "code": true }, defaults: {}, locked: {} });
    const view = await getCodeGeneratorSettings("tenant", ctx());
    expect(view.generators.find((g) => g.id === "code")).toMatchObject({ enabled: true, label: "Code generator", category: "code" });
    // Generators that have not passed the smoke test are not offered at all.
    expect(view.generators.find((g) => g.id === "asyncapi-nodejs")).toBeUndefined();
    expect(view.generators.every((g) => typeof g.available === "boolean")).toBe(true);
  });
  it("saves tenant defaults, enforced options and package patterns, and refuses invalid ones", async () => {
    const { saveCodeGeneratorSettings, getCodeGeneratorSettings } = await import("@/services/deployment-workflow.service");
    const pojo = "code";
    const saved = await saveCodeGeneratorSettings("tenant", { enabled: { [pojo]: true }, defaults: { [pojo]: { "jsonschema2pojo.includeToString": false } }, locked: { [pojo]: ["jsonschema2pojo.includeToString"] }, packagePattern: "com.{tenant}.{product}.{schema}" }, ctx());
    expect(saved.settings).toEqual({ enabled: { [pojo]: true }, defaults: { [pojo]: { "jsonschema2pojo.includeToString": false } }, locked: { [pojo]: ["jsonschema2pojo.includeToString"] }, packagePattern: "com.{tenant}.{product}.{schema}" });
    const view = await getCodeGeneratorSettings("tenant", ctx());
    expect(view.generators.find((g) => g.id === pojo)).toMatchObject({ defaults: expect.objectContaining({ "jsonschema2pojo.includeToString": false, "jsonschema2pojo.useLongIntegers": false }), locked: ["jsonschema2pojo.includeToString"] });
    await expect(saveCodeGeneratorSettings("tenant", { enabled: {}, defaults: { [pojo]: { "jsonschema2pojo.dateTimeType": "java.util.Date" } } }, ctx())).rejects.toThrow(/Code generator/);
    await expect(saveCodeGeneratorSettings("tenant", { enabled: {}, locked: { [pojo]: ["nope"] } }, ctx())).rejects.toThrow("Code generator has no option nope");
    await expect(saveCodeGeneratorSettings("tenant", { enabled: {}, packagePattern: "com.{team}" }, ctx())).rejects.toThrow("Package pattern: Unknown placeholder {team}; use {tenant}, {domain}, {product} or {schema}");
  });
  it("stays writable when the tenant stores content in Git (operational setting)", async () => {
    const { saveCodeGeneratorSettings } = await import("@/services/deployment-workflow.service");
    await h.db.tenant.update({ where: { id: "tenant" }, data: { contentStorage: "git" } });
    try {
      await expect(saveCodeGeneratorSettings("tenant", { enabled: { "code": true } }, ctx())).resolves.toMatchObject({ settings: { enabled: { "code": true } } });
    } finally {
      // Content cleanup in beforeEach is itself refused while the tenant stores contracts in Git.
      await h.db.tenant.update({ where: { id: "tenant" }, data: { contentStorage: "database" } });
    }
  });
  it("requires deploy.configure and refuses unknown generators", async () => {
    const { saveCodeGeneratorSettings } = await import("@/services/deployment-workflow.service");
    await expect(saveCodeGeneratorSettings("tenant", { enabled: {} }, { ...ctx(), assignments: [] })).rejects.toThrow(/access denied/);
    await expect(saveCodeGeneratorSettings("tenant", { enabled: { gone: true } }, ctx())).rejects.toThrow(/Unknown code generator gone/);
    await expect(saveCodeGeneratorSettings("tenant", { enabled: { "asyncapi-nodejs": true } }, ctx())).rejects.toThrow("Node.js is not available: it has not passed the AsyncAPI 3 smoke test on this server");
  });
});

describe("default product workflow", () => {
  it("keeps at most one enabled default per product and never makes a disabled workflow the default", async () => {
    const git = await saveDeploymentConnection("root", { name: "Contracts", method: "git", config: { url: "https://github.com/acme/contracts" }, credentials: { authType: "bearer", token: "test-token" } }, ctx());
    const save = (name: string, extra: object) => saveProductDeploymentWorkflow("product", { name, connectionId: git.id, supportedTargets: ["asyncapi"], environment: "staging", settings: {}, ...extra }, ctx());
    const first = await save("First", { isDefault: true });
    const second = await save("Second", { isDefault: true });
    const defaults = async () => (await h.db.deploymentWorkflow.findMany({ where: { productId: "product", isDefault: true }, select: { id: true } })).map((w) => w.id);
    expect(await defaults()).toEqual([second.id]);
    await save("Third", { isDefault: true, active: false });
    expect(await defaults()).toEqual([second.id]);
    await saveProductDeploymentWorkflow("product", { id: first.id, name: "First", connectionId: git.id, supportedTargets: ["asyncapi"], environment: "staging", settings: {}, isDefault: true }, ctx());
    expect(await defaults()).toEqual([first.id]);
  });
  it("lets the database refuse a second default that bypasses the service", async () => {
    const git = await saveDeploymentConnection("root", { name: "Contracts", method: "git", config: { url: "https://github.com/acme/contracts" }, credentials: { authType: "bearer", token: "test-token" } }, ctx());
    const save = (name: string, extra: object) => saveProductDeploymentWorkflow("product", { name, connectionId: git.id, supportedTargets: ["asyncapi"], environment: "staging", settings: {}, ...extra }, ctx());
    await save("First", { isDefault: true });
    const second = await save("Second", {});
    await expect(h.db.deploymentWorkflow.update({ where: { id: second.id }, data: { isDefault: true } })).rejects.toThrow(/Unique constraint/);
    await expect(save("First", {})).rejects.toThrow("A workflow with this name already exists for this product");
  });
});

describe("event previews resolve code generators for Git workflows", () => {
  const subject = { kind: "event" as const, id: "event", productId: "product" };
  const zen = { generatorId: "code", options: { role: "client" } };
  async function setup(enabled: Record<string, boolean>, codegen: { generatorId: string; options: Record<string, string | boolean> }[] = [zen]) {
    await h.db.tenant.update({ where: { id: "tenant" }, data: { deploymentCodeGenerators: { enabled } } });
    await h.db.eventSpec.create({ data: { id: "event", name: "AccountChanged", document: {}, tenantId: "tenant", domainId: "domain", productId: "product" } });
    await h.db.eventSpecVersion.create({ data: { id: "event-release", eventSpecId: "event", major: 1, minor: 2, patch: 0, sequence: 1, stage: "RELEASED", document: { asyncapi: "3.0.0", info: { title: "AccountChanged", version: "1.2.0" }, channels: {}, components: { messages: { AccountChanged: { name: "AccountChanged", payload: { schemaFormat: "application/vnd.apache.avro+json;version=1.9.0", schema: AVRO_PAYLOAD } } } } }, sourceDocument: {}, resolvedSpec: avroResolvedSpec("AccountChanged"), frozenTraits: [], changeKind: "INITIAL", publishedById: "actor", releasedById: "actor", releasedAt: new Date("2026-11-10T00:00:00Z") } });
    const git = await saveDeploymentConnection("root", { name: "Contracts", method: "git", config: { url: "https://github.com/acme/contracts" }, credentials: { authType: "bearer", token: "test-token" } }, ctx());
    return (await saveProductDeploymentWorkflow("product", { name: "Event PR", connectionId: git.id, supportedTargets: ["asyncapi"], environment: "staging", settings: { codegen } }, ctx())).id;
  }
  const input = (workflowId: string, variables?: object) => ({ workflowId, format: "asyncapi", version: 1, idempotencyKey: crypto.randomUUID(), ...(variables ? { variables } : {}) });

  it("passes the workflow's enabled generators, resolved with defaults, to the Git plan", async () => {
    const id = await setup({ "code": true });
    await previewDeployment(subject, input(id), ctx());
    const codegen = h.prepare.mock.calls[0][0].codegen;
    expect(codegen.selection.map((s: { entry: { id: string } }) => s.entry.id)).toEqual(["code"]);
    expect(codegen.selection[0].options).toMatchObject({ role: "client", style: "imperative" });
    expect(codegen.sourceDateEpoch).toBeGreaterThan(0);
    expect(typeof codegen.runner.run).toBe("function");
  });

  it("fills derived packages and gives ZenWave a prepared document", async () => {
    const id = await setup({ "code": true });
    await h.db.tenant.update({ where: { id: "tenant" }, data: { deploymentCodeGenerators: { enabled: { "code": true }, packagePattern: "org.{product}.{schema}" } } });
    await previewDeployment(subject, input(id), ctx());
    const [selected] = h.prepare.mock.calls[0][0].codegen.selection;
    expect(selected.options).toMatchObject({ apiPackage: "org.accounts.accountchanged", modelPackage: "org.accounts.accountchanged" });
    expect(selected.asyncapiYaml).toContain("asyncapi: 3.0.0");
  });

  it("uses the per-delivery selection over the workflow default", async () => {
    const id = await setup({ code: true });
    await previewDeployment(subject, input(id, { codegen: [{ generatorId: "code", options: { role: "provider" } }] }), ctx());
    const [selected] = h.prepare.mock.calls[0][0].codegen.selection;
    expect(selected.entry.id).toBe("code");
    expect(selected.options.role).toBe("provider");
  });

  it("previews without generated code when the delivery selects none", async () => {
    const id = await setup({ code: true });
    await previewDeployment(subject, input(id, { codegen: [] }), ctx());
    expect(h.prepare.mock.calls[0][0].codegen).toBeUndefined();
  });

  it("reads tenants and workflows saved with the two former ZenWave generators as the one code generator", async () => {
    const id = await setup({ "zenwave-spring-cloud-streams": true, "zenwave-jsonschema-pojo": true }, [{ generatorId: "zenwave-spring-cloud-streams", options: { role: "client" } }, { generatorId: "zenwave-jsonschema-pojo", options: {} }]);
    await previewDeployment(subject, input(id), ctx());
    const [selected, ...rest] = h.prepare.mock.calls[0][0].codegen.selection;
    expect(rest).toEqual([]);
    expect(selected.entry.id).toBe("code");
    expect(selected.options.role).toBe("client");
  });

  it("generates with every tenant-enabled, installed generator when the delivery does not choose (Publish)", async () => {
    setGeneratorRunnerForTests({ availability: async (ids) => Object.fromEntries(ids.map((id) => [id, { available: true }])), run: vi.fn() });
    try {
      const id = await setup({ code: true }, []);
      await previewDeployment(subject, input(id), ctx());
      expect(h.prepare.mock.calls[0][0].codegen.selection.map((s: { entry: { id: string } }) => s.entry.id)).toEqual(["code"]);
      expect(h.prepare.mock.calls[0][0].settings.codegen).toEqual([{ generatorId: "code", options: {} }]);
    } finally { setGeneratorRunnerForTests(null); }
  });

  it("says why a delivery that does not choose carries no generated code", async () => {
    const id = await setup({}, []);
    const { plan } = await previewDeployment(subject, input(id), ctx());
    expect(h.prepare.mock.calls[0][0].codegen).toBeUndefined();
    expect(plan.validation).toContain("No code generator is enabled for this tenant; this PR carries no generated code (Admin › Code generators)");
  });

  it("refuses a generator the tenant has not enabled", async () => {
    const id = await setup({});
    await expect(previewDeployment(subject, input(id), ctx())).rejects.toThrow(/not enabled in tenant settings/);
    expect(h.prepare).not.toHaveBeenCalled();
  });

  it("queue refuses after the generator is disabled", async () => {
    const id = await setup({ "code": true });
    const result = await previewDeployment(subject, input(id), ctx());
    await h.db.tenant.update({ where: { id: "tenant" }, data: { deploymentCodeGenerators: {} } });
    await expect(queueDeployment(subject, { runId: result.run.id, planHash: result.run.planHash }, ctx())).rejects.toThrow("Code generator was disabled in tenant settings; create a new preview");
  });

  it("execute refuses after queue if disabled", async () => {
    const id = await setup({ "code": true });
    const result = await previewDeployment(subject, input(id), ctx());
    await queueDeployment(subject, { runId: result.run.id, planHash: result.run.planHash }, ctx());
    await h.db.tenant.update({ where: { id: "tenant" }, data: { deploymentCodeGenerators: {} } });
    await processDeploymentRun(result.run.id);
    expect(h.deliver).not.toHaveBeenCalled();
    const run = await h.db.deploymentRun.findUniqueOrThrow({ where: { id: result.run.id } });
    expect(run.status).toBe("FAILED");
    expect(run.error).toMatch(/was disabled in tenant settings/);
  });

  it("queue and execute proceed while generators stay enabled", async () => {
    const id = await setup({ "code": true });
    const result = await previewDeployment(subject, input(id), ctx());
    await queueDeployment(subject, { runId: result.run.id, planHash: result.run.planHash }, ctx());
    await processDeploymentRun(result.run.id);
    expect(h.deliver).toHaveBeenCalledOnce();
  });

  it("refuses unknown generators or invalid options when a workflow is saved", async () => {
    const git = await saveDeploymentConnection("root", { name: "Contracts", method: "git", config: { url: "https://github.com/acme/contracts" }, credentials: { authType: "bearer", token: "test-token" } }, ctx());
    const save = (codegen: unknown) => saveProductDeploymentWorkflow("product", { name: "Event PR", connectionId: git.id, supportedTargets: ["asyncapi"], environment: "staging", settings: { codegen } }, ctx());
    await expect(save([{ generatorId: "gone", options: {} }])).rejects.toThrow(/Unknown code generator gone/);
    await expect(save([{ generatorId: "code", options: { apiPackage: "--x" } }])).rejects.toThrow(/Code generator/);
    await expect(save([{ generatorId: "code", options: { role: "client" } }])).resolves.toMatchObject({ id: expect.any(String) });
  });

  it("entity subjects ignore codegen", async () => {
    await previewDeployment("root", { workflowId, version: 1, idempotencyKey: crypto.randomUUID() }, ctx());
    expect(h.prepare.mock.calls[0][0].codegen).toBeUndefined();
  });
});

describe("generated code packages: owners, patterns and per-schema overrides", () => {
  async function world() {
    await h.db.domain.create({ data: { id: "finance", tenantId: "tenant", name: "Finance", slug: "finance" } });
    await h.db.product.create({ data: { id: "billing", domainId: "finance", name: "Billing", slug: "billing" } });
    const entity = async (id: string, name: string, slug: string, productId: string, domainId: string) => {
      await h.db.entity.create({ data: { id, name, slug, tenantId: "tenant", domainId, productId, ownerId: "actor" } });
      await h.db.entityVersion.create({ data: { id: `${id}-v1`, entityId: id, major: 1, minor: 0, patch: 0, sequence: 1, stage: "RELEASED", changeKind: "INITIAL", publishedById: "actor", releasedAt: new Date(), resolvedSource: "", fieldSnapshot: [] } });
    };
    await entity("order", "OrderPlaced", "order-placed", "product", "domain");
    await entity("money", "Money", "money", "billing", "finance");
    const message = { key: "OrderPlaced", payload: { entityId: "order", entityVersionId: "order-v1" }, traitKeys: [] };
    await h.db.eventSpec.create({ data: { id: "event", name: "OrderPlaced", document: {}, tenantId: "tenant", domainId: "domain", productId: "product" } });
    await h.db.eventSpecVersion.create({ data: { id: "event-v1", eventSpecId: "event", major: 1, minor: 0, patch: 0, sequence: 1, stage: "RELEASED", document: { asyncapi: "3.0.0" }, sourceDocument: { messages: [message] }, frozenTraits: [], changeKind: "INITIAL", publishedById: "actor", releasedById: "actor", releasedAt: new Date() } });
    await h.db.schemaReference.create({ data: { fromKind: "EVENT_SPEC_VERSION", fromId: "event-v1", role: "PAYLOAD", toKind: "ENTITY_VERSION", toId: "order-v1" } });
    await h.db.schemaReference.create({ data: { fromKind: "ENTITY_VERSION", fromId: "order-v1", role: "FIELD", toKind: "ENTITY_VERSION", toId: "money-v1" } });
  }

  it("lists the event and every entity it reaches, each in its own product's package", async () => {
    await world();
    const { getEventCodegenPackages } = await import("@/services/codegen-packages.service");
    const view = await getEventCodegenPackages("event", "product", 1, ctx());
    expect(view.owners.map((o) => [o.kind, o.name, o.location, o.packages.java.value])).toEqual([
      ["event", "OrderPlaced", "Identity / Accounts", "com.acme.identity.accounts.orderplaced"],
      ["entity", "Money", "Finance / Billing", "com.acme.finance.billing.money"],
      ["entity", "OrderPlaced", "Identity / Accounts", "com.acme.identity.accounts.orderplaced"],
    ]);
    expect(view.owners.find((o) => o.name === "Money")!.packages.csharp.value).toBe("Com.Acme.Finance.Billing.Money");
    expect(view.payloadOwnerId).toBe("order");
  });

  it("follows the tenant pattern and a per-schema override", async () => {
    await world();
    await h.db.tenant.update({ where: { id: "tenant" }, data: { deploymentCodeGenerators: { packagePattern: "org.acme.{product}.{schema}" } } });
    const { getEventCodegenPackages, saveCodegenPackageOverride } = await import("@/services/codegen-packages.service");
    await saveCodegenPackageOverride({ eventId: "event", productId: "product", subject: { kind: "entity", id: "money" }, language: "java", packageName: "com.legacy.money" }, ctx());
    const view = await getEventCodegenPackages("event", "product", 1, ctx());
    expect(view.owners.find((o) => o.kind === "event")!.packages.java).toEqual({ value: "org.acme.accounts.orderplaced", overridden: false });
    expect(view.owners.find((o) => o.name === "Money")!.packages.java).toEqual({ value: "com.legacy.money", overridden: true });
    await saveCodegenPackageOverride({ eventId: "event", productId: "product", subject: { kind: "entity", id: "money" }, language: "java", packageName: null }, ctx());
    expect((await getEventCodegenPackages("event", "product", 1, ctx())).owners.find((o) => o.name === "Money")!.packages.java.overridden).toBe(false);
  });

  it("refuses an invalid package and schemas the event does not use", async () => {
    await world();
    const { saveCodegenPackageOverride } = await import("@/services/codegen-packages.service");
    await expect(saveCodegenPackageOverride({ eventId: "event", productId: "product", subject: { kind: "event", id: "event" }, language: "java", packageName: "com..bad" }, ctx())).rejects.toThrow("Use a dotted package name like com.acme.events");
    await expect(saveCodegenPackageOverride({ eventId: "event", productId: "product", subject: { kind: "event", id: "event" }, language: "go", packageName: "a.b" }, ctx())).rejects.toThrow("A Go package is a single identifier");
    await expect(saveCodegenPackageOverride({ eventId: "event", productId: "product", subject: { kind: "entity", id: "root" }, language: "java", packageName: "com.x" }, ctx())).rejects.toThrow("This schema is not used by the event");
  });

  it("derives generator packages and Java owner types for the plan", async () => {
    await world();
    const { eventCodegenPlanInputs } = await import("@/services/codegen-packages.service");
    const inputs = await eventCodegenPlanInputs({ id: "event", productId: "product" }, 1, parseTenantCodegen({}));
    expect(inputs.derived).toEqual({ event: expect.objectContaining({ java: "com.acme.identity.accounts.orderplaced" }), payload: expect.objectContaining({ java: "com.acme.identity.accounts.orderplaced" }) });
    expect(inputs.javaPackages).toEqual({ OrderPlaced: "com.acme.identity.accounts.orderplaced", Money: "com.acme.finance.billing.money" });
    expect(inputs.payloadNames).toEqual({ OrderPlaced: "OrderPlaced" });
  });
});

describe("Git previews carry the repository layout context", () => {
  const entityVersion = (id: string, entityId: string, source: string) => h.db.entityVersion.create({ data: { id, entityId, major: 1, minor: 0, patch: 0, sequence: 1, stage: "RELEASED", resolvedSource: source, fieldSnapshot: [], changeKind: "INITIAL", publishedById: "actor", releasedById: "actor", releasedAt: new Date() } });
  async function gitWorkflow(target: string) {
    await h.db.tenant.update({ where: { id: "tenant" }, data: { description: "Payments", deploymentTargetMethods: { avro: ["git"], asyncapi: ["git"] } } });
    const git = await saveDeploymentConnection("root", { name: "Contracts", method: "git", config: { url: "https://github.com/acme/contracts", baseBranch: "main", gitRoot: "schemas" }, credentials: { authType: "bearer", token: "t" } }, ctx());
    return target === "asyncapi"
      ? (await saveProductDeploymentWorkflow("product", { name: "Event Git", connectionId: git.id, supportedTargets: ["asyncapi"], environment: "staging", settings: {} }, ctx())).id
      : (await saveDeploymentWorkflow("root", { name: "Git", connectionId: git.id, format: "avro", environment: "staging", settings: {} }, ctx())).id;
  }
  beforeEach(async () => {
    const tier = await h.db.productTier.upsert({ where: { name: "TIER_1" }, update: {}, create: { name: "TIER_1" } });
    await h.db.product.update({ where: { id: "product" }, data: { ownerTeam: "accounts-team", tierId: tier.id } });
    await h.db.product.create({ data: { id: "profile", domainId: "domain", name: "Profile", slug: "profile" } });
    await h.db.entity.create({ data: { id: "addr", name: "Address", slug: "address", tenantId: "tenant", domainId: "domain", productId: "profile", ownerId: "actor" } });
    await entityVersion("root-v1", "root", "model Account { home: Address; }");
    await entityVersion("addr-v1", "addr", "model Address { city: string; }");
  });

  it("loads level config, the TypeSpec source and referenced contracts for an entity", async () => {
    const workflow = await gitWorkflow("avro");
    const ref = (entityId: string, entity: string, product: string) => ({ ref: { entityId, domain: "identity", product, entity }, version: "1.0.0", source: "published" });
    await seedVersions("root", { avro: [{ ...artifact(), primaryFile: "Account.avsc",
      files: [{ path: "Account.avsc", content: '{"type":"record","name":"Account"}', target: "avro", entityId: "root" }, { path: "Address.avsc", content: '{"type":"record","name":"Address"}', target: "avro", entityId: "addr" }],
      resolution: { mode: "published", preview: false, entities: [ref("root", "Account", "accounts"), ref("addr", "Address", "profile")] } }] });
    await previewDeployment("root", { workflowId: workflow, version: 1, idempotencyKey: crypto.randomUUID() }, ctx());
    const bundle = h.prepare.mock.calls[0][0].bundle;
    expect(bundle.layout.levels).toMatchObject({ tenant: { name: "Acme", description: "Payments" }, domain: { name: "Identity" }, product: { name: "Accounts", owners: { team: "accounts-team" }, tier: "TIER_1" }, schema: { kind: "Entity" } });
    expect(bundle.layout.logical).toEqual([{ path: ".superschema/account.tsp", content: "model Account { home: Address; }\n" }]);
    expect(bundle.layout.references).toEqual([{ entityId: "addr", identity: { tenant: "acme", domain: "identity", product: "profile", schema: "address" }, version: "1.0.0", logical: [{ path: ".superschema/address.tsp", content: "model Address { city: string; }\n" }] }]);
    const paths = renderSchemaLayout(bundle, "1.0.0", "schemas").files.map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining([
      "schemas/acme/identity/accounts/accounts.product.yaml", "schemas/acme/identity/accounts/account/1.0.0/account.schema.avsc",
      "schemas/acme/identity/accounts/account/1.0.0/.superschema/account.tsp", "schemas/acme/identity/profile/address/1.0.0/address.schema.avsc",
    ]));
    // Tenant and domain files carry no configuration; the entity's schema file always says kind: Entity.
    expect(paths.filter((p) => /\.(?:tenant|domain)\.yaml$|\/account\/account\.yaml$/.test(p))).toEqual(["schemas/acme/identity/accounts/account/account.yaml"]);
  });

  it("I6: an entity's destination version defaults to its own version label, like a reference to it", async () => {
    const workflow = await gitWorkflow("avro");
    await previewDeployment("root", { workflowId: workflow, version: 1, idempotencyKey: crypto.randomUUID() }, ctx());
    expect(h.prepare.mock.calls[0][0].settings.contractVersion).toBe("1.0.0");
    await previewDeployment("root", { workflowId: workflow, version: 1, idempotencyKey: crypto.randomUUID(), variables: { contractVersion: "3.0.0_snapshot" } }, ctx());
    expect(h.prepare.mock.calls[1][0].settings.contractVersion).toBe("3.0.0_snapshot");
  });

  it("I2: refuses a Git preview whose schema directory belongs to another entity or event of the product, ignoring case", async () => {
    const workflow = await gitWorkflow("asyncapi");
    await h.db.entity.create({ data: { id: "clash", name: "Account Changed", slug: "accountchanged", tenantId: "tenant", domainId: "domain", productId: "product", ownerId: "actor" } });
    await h.db.eventSpec.create({ data: { id: "event", name: "AccountChanged", document: {}, tenantId: "tenant", domainId: "domain", productId: "product" } });
    await h.db.eventSpecVersion.create({ data: { id: "event-release", eventSpecId: "event", major: 1, minor: 0, patch: 0, sequence: 1, stage: "RELEASED", document: { asyncapi: "3.0.0", info: { title: "AccountChanged", version: "1.0.0" } }, sourceDocument: {}, frozenTraits: [], changeKind: "INITIAL", publishedById: "actor", releasedById: "actor", releasedAt: new Date() } });
    await expect(previewDeployment({ kind: "event", id: "event", productId: "product" }, { workflowId: workflow, format: "asyncapi", version: 1, idempotencyKey: crypto.randomUUID() }, ctx())).rejects.toThrow(/Account Changed already uses .*AccountChanged/);
  });

  it("I9: an event whose name cannot name a folder still deploys over HTTP", async () => {
    await h.db.tenant.update({ where: { id: "tenant" }, data: { deploymentTargetMethods: { avro: ["git", "http", "registry"], asyncapi: ["http"] } } });
    const workflow = (await saveProductDeploymentWorkflow("product", { name: "Event API", connectionId, supportedTargets: ["asyncapi"], environment: "staging", settings: {} }, ctx())).id;
    await h.db.eventSpec.create({ data: { id: "jp", name: "注文作成", document: {}, tenantId: "tenant", domainId: "domain", productId: "product" } });
    await h.db.eventSpecVersion.create({ data: { id: "jp-release", eventSpecId: "jp", major: 1, minor: 0, patch: 0, sequence: 1, stage: "RELEASED", document: { asyncapi: "3.0.0", info: { title: "x", version: "1.0.0" } }, sourceDocument: {}, frozenTraits: [], changeKind: "INITIAL", publishedById: "actor", releasedById: "actor", releasedAt: new Date() } });
    await previewDeployment({ kind: "event", id: "jp", productId: "product" }, { workflowId: workflow, format: "asyncapi", version: 1, idempotencyKey: crypto.randomUUID() }, ctx());
    expect(h.prepare.mock.calls[0][0].bundle.entity.schema).toBe("event-jp");
  });

  it("builds the event's input files from the published resolvedSpec and refuses what one topic cannot carry", async () => {
    const workflow = await gitWorkflow("asyncapi");
    const schema2020 = { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: { id: { $ref: "#/$defs/Id" } }, $defs: { Id: { type: "string" } } };
    const pointer = "#/components/messages/AccountChanged/payload/schema";
    const embedded = { ...schema2020, properties: { id: { $ref: `${pointer}/$defs/Id` } } };
    const sourceDocument = { channels: [], messages: [{ key: "AccountChanged", payload: { entityId: "root", entityVersionId: "root-v1" }, traitKeys: [] }] };
    const resolvedSpec = { productSlug: "accounts", info: { title: "AccountChanged", version: "1.0.0" }, servers: [], operations: [], channels: [], traits: [], components: {}, emitAll: true,
      messages: [{ id: "AccountChanged", name: "AccountChanged", productSlug: "accounts", traitRefs: [], payloads: [{ format: "json-schema", dialect: "2020-12", schema: schema2020 }], examples: [{ name: "basic", payload: { id: "1" } }] }] };
    const document = { asyncapi: "3.0.0", info: { title: "AccountChanged", version: "1.0.0" }, components: { messages: { AccountChanged: { name: "AccountChanged", payload: { schemaFormat: "application/schema+json;version=2020-12", schema: embedded }, examples: [{ name: "basic", payload: { id: "1" } }] } } } };
    await h.db.eventSpec.create({ data: { id: "event", name: "AccountChanged", document: {}, tenantId: "tenant", domainId: "domain", productId: "product" } });
    await h.db.eventSpecVersion.create({ data: { id: "event-release", eventSpecId: "event", major: 1, minor: 0, patch: 0, sequence: 1, stage: "RELEASED", document, sourceDocument, resolvedSpec, frozenTraits: [], changeKind: "INITIAL", publishedById: "actor", releasedById: "actor", releasedAt: new Date() } });
    const subject = { kind: "event" as const, id: "event", productId: "product" };
    await previewDeployment(subject, { workflowId: workflow, format: "asyncapi", version: 1, idempotencyKey: crypto.randomUUID() }, ctx());
    const bundle = h.prepare.mock.calls[0][0].bundle;
    expect(bundle.entity.schema).toBe("AccountChanged");
    expect(bundle.layout.files.map((f: { path: string }) => f.path)).toEqual(["AccountChanged.schema.json", "AccountChanged.example.yaml", "AccountChanged.metadata.yaml", "generated/asyncapi/AccountChanged.event.yaml"]);
    expect(JSON.parse(bundle.layout.files[0].content)).toEqual(schema2020);
    // The logical schema: the TypeSpec source of the payload entity version the message is pinned to.
    expect(bundle.layout.logical).toEqual([{ path: ".superschema/AccountChanged.tsp", content: "model Account { home: Address; }\n" }]);
    expect(bundle.layout.levels.schema).toEqual({ kind: "Event", codegen: { packages: {} } });
    const files = renderSchemaLayout(bundle, "1.0.0", "schemas").files;
    const event = files.find((f) => f.path === "schemas/acme/identity/accounts/AccountChanged/1.0.0/generated/asyncapi/AccountChanged.event.yaml")!;
    expect(event.content).toContain("x-superschema-input:");
    expect(event.content).toContain("x-superschema-entity:");
    expect(event.content).toContain("x-superschema-key: AccountChanged");
    expect(event.content).not.toContain("x-superschema-payload");
    expect(files.some((f) => f.path.endsWith("AccountChanged/AccountChanged.yaml") || f.path.includes("/.superschema/asyncapi.manifest.json"))).toBe(false);
    expect(files.some((f) => f.path.endsWith("asyncapi.json"))).toBe(false);

    // One event = one topic: two channels are refused, whatever the tenant settings.
    await h.db.eventSpec.create({ data: { id: "event-2", name: "AccountMoved", document: {}, tenantId: "tenant", domainId: "domain", productId: "product" } });
    const twoChannels = { ...document, channels: { a: { address: "a" }, b: { address: "b" } } };
    await h.db.eventSpecVersion.create({ data: { id: "event-2-release", eventSpecId: "event-2", major: 1, minor: 0, patch: 0, sequence: 1, stage: "RELEASED", document: twoChannels, sourceDocument, resolvedSpec, frozenTraits: [], changeKind: "INITIAL", publishedById: "actor", releasedById: "actor", releasedAt: new Date() } });
    await expect(previewDeployment({ kind: "event", id: "event-2", productId: "product" }, { workflowId: workflow, format: "asyncapi", version: 1, idempotencyKey: crypto.randomUUID() }, ctx())).rejects.toThrow(/declares 2 channels; an event delivered to Git is one topic/);
    // A version published before document v2 has no resolvedSpec.
    await h.db.eventSpec.create({ data: { id: "event-3", name: "AccountClosed", document: {}, tenantId: "tenant", domainId: "domain", productId: "product" } });
    await h.db.eventSpecVersion.create({ data: { id: "event-3-release", eventSpecId: "event-3", major: 1, minor: 0, patch: 0, sequence: 1, stage: "RELEASED", document, sourceDocument, frozenTraits: [], changeKind: "INITIAL", publishedById: "actor", releasedById: "actor", releasedAt: new Date() } });
    await expect(previewDeployment({ kind: "event", id: "event-3", productId: "product" }, { workflowId: workflow, format: "asyncapi", version: 1, idempotencyKey: crypto.randomUUID() }, ctx())).rejects.toThrow(/Republish this event version to deploy it to Git/);
  });
});
