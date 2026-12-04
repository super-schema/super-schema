// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPGlite } from "@/lib/pglite-adapter";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";
import type { ServiceContext } from "@/types/service-context";
import { assertContentWrite } from "@/lib/gitops/mode";

const h = vi.hoisted(() => ({
  db: null as unknown as PrismaClient,
  save: vi.fn(),
  saveLevel: vi.fn(),
  read: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: new Proxy({}, { get(_t, key) { const v = Reflect.get(h.db, key); return typeof v === "function" ? v.bind(h.db) : v; } }),
}));
vi.mock("@/services/gitops/config-drafts", () => ({ saveConfigDraft: h.save, saveLevelDraft: h.saveLevel, readConfigBody: h.read }));
vi.mock("@/lib/gitops/canonical", async (orig) => ({ ...(await orig<typeof import("@/lib/gitops/canonical")>()), validateDocument: (d: unknown) => d }));

import {
  saveDeploymentConnection, saveDeploymentEnvironments, saveDeploymentTargetMethods, saveDeploymentWorkflow,
  saveProductDeploymentWorkflow, saveTenantDeploymentConnection, saveTenantDeploymentWorkflow,
} from "@/services/deployment-workflow.service";
import { saveProductSettings } from "@/services/gitops/settings";

let pg: PGlite;
const ctx = (tenantId = "git"): ServiceContext => ({ userId: "actor", userRole: "VIEWER", assignments: [{ role: "ADMIN", scope: { kind: "TENANT", tenantId } }], tenantId, prisma: h.db });
const DRAFT = { id: "cs-1", state: "DRAFT" };
const stages = [{ name: "staging", branch: "main", path: "environments" }];
const GIT_URL = "https://github.com/acme/contracts";
let connectionId: string, workflowId: string;

beforeAll(async () => {
  vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 5).toString("base64"));
  pg = new PGlite();
  await applyPgliteMigrations(pg);
  h.db = new PrismaClient({ adapter: new PrismaPGlite(pg) });
  await h.db.user.create({ data: { id: "actor", email: "actor@example.test" } });
}, 120000);
afterAll(async () => { await h.db?.$disconnect(); await pg?.close(); vi.unstubAllEnvs(); });
beforeEach(async () => {
  h.save.mockReset().mockResolvedValue(DRAFT);
  h.saveLevel.mockReset().mockResolvedValue(DRAFT);
  h.read.mockReset().mockResolvedValue(undefined);
  await h.db.tenant.updateMany({ data: { contentStorage: "database" } });
  for (const clear of [() => h.db.tenantSecret.deleteMany(), () => h.db.gitCanonicalDocument.deleteMany(), () => h.db.productGitSettings.deleteMany(), () => h.db.tenantGitBinding.deleteMany(), () => h.db.deploymentWorkflow.deleteMany(), () => h.db.deploymentConnection.deleteMany(), () => h.db.entity.deleteMany(), () => h.db.product.deleteMany(), () => h.db.domain.deleteMany(), () => h.db.tenant.deleteMany()]) await clear();
  for (const [id, contentStorage] of [["git", "git"], ["db", "database"]] as const) {
    await h.db.tenant.create({ data: { id, name: id, slug: id, deploymentEnvironments: ["staging", "production"], deploymentTargetMethods: { avro: ["git", "http"] } } });
    await h.db.domain.create({ data: { id: `${id}-domain`, tenantId: id, name: "Identity", slug: "identity" } });
    await h.db.product.create({ data: { id: `${id}-product`, domainId: `${id}-domain`, name: "Accounts", slug: "accounts" } });
    await h.db.entity.create({ data: { id: `${id}-entity`, name: "Account", slug: "account", tenantId: id, domainId: `${id}-domain`, productId: `${id}-product`, ownerId: "actor" } });
    // Content rows are created while the tenant is still database-backed; the trigger refuses them once it is Git.
    await h.db.tenant.update({ where: { id }, data: { contentStorage } });
  }
  const connection = await h.db.deploymentConnection.create({ data: { tenantId: "git", name: "Receiver", method: "http", config: { url: "https://receiver.example/x" }, credentialRef: "receiver", createdBy: "actor" } });
  connectionId = connection.id;
  workflowId = (await h.db.deploymentWorkflow.create({ data: { tenantId: "git", name: "Old", connectionId, format: "avro", supportedTargets: ["avro"], environment: "staging", settings: {}, createdBy: "actor" } })).id;
});

