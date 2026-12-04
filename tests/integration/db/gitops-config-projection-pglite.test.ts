import { beforeAll, afterAll, afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPGlite } from "@/lib/pglite-adapter";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";
import { blobHash } from "@/lib/gitops/canonical";
import { serializeConfigFile, type ConfigBodies, type ConfigKind } from "@/lib/gitops/config-files";
import type { GitProvider } from "@/lib/gitops/provider";

const h = vi.hoisted(() => ({ db: null as unknown as PrismaClient }));
vi.mock("@/lib/db", () => ({
  prisma: new Proxy(
    {},
    {
      get(_t, key) {
        const v = Reflect.get(h.db, key);
        return typeof v === "function" ? v.bind(h.db) : v;
      },
    },
  ),
}));
import { projectionTransaction } from "@/lib/gitops/projection-transaction";
import { synchronizeBinding } from "@/services/gitops/sync";

const BASE = "storage/contracts";
const ROOT = `${BASE}/tenant`;
const PRODUCT = `${ROOT}/identity/accounts`;
const level = (kind: string, id: string) => `version: 1.0.0\nkind: ${kind}\nid: ${id}\n`;
const config = <K extends ConfigKind>(kind: K, body: ConfigBodies[K]) => serializeConfigFile({ kind, body });
const colors = { displayColor: "#111111", bgColor: "#eeeeee", textColor: "#000000" };

/** A one-branch fake repository: every `commit` is a full tree. */
class FakeRepository {
  tree = new Map<string, string>();
  sha = "c0";
  private n = 0;
  commit(files: Record<string, string | null>) {
    for (const [path, content] of Object.entries(files)) {
      if (content === null) this.tree.delete(path);
      else this.tree.set(path, content);
    }
    this.sha = `c${++this.n}`;
    const snapshot = new Map(this.tree);
    this.snapshots.set(this.sha, snapshot);
  }
  snapshots = new Map<string, Map<string, string>>([["c0", new Map()]]);
  async base() {
    return this.sha;
  }
  async readFiles(sha: string, select: (p: string) => boolean) {
    return [...this.snapshots.get(sha)!].filter(([p]) => select(p)).map(([path, content]) => ({ path, content, sha: blobHash(content) }));
  }
  async pullRequest(): Promise<never> {
    throw new Error("no pull requests");
  }
}
let repo: FakeRepository;
const provider = async () => repo as unknown as GitProvider;
const sync = (force = false) => synchronizeBinding("binding", provider, force);

const hierarchy = () => ({
  [`${ROOT}/tenant.tenant.yaml`]: level("Tenant", "tenant"),
  [`${ROOT}/identity/identity.domain.yaml`]: level("Domain", "domain"),
  [`${PRODUCT}/accounts.product.yaml`]: level("Product", "product"),
});
const files = {
  environments: config("Environments", { environments: [{ name: "development" }, { name: "staging", details: { description: "pre-production" } }, { name: "production" }] }),
  connections: config("Connections", { connections: { "kafka-prod": { method: "kafka", config: { bootstrap: "kafka:9092" }, credentialRef: "kafka-prod" } } }),
  workflows: config("Workflows", {
    workflows: { publish: { connection: "kafka-prod", environment: "production", targets: ["asyncapi"], settings: { retries: 3 } } },
    default: "publish",
    targetMethods: { asyncapi: ["kafka"] },
    gitDefaults: { environment: "staging" },
  }),
  governance: config("Governance", {
    tiers: { GOLD: { ...colors, sortOrder: 1 } },
    classifications: { SECRET: { ...colors, classNumber: 1 } },
    schemaPolicy: { requireOwner: true },
    eventAuthoring: { template: "basic" },
  }),
  attributes: config("Attributes", {
    attributes: { "x-owner": { label: "Owner", valueSchema: { type: "string" }, targets: ["field"], protobufOptionNumber: 50001 } },
    reserved: [50000],
  }),
  dictionary: config("Dictionary", { entries: { customer_id: { type: "string", classification: "SECRET", aliases: ["cust_id"] } } }),
  webhooks: config("Webhooks", { webhooks: { notify: { url: "https://example.test/hook", events: ["event.published"], active: true, secretRef: "notify-secret" } } }),
  product: config("ProductWorkflow", {
    stages: [{ name: "development", branch: "main" }],
    targets: [],
    workflow: "publish",
    workflows: { local: { connection: "kafka-prod", environment: "development", targets: ["asyncapi"], settings: {} } },
  }),
};
const allFiles = () => ({
  ...hierarchy(),
  [`${ROOT}/.config/environments.yaml`]: files.environments,
  [`${ROOT}/.config/connections.yaml`]: files.connections,
  [`${ROOT}/.config/workflows.yaml`]: files.workflows,
  [`${ROOT}/.config/governance.yaml`]: files.governance,
  [`${ROOT}/.config/attributes.yaml`]: files.attributes,
  [`${ROOT}/.config/dictionary.yaml`]: files.dictionary,
  [`${ROOT}/.config/webhooks.yaml`]: files.webhooks,
  [`${PRODUCT}/.config/workflow.yaml`]: files.product,
});

