import { beforeAll, afterAll, afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPGlite } from "@/lib/pglite-adapter";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";
import { blobHash } from "@/lib/gitops/canonical";
import { sealSecret, openSecret } from "@/lib/crypto/secret-box";
import { readSourceFiles } from "@/lib/gitops/source-files";
import { parseConfigFile, type ConfigFile } from "@/lib/gitops/config-files";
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
import { exportTenantConfiguration } from "@/services/gitops/config-export";

const BASE = "storage/contracts";
const ROOT = `${BASE}/tenant`;
const PRODUCT = `${ROOT}/identity/accounts`;
const level = (kind: string, id: string) => `version: 1.0.0\nkind: ${kind}\nid: ${id}\n`;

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
const colors = { displayColor: "#111111", bgColor: "#eeeeee", textColor: "#000000" };
const exportNow = () => h.db.$transaction((tx) => exportTenantConfiguration(tx, "tenant", BASE));
const names = async () => (await exportNow()).files.map((f) => f.path.replace(`${BASE}/`, "")).sort();
const w = <T>(fn: (tx: Parameters<Parameters<typeof projectionTransaction>[1]>[0]) => Promise<T>) => projectionTransaction(h.db, fn);

async function seed() {
  const stages = [{ name: "development", branch: "main" }];
  await w(async (tx) => {
    await tx.tenant.update({
      where: { id: "tenant" },
      data: {
        deploymentEnvironments: ["development", "qa", "production"],
        deploymentEnvironmentDetails: { qa: { description: "quality" } },
        deploymentTargetMethods: { asyncapi: ["kafka"] },
        schemaPolicy: { requireOwner: true },
        eventAuthoring: { template: "basic" },
      },
    });
    await tx.tenantGitBinding.update({ where: { id: "binding" }, data: { workflowDefaults: { environment: "qa" } } });
    const sealed = sealSecret(JSON.stringify({ authType: "bearer", token: "tok-123" }), "DeploymentConnection.credentials");
    await tx.deploymentConnection.create({ data: { id: "c1", tenantId: "tenant", name: "Kafka Prod", method: "kafka", config: { bootstrap: "k:9092" }, credentials: sealed, createdBy: "author" } });
    await tx.deploymentConnection.create({ data: { id: "c2", tenantId: "tenant", name: "Bare", method: "kafka", config: { bootstrap: "b:9092" }, createdBy: "author" } });
    await tx.deploymentWorkflow.create({ data: { id: "w3", tenantId: "tenant", name: "bare-publish", connectionId: "c2", format: "asyncapi", supportedTargets: ["asyncapi"], environment: "production", settings: {}, createdBy: "author" } });
    await tx.deploymentConnection.create({ data: { id: "c-sys", tenantId: "tenant", name: "GitOps repository x", method: "git", config: { url: "https://github.com/o/r" }, credentials: sealed, system: true, createdBy: "author" } });
    await tx.deploymentWorkflow.create({ data: { id: "w1", tenantId: "tenant", name: "publish", connectionId: "c1", format: "asyncapi", supportedTargets: ["asyncapi", "avro"], environment: "production", settings: { retries: 3 }, isDefault: true, createdBy: "author" } });
    await tx.deploymentWorkflow.create({ data: { id: "w2", tenantId: "tenant", productId: "product", name: "local", connectionId: "c1", format: "asyncapi", supportedTargets: ["asyncapi"], environment: "development", settings: {}, createdBy: "author" } });
    await tx.deploymentWorkflow.create({ data: { id: "w-sys", tenantId: "tenant", productId: "product", name: "GitOps · same repository", connectionId: "c-sys", format: "git", supportedTargets: ["git"], environment: "development", settings: {}, system: true, createdBy: "author" } });
    await tx.productGitSettings.create({ data: { productId: "product", tenantId: "tenant", bindingId: "binding", stages, targets: [], workflowId: "w-sys" } });
    await tx.productTier.create({ data: { id: "t1", tenantId: "tenant", name: "GOLD", ...colors, sortOrder: 1 } });
    await tx.classificationLevel.create({ data: { id: "k1", tenantId: "tenant", name: "RESTRICTED", ...colors, classNumber: 2 } });
    await tx.metadataAttributeCounter.create({ data: { tenantId: "tenant", nextProtobufOption: 50003 } });
    await tx.metadataAttributeDefinition.create({ data: { id: "a1", tenantId: "tenant", key: "x-owner", label: "Owner", valueSchema: { type: "string" }, targets: ["field"], protobufOptionNumber: 50001 } });
    await tx.fieldDictionaryEntry.create({ data: { id: "d1", tenantId: "tenant", name: "customer_id", aliases: ["cust"], type: "string", classification: "RESTRICTED" } });
    await tx.webhookEndpoint.create({ data: { id: "h1", tenantId: "tenant", url: "https://hooks.example.test/in", events: ["event.published"], secret: sealSecret("whsec", "WebhookEndpoint.secret"), name: null } });
    await tx.webhookEndpoint.create({ data: { id: "h3", tenantId: "tenant", url: "https://plain.example.test/hook", events: [], name: "plain", createdAt: new Date(1) } });
    await tx.webhookEndpoint.create({ data: { id: "h2", tenantId: "tenant", url: "https://hooks.example.test/other", events: [], secret: sealSecret("two", "WebhookEndpoint.secret"), name: "notify", createdAt: new Date(0) } });
  });
}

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
      () => tx.tenantSecret.deleteMany(),
      () => tx.webhookEndpoint.deleteMany(),
      () => tx.metadataAttributeDefinition.deleteMany(),
      () => tx.metadataAttributeCounter.deleteMany(),
      () => tx.fieldDictionaryEntry.deleteMany(),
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