const workflow = (over: Record<string, unknown> = {}) => ({ name: "Publish", connectionId, supportedTargets: ["avro"], environment: "staging", settings: {}, ...over });
const lastDraft = () => h.save.mock.calls.at(-1)![0];

describe("settings save as Git drafts in a Git-mode tenant", () => {
  it("environments draft the Environments file", async () => {
    const r = await saveDeploymentEnvironments("git", { environments: [{ name: "staging", description: "Pre" }, { name: "qa" }] }, ctx());
    expect(r).toEqual({ draft: DRAFT });
    expect(lastDraft()).toMatchObject({ tenantId: "git", kind: "Environments", body: { environments: [{ name: "staging", details: { description: "Pre" } }, { name: "qa" }] } });
    expect((await h.db.tenant.findUniqueOrThrow({ where: { id: "git" } })).deploymentEnvironments).toEqual(["staging", "production"]);
  });

  it("a tenant connection stores the credential as a secret and drafts a credentialRef", async () => {
    const r = await saveTenantDeploymentConnection("git", { name: "new-receiver", method: "http", config: { url: "https://r.example/s" }, credentials: { authType: "bearer", token: "tok-123" } }, ctx());
    expect(r).toEqual({ draft: DRAFT });
    const body = lastDraft().body;
    expect(lastDraft().kind).toBe("Connections");
    expect(body.connections["new-receiver"]).toEqual({ method: "http", config: { url: "https://r.example/s", baseBranch: "main", supportsIdempotency: false }, credentialRef: "new-receiver" });
    expect(JSON.stringify(h.save.mock.calls.map((c) => c[0]))).not.toContain("tok-123");
    expect(await h.db.tenantSecret.count({ where: { tenantId: "git", name: "new-receiver" } })).toBe(1);
    expect(await h.db.deploymentConnection.count({ where: { tenantId: "git", name: "new-receiver" } })).toBe(0);
  });

  it("a tenant connection edit keeps its credentialRef and the other connections", async () => {
    h.read.mockResolvedValue({ connections: { Receiver: { method: "http", config: { url: "https://receiver.example/x" }, credentialRef: "receiver" }, Other: { method: "http", config: { url: "https://o.example" }, credentialRef: "o" } } });
    await saveTenantDeploymentConnection("git", { id: connectionId, name: "Receiver", method: "http", config: { url: "https://receiver.example/y" } }, ctx());
    expect(lastDraft().body.connections.Receiver).toMatchObject({ credentialRef: "receiver", config: { url: "https://receiver.example/y" } });
    expect(Object.keys(lastDraft().body.connections)).toEqual(["Receiver", "Other"]);
  });

  it("refuses to edit or shadow a system connection", async () => {
    const system = await h.db.deploymentConnection.create({ data: { tenantId: "git", name: "GitOps repository b1", method: "git", config: { url: GIT_URL }, system: true, createdBy: "actor" } });
    await expect(saveTenantDeploymentConnection("git", { id: system.id, name: system.name, method: "git", config: { url: GIT_URL } }, ctx())).rejects.toThrow(/managed/);
    await expect(saveTenantDeploymentConnection("git", { name: system.name, method: "git", config: { url: GIT_URL }, credentials: { authType: "bearer", token: "t" } }, ctx())).rejects.toThrow(/managed/);
    expect(h.save).not.toHaveBeenCalled();
  });

  it("a tenant workflow drafts the Workflows file with its default", async () => {
    const r = await saveTenantDeploymentWorkflow("git", workflow({ isDefault: true }), ctx());
    expect(r).toEqual({ draft: DRAFT });
    expect(lastDraft()).toMatchObject({ tenantId: "git", kind: "Workflows" });
    expect(lastDraft().productId).toBeUndefined();
    expect(lastDraft().body.default).toBe("Publish");
    expect(lastDraft().body.workflows.Publish).toMatchObject({ connection: "Receiver", environment: "staging", targets: ["avro"] });
    expect(await h.db.deploymentWorkflow.count({ where: { tenantId: "git", name: "Publish" } })).toBe(0);
  });

  it("renaming a tenant workflow replaces its entry; disabling removes it", async () => {
    h.read.mockResolvedValue({ workflows: { Old: { connection: "Receiver", environment: "staging", targets: ["avro"], settings: {} } }, default: "Old" });
    await saveTenantDeploymentWorkflow("git", workflow({ id: workflowId, name: "Renamed", isDefault: true }), ctx());
    expect(Object.keys(lastDraft().body.workflows)).toEqual(["Renamed"]);
    expect(lastDraft().body.default).toBe("Renamed");
    await saveTenantDeploymentWorkflow("git", workflow({ id: workflowId, name: "Old", active: false }), ctx());
    expect(lastDraft().body.workflows.Old).toBeUndefined();
  });

  it("target methods draft the Workflows file and keep its workflows", async () => {
    h.read.mockResolvedValue({ workflows: { Old: { connection: "Receiver", environment: "staging", targets: ["avro"], settings: {} } } });
    const r = await saveDeploymentTargetMethods("git", { avro: ["git", "http"] }, ctx());
    expect(r).toEqual({ draft: DRAFT });
    expect(lastDraft()).toMatchObject({ kind: "Workflows", body: { targetMethods: { avro: ["git", "http"] }, workflows: { Old: expect.any(Object) } } });
  });

  async function productSettings() {
    const binding = await h.db.tenantGitBinding.create({ data: { id: "b1", tenantId: "git", repositoryUrl: GIT_URL, installationId: "1", branch: "main", basePath: "schemas", indexedSha: "sha", createdBy: "actor" } });
    await h.db.productGitSettings.create({ data: { productId: "git-product", tenantId: "git", bindingId: binding.id, stages, targets: [] } });
    return binding;
  }

  it("a product workflow drafts ProductWorkflow from the product's stages and targets", async () => {
    await productSettings();
    const r = await saveProductDeploymentWorkflow("git-product", workflow({ isDefault: true }), ctx());
    expect(r).toEqual({ draft: DRAFT });
    expect(lastDraft()).toMatchObject({ tenantId: "git", productId: "git-product", kind: "ProductWorkflow" });
    expect(lastDraft().body).toMatchObject({ stages, targets: [], workflow: "Publish", workflows: { Publish: { connection: "Receiver", environment: "staging", targets: ["avro"] } } });
  });

  it("product settings draft owners as the product level file and the rest as ProductWorkflow", async () => {
    const binding = await productSettings();
    await h.db.gitCanonicalDocument.create({ data: { bindingId: binding.id, tenantId: "git", productId: "git-product", objectId: "git-product", kind: "Product", path: "p.yaml", blobSha: "b", content: "", commitSha: "c", document: { kind: "Product", owners: [], scope: { productId: "git-product" } } } });
    const provider = vi.fn(async () => ({ base: async () => "sha" }) as never);
    const r = await saveProductSettings("git-product", { owners: ["@alice"], stages, targets: [] }, ctx(), provider);
    expect(r).toEqual({ draft: DRAFT });
    expect(h.saveLevel.mock.calls[0][0]).toMatchObject({ kind: "Product", owners: ["@alice"] });
    expect(h.saveLevel.mock.calls[0][2]).toMatchObject({ productId: "git-product" });
    expect(lastDraft()).toMatchObject({ productId: "git-product", kind: "ProductWorkflow", body: { stages, targets: [] } });
  });

  it("never copies a system workflow into the file and refuses to edit one", async () => {
    await productSettings();
    const own = await h.db.deploymentWorkflow.create({ data: { tenantId: "git", productId: "git-product", name: "GitOps · same repository", connectionId, format: "avro", supportedTargets: ["avro"], environment: "staging", settings: {}, system: true, createdBy: "actor" } });
    await h.db.productGitSettings.update({ where: { productId: "git-product" }, data: { workflowId: own.id } });
    await saveProductDeploymentWorkflow("git-product", workflow(), ctx());
    expect(JSON.stringify(lastDraft().body)).not.toContain("same repository");
    expect(lastDraft().body.workflow).toBeUndefined();
    await expect(saveProductDeploymentWorkflow("git-product", workflow({ id: own.id }), ctx())).rejects.toThrow(/managed/);
  });

  it("entity-scoped connections and workflows are unavailable", async () => {
    await expect(saveDeploymentConnection("git-entity", { name: "x", method: "http", config: { url: "https://x.example" } }, ctx())).rejects.toThrow("Entity-scoped connections and workflows are not available in Git mode; use tenant or product workflows");
    await expect(saveDeploymentWorkflow("git-entity", workflow(), ctx())).rejects.toThrow("Entity-scoped connections and workflows are not available in Git mode");
  });
});