let pg: PGlite;
beforeAll(async () => {
  pg = new PGlite();
  await applyPgliteMigrations(pg);
  h.db = new PrismaClient({ adapter: new PrismaPGlite(pg) });
}, 120000);
afterAll(async () => {
  await h.db?.$disconnect();
  await pg?.close();
});
afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  await projectionTransaction(h.db, async (tx) => {
    for (const remove of [
      () => tx.deploymentRun.deleteMany(),
      () => tx.productGitSettings.deleteMany(),
      () => tx.entity.deleteMany(),
      () => tx.deploymentWorkflow.deleteMany(),
      () => tx.deploymentConnection.deleteMany(),
      () => tx.gitConfigDocument.deleteMany(),
      () => tx.gitOpsJob.deleteMany(),
      () => tx.indexError.deleteMany(),
      () => tx.gitCanonicalDocument.deleteMany(),
      () => tx.tenantGitBinding.deleteMany(),
      () => tx.productTier.deleteMany({ where: { tenantId: { not: null } } }),
      () => tx.classificationLevel.deleteMany({ where: { tenantId: { not: null } } }),
      () => tx.product.deleteMany(),
      () => tx.domain.deleteMany(),
      () => tx.tenant.deleteMany(),
    ])
      await remove();
  });
  await h.db.user.upsert({ where: { id: "author" }, create: { id: "author", email: "author@example.test" }, update: {} });
  await h.db.tenant.create({ data: { id: "tenant", name: "Tenant", slug: "tenant", contentStorage: "git" } });
  await h.db.domain.create({ data: { id: "domain", tenantId: "tenant", name: "Identity", slug: "identity" } });
  await h.db.product.create({ data: { id: "product", domainId: "domain", name: "Accounts", slug: "accounts" } });
  await h.db.tenantGitBinding.create({
    data: { id: "binding", tenantId: "tenant", repositoryUrl: "https://github.com/owner/repo", installationId: "1", branch: "main", basePath: BASE, createdBy: "author", nextSyncAt: new Date(Date.now() + 3600000) },
  });
  await projectionTransaction(h.db, (tx) =>
    tx.entity.create({ data: { id: "account", name: "Account", slug: "account", tenantId: "tenant", domainId: "domain", productId: "product", ownerId: "author" } }),
  );
  repo = new FakeRepository();
}, 30000);

const binding = () => h.db.tenantGitBinding.findUniqueOrThrow({ where: { id: "binding" } });
async function run(connectionId: string, workflowId: string) {
  return h.db.deploymentRun.create({
    data: {
      tenantId: "tenant", entityId: "account", workflowId, connectionId, connectionRevision: 1, method: "kafka", format: "asyncapi", artifactVersion: 1, environment: "production",
      snapshot: {}, planHash: "hash", idempotencyKey: "key", expiresAt: new Date(Date.now() + 3600000), createdBy: "author",
    },
  });
}