describe("bootstrap configuration export on PGlite", () => {
  beforeEach(() => {
    vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 9).toString("base64"));
  });

  it("exports only non-default kinds, plus a workflow.yaml for every product with settings", async () => {
    expect(await names()).toEqual([]);
    await w((tx) => tx.productGitSettings.create({ data: { productId: "product", tenantId: "tenant", bindingId: "binding", stages: [{ name: "development", branch: "main" }], targets: [] } }));
    expect(await names()).toEqual([`${ROOT.replace(`${BASE}/`, "")}/identity/accounts/.config/workflow.yaml`]);
    await w((tx) => tx.tenant.update({ where: { id: "tenant" }, data: { deploymentEnvironments: ["development", "staging", "production", "qa"] } }));
    expect(await names()).toEqual(["tenant/.config/environments.yaml", "tenant/identity/accounts/.config/workflow.yaml"]);
  });

  it("moves connection and webhook credentials into the secret list and writes only references", async () => {
    await seed();
    const out = await exportNow();
    expect(out.secrets).toEqual([
      { name: "kafka-prod", value: JSON.stringify({ authType: "bearer", token: "tok-123" }) },
      { name: "webhook-notify", value: "two" },
      { name: "webhook-hooks-example-test", value: "whsec" },
    ]);
    const text = out.files.map((f) => f.content).join("\n");
    expect(text).toContain("credentialRef: kafka-prod");
    expect(text).toContain("secretRef: webhook-hooks-example-test");
    expect(text).not.toMatch(/tok-123|whsec/);
    expect(out.webhookNames).toEqual([{ id: "h1", name: "hooks-example-test" }]);
    expect(text).not.toContain("GitOps");
  });

  it("export then sync reproduces the same rows with the same ids", async () => {
    await seed();
    const out = await exportNow();
    const rows = async () => ({
      connections: (await h.db.deploymentConnection.findMany({ where: { system: false }, orderBy: { name: "asc" } })).map((r) => [r.id, r.name, r.method, r.config]),
      workflows: (await h.db.deploymentWorkflow.findMany({ where: { system: false }, orderBy: { name: "asc" } })).map((r) => [r.id, r.name, r.productId, r.isDefault, r.environment, r.settings]),
      tenant: await h.db.tenant.findUniqueOrThrow({ where: { id: "tenant" }, select: { deploymentEnvironments: true, deploymentEnvironmentDetails: true, deploymentTargetMethods: true, schemaPolicy: true, eventAuthoring: true } }),
      tiers: (await h.db.productTier.findMany({ where: { tenantId: "tenant" } })).map((r) => [r.id, r.name]),
      classes: (await h.db.classificationLevel.findMany({ where: { tenantId: "tenant" } })).map((r) => [r.id, r.name, r.classNumber]),
      attributes: (await h.db.metadataAttributeDefinition.findMany({ where: { tenantId: "tenant" } })).map((r) => [r.id, r.key, r.protobufOptionNumber]),
      dictionary: (await h.db.fieldDictionaryEntry.findMany({ where: { tenantId: "tenant" } })).map((r) => [r.id, r.name, r.aliases]),
      webhooks: (await h.db.webhookEndpoint.findMany({ where: { tenantId: "tenant" }, orderBy: { id: "asc" } })).map((r) => [r.id, r.url, r.events, r.active]),
    });
    const before = await rows();
    for (const s of out.secrets) await h.db.tenantSecret.create({ data: { tenantId: "tenant", name: s.name, value: sealSecret(s.value, "TenantSecret.value"), updatedBy: "author" } });
    await w(async (tx) => {
      for (const n of out.webhookNames) await tx.webhookEndpoint.update({ where: { id: n.id }, data: { name: n.name } });
    });
    const flat = new Map<string, string>(Object.entries(hierarchy()));
    for (const f of out.files) flat.set(f.path, f.content);
    repo.commit(Object.fromEntries(flat));
    await sync(true);
    expect((await binding()).lastSyncStatus).toBe("SYNCED");
    expect(await rows()).toEqual(before);
    const connection = await h.db.deploymentConnection.findUniqueOrThrow({ where: { id: "c1" } });
    expect(connection).toMatchObject({ credentials: null, credentialRef: "kafka-prod" });
    expect(await h.db.deploymentConnection.findUniqueOrThrow({ where: { id: "c-sys" } })).toMatchObject({ system: true });
    // Rows without a stored value survive with the same ids and no ref.
    expect(await h.db.deploymentConnection.findUniqueOrThrow({ where: { id: "c2" } })).toMatchObject({ credentialRef: null, credentials: null, active: true });
    expect(await h.db.deploymentWorkflow.findUniqueOrThrow({ where: { id: "w3" } })).toMatchObject({ connectionId: "c2", active: true });
    expect(await h.db.webhookEndpoint.findUniqueOrThrow({ where: { id: "h3" } })).toMatchObject({ name: "plain", secretRef: null, secret: null });
    const settings = await h.db.productGitSettings.findUniqueOrThrow({ where: { productId: "product" } });
    expect(settings.stages).toEqual([{ name: "development", branch: "main" }]);
    // The product keeps the app's own system workflow although the file does not name it.
    expect(settings.workflowId).toBe("w-sys");
    const secret = await h.db.tenantSecret.findUniqueOrThrow({ where: { tenantId_name: { tenantId: "tenant", name: "kafka-prod" } } });
    expect(openSecret(secret.value, "TenantSecret.value")).toContain("tok-123");
    expect(await h.db.webhookEndpoint.findUniqueOrThrow({ where: { id: "h1" } })).toMatchObject({ secret: null, secretRef: "webhook-hooks-example-test", name: "hooks-example-test" });
  });

  it("a partial repository override is exported with the rest taken from the root binding", async () => {
    await w((tx) => tx.productGitSettings.create({ data: { productId: "product", tenantId: "tenant", bindingId: "binding", stages: [{ name: "development", branch: "main" }], targets: [], branch: "release" } }));
    const file = (await exportNow()).files.find((f) => f.path.endsWith("workflow.yaml"))!;
    const parsed = parseConfigFile(BASE, file.path, file.content) as ConfigFile<"ProductWorkflow">;
    expect(parsed.body.repository).toEqual({ url: "https://github.com/owner/repo", installationId: "1", branch: "release", basePath: BASE });
  });

  it("a repeated export reuses the secret names it stored before", async () => {
    await seed();
    const first = await exportNow();
    for (const s of first.secrets) await h.db.tenantSecret.create({ data: { tenantId: "tenant", name: s.name, value: sealSecret(s.value, "TenantSecret.value"), updatedBy: "author" } });
    expect((await exportNow()).secrets.map((s) => s.name)).toEqual(first.secrets.map((s) => s.name));
  });

  it("the exported files pass the repository validation", async () => {
    await seed();
    const out = await exportNow();
    const parsed = readSourceFiles(BASE, [...Object.entries(hierarchy()).map(([path, content]) => ({ path, content })), ...out.files]);
    expect(parsed.errors).toEqual([]);
  });
});