describe("database-mode tenants", () => {
  it("still write rows", async () => {
    const connection = await saveTenantDeploymentConnection("db", { name: "Plain", method: "http", config: { url: "https://r.example/s" }, credentials: { authType: "none" } }, ctx("db"));
    expect(connection).toMatchObject({ name: "Plain" });
    const saved = await saveTenantDeploymentWorkflow("db", workflow({ connectionId: (connection as { id: string }).id }), ctx("db"));
    expect(saved).toHaveProperty("id");
    expect(await h.db.deploymentWorkflow.count({ where: { tenantId: "db", name: "Publish" } })).toBe(1);
    await saveDeploymentEnvironments("db", ["staging", "qa"], ctx("db"));
    expect((await h.db.tenant.findUniqueOrThrow({ where: { id: "db" } })).deploymentEnvironments).toEqual(["staging", "qa"]);
    expect(h.save).not.toHaveBeenCalled();
    expect(await saveDeploymentConnection("db-entity", { name: "Entity-level", method: "http", config: { url: "https://e.example" }, credentials: { authType: "none" } }, ctx("db"))).toMatchObject({ name: "Entity-level" });
  });
});

describe("assertContentWrite for configuration models", () => {
  const git = "git" as const;
  it("direct prisma write to DeploymentConnection in Git mode throws", () => {
    for (const model of ["DeploymentConnection", "DeploymentWorkflow", "ProductGitSettings", "WebhookEndpoint", "MetadataAttributeDefinition", "FieldDictionaryEntry"])
      expect(() => assertContentWrite(model, "create", { data: {} }, git), model).toThrow("source of truth");
    expect(() => assertContentWrite("DeploymentConnection", "update", { data: {} }, "database")).not.toThrow();
  });
  it("tenant-scoped tiers and classifications are guarded; built-ins are not", () => {
    for (const model of ["ProductTier", "ClassificationLevel"]) {
      expect(() => assertContentWrite(model, "update", { where: { id: "x" }, data: { tenantId: "git", name: "n" } }, git), model).toThrow();
      expect(() => assertContentWrite(model, "create", { data: { tenantId: null, name: "n" } }, git), model).not.toThrow();
    }
  });
  it("guards the tenant's configuration columns but not its name or description", () => {
    for (const column of ["deploymentEnvironments", "deploymentEnvironmentDetails", "deploymentTargetMethods", "schemaPolicy", "eventAuthoring"])
      expect(() => assertContentWrite("Tenant", "update", { data: { [column]: {} } }, git), column).toThrow();
    for (const column of ["name", "slug", "description", "isActive", "contentStorage"])
      expect(() => assertContentWrite("Tenant", "update", { data: { [column]: "x" } }, git), column).not.toThrow();
  });
});