describe("configuration projection on PGlite", () => {
  it("projects all seven tenant files and a product workflow", async () => {
    repo.commit(allFiles());
    await sync(true);
    const tenant = await h.db.tenant.findUniqueOrThrow({ where: { id: "tenant" } });
    expect(tenant.deploymentEnvironments).toEqual(["development", "staging", "production"]);
    expect(tenant.deploymentEnvironmentDetails).toEqual({ staging: { description: "pre-production" } });
    expect(tenant.deploymentTargetMethods).toEqual({ asyncapi: ["kafka"] });
    expect(tenant.schemaPolicy).toEqual({ requireOwner: true });
    expect(tenant.eventAuthoring).toEqual({ template: "basic" });
    expect((await binding()).workflowDefaults).toEqual({ environment: "staging" });

    const connection = await h.db.deploymentConnection.findUniqueOrThrow({ where: { tenantId_name: { tenantId: "tenant", name: "kafka-prod" } } });
    expect(connection).toMatchObject({ method: "kafka", config: { bootstrap: "kafka:9092" }, credentialRef: "kafka-prod", credentials: null, active: true, revision: 1 });
    const workflows = await h.db.deploymentWorkflow.findMany({ where: { tenantId: "tenant" }, orderBy: { name: "asc" } });
    expect(workflows.map((w) => [w.name, w.productId, w.isDefault, w.connectionId === connection.id])).toEqual([
      ["local", "product", false, true],
      ["publish", null, true, true],
    ]);
    expect(await h.db.productTier.findFirstOrThrow({ where: { tenantId: "tenant", name: "GOLD" } })).toMatchObject({ sortOrder: 1, isSystem: false });
    expect(await h.db.classificationLevel.findFirstOrThrow({ where: { tenantId: "tenant", name: "SECRET" } })).toMatchObject({ classNumber: 1 });
    expect(await h.db.metadataAttributeDefinition.findFirstOrThrow({ where: { tenantId: "tenant", key: "x-owner" } })).toMatchObject({ protobufOptionNumber: 50001, label: "Owner" });
    expect(await h.db.fieldDictionaryEntry.findFirstOrThrow({ where: { tenantId: "tenant", name: "customer_id" } })).toMatchObject({ type: "string", classification: "SECRET", aliases: ["cust_id"] });
    expect(await h.db.webhookEndpoint.findFirstOrThrow({ where: { tenantId: "tenant", name: "notify" } })).toMatchObject({ secret: null, secretRef: "notify-secret", active: true });
    const settings = await h.db.productGitSettings.findUniqueOrThrow({ where: { productId: "product" } });
    expect(settings).toMatchObject({ bindingId: "binding", workflowId: workflows.find((w) => w.name === "publish")!.id });
    expect(settings.stages).toEqual([{ name: "development", branch: "main" }]);
    expect(await h.db.gitConfigDocument.count({ where: { bindingId: "binding" } })).toBe(8);

    // A second run changes nothing: revisions stay.
    await sync(true);
    expect((await h.db.deploymentConnection.findUniqueOrThrow({ where: { id: connection.id } })).revision).toBe(1);
    expect((await h.db.deploymentWorkflow.findMany({ where: { tenantId: "tenant" } })).every((w) => w.revision === 1)).toBe(true);
  });

  it("renaming a referenced connection deactivates the old row", async () => {
    repo.commit(allFiles());
    await sync();
    const old = await h.db.deploymentConnection.findUniqueOrThrow({ where: { tenantId_name: { tenantId: "tenant", name: "kafka-prod" } } });
    const workflow = await h.db.deploymentWorkflow.findFirstOrThrow({ where: { tenantId: "tenant", name: "publish" } });
    const delivered = await run(old.id, workflow.id);

    const rename = (text: string) => text.replaceAll("kafka-prod", "kafka-main");
    repo.commit({
      [`${ROOT}/.config/connections.yaml`]: rename(files.connections),
      [`${ROOT}/.config/workflows.yaml`]: rename(files.workflows),
      [`${PRODUCT}/.config/workflow.yaml`]: rename(files.product),
    });
    await sync();
    expect((await binding()).lastSyncStatus).toBe("SYNCED");
    expect((await h.db.deploymentConnection.findUniqueOrThrow({ where: { id: old.id } })).active).toBe(false);
    const created = await h.db.deploymentConnection.findUniqueOrThrow({ where: { tenantId_name: { tenantId: "tenant", name: "kafka-main" } } });
    expect(created.active).toBe(true);
    const loaded = await h.db.deploymentRun.findUniqueOrThrow({ where: { id: delivered.id }, include: { connection: true } });
    expect(loaded.connection.name).toBe("kafka-prod");
    expect((await h.db.deploymentWorkflow.findUniqueOrThrow({ where: { id: workflow.id } })).connectionId).toBe(created.id);
  });

  it("missing secret is a warning, not a failure", async () => {
    repo.commit(allFiles());
    await sync();
    const row = await binding();
    expect(row.lastSyncStatus).toBe("SYNCED");
    expect(row.lastError).toContain('Secret "kafka-prod" is not set');
    expect(row.lastError).toContain('Secret "notify-secret" is not set');
    await h.db.tenantSecret.create({ data: { tenantId: "tenant", name: "kafka-prod", value: "sealed", updatedBy: "author" } });
    await sync(true);
    const after = await binding();
    expect(after.lastError).not.toContain('"kafka-prod"');
    expect(after.lastError).toContain('Secret "notify-secret" is not set');
  });

  it("invalid connections.yaml keeps the previous projection", async () => {
    repo.commit(allFiles());
    await sync();
    const before = await h.db.deploymentConnection.findMany({ where: { tenantId: "tenant" } });
    repo.commit({
      [`${ROOT}/.config/connections.yaml`]: "connections: [\n",
      [`${ROOT}/.config/environments.yaml`]: config("Environments", {
        environments: [{ name: "development" }, { name: "staging", details: { description: "pre-production" } }, { name: "production" }, { name: "qa" }],
      }),
    });
    await sync();
    expect((await binding()).lastSyncStatus).toBe("SYNCED");
    const errors = await h.db.indexError.findMany({ where: { bindingId: "binding" } });
    // workflows.yaml and the product workflow.yaml also fail: they name a connection that no longer parses.
    expect(errors.map((e) => e.path)).toContain(`${ROOT}/.config/connections.yaml`);
    expect(await h.db.deploymentConnection.findMany({ where: { tenantId: "tenant" } })).toEqual(before);
    expect((await h.db.tenant.findUniqueOrThrow({ where: { id: "tenant" } })).deploymentEnvironments).toContain("qa");
    const stored = await h.db.gitConfigDocument.findFirstOrThrow({ where: { bindingId: "binding", path: `${ROOT}/.config/connections.yaml` } });
    expect(stored.content).toBe(files.connections);
  });

  it("deleting attributes.yaml number without reserving it is an index error", async () => {
    repo.commit(allFiles());
    await sync();
    repo.commit({
      [`${ROOT}/.config/attributes.yaml`]: config("Attributes", {
        attributes: { "x-owner": { label: "Owner", valueSchema: { type: "string" }, targets: ["field"] } },
        reserved: [50000],
      }),
    });
    await sync();
    const errors = await h.db.indexError.findMany({ where: { bindingId: "binding" } });
    expect(errors.map((e) => e.path)).toEqual([`${ROOT}/.config/attributes.yaml`]);
    expect(errors[0].message).toContain("50001");
    expect(await h.db.metadataAttributeDefinition.findFirstOrThrow({ where: { tenantId: "tenant", key: "x-owner" } })).toMatchObject({ protobufOptionNumber: 50001 });
  });

  async function appMade() {
    return projectionTransaction(h.db, async (tx) => {
      const connection = await tx.deploymentConnection.create({ data: { tenantId: "tenant", name: "GitOps repository binding", method: "git", config: {}, credentials: "sealed", system: true, createdBy: "author" } });
      return tx.deploymentWorkflow.create({
        data: { tenantId: "tenant", productId: "product", connectionId: connection.id, name: "GitOps · same repository", format: "asyncapi", supportedTargets: [], environment: "development", settings: {}, system: true, isDefault: true, createdBy: "author" },
      });
    });
  }

  it("retires a connection made in the UI, leaves app-made rows alone and reports a name clash", async () => {
    repo.commit(allFiles());
    await sync();
    const system = await appMade();
    await projectionTransaction(h.db, (tx) => tx.deploymentConnection.create({ data: { tenantId: "tenant", name: "ui-made", method: "kafka", config: {}, credentials: "sealed", createdBy: "author" } }));
    await sync(true);
    expect(await h.db.deploymentConnection.findUnique({ where: { tenantId_name: { tenantId: "tenant", name: "ui-made" } } })).toBeNull();
    const kept = await h.db.deploymentConnection.findUniqueOrThrow({ where: { id: system.connectionId } });
    expect(kept).toMatchObject({ active: true, system: true, credentials: "sealed", revision: 1 });
    expect(await h.db.deploymentWorkflow.findUniqueOrThrow({ where: { id: system.id } })).toMatchObject({ active: true, system: true, revision: 1 });

    repo.commit({
      [`${ROOT}/.config/connections.yaml`]: config("Connections", {
        connections: { "GitOps repository binding": { method: "kafka", config: {}, credentialRef: "x" } },
      }),
    });
    await sync();
    const errors = await h.db.indexError.findMany({ where: { bindingId: "binding" } });
    expect(errors.map((e) => [e.path, e.message])).toContainEqual([`${ROOT}/.config/connections.yaml`, "GitOps repository binding is reserved for the GitOps repository connection"]);
    expect(await h.db.deploymentConnection.findUniqueOrThrow({ where: { id: system.connectionId } })).toMatchObject({ method: "git", credentials: "sealed" });
    expect(await h.db.deploymentConnection.findUniqueOrThrow({ where: { tenantId_name: { tenantId: "tenant", name: "kafka-prod" } } })).toMatchObject({ active: true });
  });

  it("deleting a product's workflow.yaml resets its settings to the tenant defaults", async () => {
    repo.commit(allFiles());
    await sync();
    const system = await appMade();
    repo.commit({ [`${PRODUCT}/.config/workflow.yaml`]: null });
    await sync();
    expect((await binding()).lastSyncStatus).toBe("SYNCED");
    const settings = await h.db.productGitSettings.findUniqueOrThrow({ where: { productId: "product" } });
    expect(settings.stages).toEqual([
      { name: "development", branch: "main" },
      { name: "staging", branch: "staging" },
      { name: "production", branch: "production" },
    ]);
    expect(settings).toMatchObject({ targets: [], workflowId: system.id, repositoryUrl: null, branch: null });
    expect(await h.db.deploymentWorkflow.findMany({ where: { productId: "product", system: false } })).toEqual([]);
  });

  it("a tenant binding leaves the products of a product binding alone", async () => {
    await h.db.tenantGitBinding.create({
      data: { id: "product-binding", tenantId: "tenant", productId: "product", repositoryUrl: "https://github.com/owner/other", installationId: "1", branch: "main", basePath: "other", createdBy: "author", nextSyncAt: new Date(Date.now() + 3600000) },
    });
    repo.commit(allFiles());
    await sync();
    expect(await h.db.deploymentWorkflow.findMany({ where: { productId: "product" } })).toEqual([]);
    expect(await h.db.productGitSettings.findUnique({ where: { productId: "product" } })).toBeNull();
    await projectionTransaction(h.db, async (tx) => {
      const connection = await tx.deploymentConnection.findFirstOrThrow({ where: { tenantId: "tenant", name: "kafka-prod" } });
      await tx.deploymentWorkflow.create({ data: { tenantId: "tenant", productId: "product", connectionId: connection.id, name: "owned", format: "asyncapi", supportedTargets: [], environment: "development", settings: {}, createdBy: "author" } });
    });
    repo.commit({ [`${PRODUCT}/.config/workflow.yaml`]: null });
    await sync(true);
    expect((await h.db.deploymentWorkflow.findMany({ where: { productId: "product" } })).map((w) => w.name)).toEqual(["owned"]);
  });

  it("a workflow.yaml without workflow: keeps the product's system workflow; connections and webhooks may omit their refs", async () => {
    await projectionTransaction(h.db, async (tx) => {
      const c = await tx.deploymentConnection.create({ data: { id: "sys-c", tenantId: "tenant", name: "GitOps repository x", method: "git", config: {}, system: true, createdBy: "author" } });
      await tx.deploymentWorkflow.create({ data: { id: "sys-w", tenantId: "tenant", productId: "product", name: "GitOps same repository", connectionId: c.id, format: "git", supportedTargets: ["git"], environment: "development", settings: {}, system: true, createdBy: "author" } });
    });
    repo.commit({
      ...hierarchy(),
      [`${ROOT}/.config/connections.yaml`]: config("Connections", { connections: { bare: { method: "kafka", config: { bootstrap: "b:1" } } } }),
      [`${ROOT}/.config/webhooks.yaml`]: config("Webhooks", { webhooks: { plain: { url: "https://example.test/h", events: [], active: true } } }),
      [`${PRODUCT}/.config/workflow.yaml`]: config("ProductWorkflow", { stages: [{ name: "development", branch: "main" }], targets: [] }),
    });
    await sync(true);
    expect((await binding()).lastSyncStatus).toBe("SYNCED");
    expect((await h.db.productGitSettings.findUniqueOrThrow({ where: { productId: "product" } })).workflowId).toBe("sys-w");
    expect(await h.db.deploymentConnection.findUniqueOrThrow({ where: { tenantId_name: { tenantId: "tenant", name: "bare" } } })).toMatchObject({ credentialRef: null, credentials: null, active: true });
    expect(await h.db.webhookEndpoint.findFirstOrThrow({ where: { tenantId: "tenant", name: "plain" } })).toMatchObject({ secretRef: null, secret: null });
    expect(((await binding()).lastError ?? "")).not.toContain("is not set");
  });

  it("a codeowners change in the product level file updates the settings owners on every sync", async () => {
    repo.commit({ ...allFiles(), [`${PRODUCT}/accounts.product.yaml`]: `${level("Product", "product")}codeowners:\n  - "@alice"\n` });
    await sync();
    expect((await h.db.productGitSettings.findUniqueOrThrow({ where: { productId: "product" } })).owners).toEqual(["@alice"]);
    repo.commit({ [`${PRODUCT}/accounts.product.yaml`]: `${level("Product", "product")}codeowners:\n  - "@bob"\n  - "@carol"\n` });
    await sync();
    expect((await h.db.productGitSettings.findUniqueOrThrow({ where: { productId: "product" } })).owners).toEqual(["@bob", "@carol"]);
  });

  it("one sync that adds a tier in governance.yaml and sets a product's tier links it", async () => {
    repo.commit({
      ...hierarchy(),
      [`${ROOT}/.config/governance.yaml`]: config("Governance", { tiers: { PLATINUM: { ...colors, sortOrder: 1 } } }),
      [`${PRODUCT}/accounts.product.yaml`]: `${level("Product", "product")}tier: PLATINUM\n`,
    });
    await sync();
    expect((await binding()).lastSyncStatus).toBe("SYNCED");
    const tier = await h.db.productTier.findFirstOrThrow({ where: { tenantId: "tenant", name: "PLATINUM" } });
    expect((await h.db.product.findUniqueOrThrow({ where: { id: "product" } })).tierId).toBe(tier.id);
  });

  describe("a tenant indexed before configuration lived in Git", () => {
    const seed = () =>
      projectionTransaction(h.db, async (tx) => {
        await tx.tenant.update({ where: { id: "tenant" }, data: { deploymentEnvironments: ["qa"] } });
        await tx.fieldDictionaryEntry.create({ data: { tenantId: "tenant", name: "legacy", aliases: [], type: "string", description: "", attributes: {} } });
        await tx.webhookEndpoint.create({ data: { tenantId: "tenant", name: "old", url: "https://example.test/h", events: [], secret: "s", active: true } });
      });

    it("keeps its configuration rows while no config file has ever been indexed", async () => {
      await seed();
      repo.commit(hierarchy());
      await sync();
      const row = await binding();
      expect(row.lastSyncStatus).toBe("SYNCED");
      expect(row.lastError).toContain("Configuration has not been exported to Git yet");
      expect((await h.db.tenant.findUniqueOrThrow({ where: { id: "tenant" } })).deploymentEnvironments).toEqual(["qa"]);
      expect(await h.db.fieldDictionaryEntry.count({ where: { tenantId: "tenant", name: "legacy" } })).toBe(1);
      expect(await h.db.webhookEndpoint.count({ where: { tenantId: "tenant", name: "old" } })).toBe(1);
    });

    it("applies the files, and a later removal resets, once any config file was indexed", async () => {
      await seed();
      repo.commit({ ...hierarchy(), [`${ROOT}/.config/dictionary.yaml`]: files.dictionary, [`${ROOT}/.config/governance.yaml`]: files.governance });
      await sync();
      expect((await binding()).lastError ?? "").not.toContain("has not been exported");
      expect((await h.db.tenant.findUniqueOrThrow({ where: { id: "tenant" } })).deploymentEnvironments).toEqual(["development", "staging", "production"]);
      expect(await h.db.fieldDictionaryEntry.count({ where: { tenantId: "tenant", name: "legacy" } })).toBe(0);
      repo.commit({ [`${ROOT}/.config/dictionary.yaml`]: null, [`${ROOT}/.config/governance.yaml`]: null });
      await sync();
      expect(await h.db.fieldDictionaryEntry.count({ where: { tenantId: "tenant" } })).toBe(0);
    });
  });
});
