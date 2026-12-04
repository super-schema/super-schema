import { beforeAll, afterAll, beforeEach, describe, it, expect, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPGlite } from "@/lib/pglite-adapter";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";
import { blobHash, validateDocument } from "@/lib/gitops/canonical";
import { serializeConfigFile } from "@/lib/gitops/config-files";
import type { GitProvider, CommitInput } from "@/lib/gitops/provider";
import type { ServiceContext } from "@/types/service-context";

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
import { GitContentStore } from "@/services/gitops/content-store";
import { openConfigDraft, saveConfigDraft, saveLevelDraft } from "@/services/gitops/config-drafts";
import { draftFirstGovernance } from "@/services/governance/settings-in-git";
import { getTenantDeploymentConfiguration } from "@/services/deployment-workflow.service";
import { createMetadataAttribute, deleteMetadataAttribute, listMetadataAttributes, updateMetadataAttribute } from "@/services/metadata-attribute.service";
import { saveTenantDeploymentConnection, saveTenantDeploymentWorkflow } from "@/services/deployment-workflow.service";
import { createFieldDictionaryEntry, listFieldDictionaryPage, updateFieldDictionaryEntry, deleteFieldDictionaryEntry } from "@/services/field-dictionary.service";
import { createEndpoint } from "@/services/webhook.service";
import { updateTenantSchemaPolicy } from "@/services/tenant-details.service";
import { readConfigBody } from "@/services/gitops/config-drafts";
import { loadTenantDetails } from "@/services/tenant-details.service";
import { synchronizeBinding } from "@/services/gitops/sync";
import { getGitOpsWorkspace } from "@/services/gitops/workspace";

const BASE = "storage/contracts";
const ROOT = `${BASE}/tenant`;
const PRODUCT_FILE = `${ROOT}/identity/accounts/accounts.product.yaml`;
const CONNECTIONS = `${ROOT}/.config/connections.yaml`;
const level = (kind: string, id: string) => `version: 1.0.0\nkind: ${kind}\nid: ${id}\n`;
const connections = (name = "kafka-prod") =>
  serializeConfigFile({ kind: "Connections", body: { connections: { [name]: { method: "kafka", config: { bootstrap: "kafka:9092" }, credentialRef: name } } } });

class Repository {
  heads = new Map([["main", "c0"]]);
  commits = new Map<string, Map<string, string>>([["c0", new Map()]]);
  prs = new Map<number, { branch: string; base: string; sha: string }>();
  last?: CommitInput;
  seed(files: Record<string, string>) {
    const tree = new Map(this.commits.get(this.heads.get("main")!)!);
    for (const [p, c] of Object.entries(files)) tree.set(p, c);
    const sha = `seed-${this.commits.size}`;
    this.commits.set(sha, tree);
    this.heads.set("main", sha);
  }
  async base(branch: string) {
    return this.heads.get(branch)!;
  }
  async readFiles(sha: string, select: (p: string) => boolean) {
    return [...this.commits.get(sha)!].filter(([p]) => select(p)).map(([path, content]) => ({ path, content, sha: blobHash(content) }));
  }
  async commit(input: CommitInput) {
    this.last = input;
    const files = new Map(this.commits.get(input.expectedHead ?? input.baseSha)!);
    for (const f of input.files) if (f.content === null) files.delete(f.path); else files.set(f.path, f.content);
    const sha = `commit-${this.commits.size}`;
    const number = this.prs.size + 1;
    this.commits.set(sha, files);
    this.prs.set(number, { branch: input.branch, base: input.baseBranch, sha });
    return { sha, prNumber: number, prUrl: `https://github.com/owner/repo/pull/${number}` };
  }
  merge(number: number) {
    this.heads.set("main", this.prs.get(number)!.sha);
  }
  async pullRequest(number: number) {
    return { number, headSha: this.prs.get(number)!.sha };
  }
}
let pg: PGlite, repo: Repository, store: GitContentStore;
const ctx = (role = "ADMIN", userId = "author"): ServiceContext => ({
  userId,
  userRole: "VIEWER",
  tenantId: "tenant",
  prisma: h.db,
  assignments: [{ role: role as "ADMIN", scope: { kind: "TENANT", tenantId: "tenant" } }],
});
const sync = () => synchronizeBinding("binding", async () => repo as unknown as GitProvider, true);

beforeAll(async () => {
  pg = new PGlite();
  await applyPgliteMigrations(pg);
  h.db = new PrismaClient({ adapter: new PrismaPGlite(pg) });
}, 120000);
afterAll(async () => {
  await h.db?.$disconnect();
  await pg?.close();
});
beforeEach(async () => {
  await projectionTransaction(h.db, async (tx) => {
    for (const remove of [
      () => tx.gitOpsJob.deleteMany(),
      () => tx.indexError.deleteMany(),
      () => tx.gitConfigDocument.deleteMany(),
      () => tx.gitCanonicalDocument.deleteMany(),
      () => tx.changeSetItem.deleteMany(),
      () => tx.changeSet.deleteMany(),
      () => tx.productGitSettings.deleteMany(),
      () => tx.deploymentWorkflow.deleteMany(),
      () => tx.deploymentConnection.deleteMany(),
      () => tx.tenantGitBinding.deleteMany(),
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
  repo = new Repository();
  repo.seed({
    [`${ROOT}/tenant.tenant.yaml`]: level("Tenant", "tenant"),
    [`${ROOT}/identity/identity.domain.yaml`]: level("Domain", "domain"),
    [PRODUCT_FILE]: level("Product", "product"),
    [CONNECTIONS]: connections(),
  });
  await sync();
  store = new GitContentStore(async () => repo as unknown as GitProvider);
}, 30000);

describe("tenant-scoped configuration drafts", () => {
  it("saving a connection opens a tenant draft", async () => {
    const body = { connections: { "kafka-prod": { method: "kafka", config: { bootstrap: "kafka:9093" }, credentialRef: "kafka-prod" } } };
    const cs = await saveConfigDraft({ tenantId: "tenant", kind: "Connections", body }, ctx());
    expect(cs.scope).toBe("TENANT");
    expect(cs.productId).toBeNull();
    const [item] = await h.db.changeSetItem.findMany({ where: { changeSetId: cs.id } });
    const row = await h.db.gitConfigDocument.findFirstOrThrow({ where: { path: CONNECTIONS } });
    expect(item).toMatchObject({ path: CONNECTIONS, objectKind: "Config:Connections", objectId: "tenant", baseBlobSha: row.blobSha });
    expect(item.contentOverride).toBe(serializeConfigFile({ kind: "Connections", body: body as never }));
    const again = await saveConfigDraft({ tenantId: "tenant", kind: "Connections", body }, ctx());
    expect(again.id).toBe(cs.id);
  });

  it("rejects an invalid config body when saving", async () => {
    await expect(saveConfigDraft({ tenantId: "tenant", kind: "Connections", body: { connections: { x: { method: "kafka" } } } }, ctx())).rejects.toThrow();
  });

  it("submit opens a PR containing the config file", async () => {
    const body = { connections: { "kafka-prod": { method: "kafka", config: { bootstrap: "kafka:9093" }, credentialRef: "kafka-prod" } } };
    const cs = await saveConfigDraft({ tenantId: "tenant", kind: "Connections", body }, ctx());
    const done = await store.submit(cs.id, "Configuration: Tenant", "", ctx());
    expect(done.state).toBe("IN_REVIEW");
    expect(repo.last!.branch).toBe(`ss/tenant-tenant/${cs.id}`);
    expect(repo.last!.files).toEqual([{ path: CONNECTIONS, content: serializeConfigFile({ kind: "Connections", body: body as never }) }]);
  });

  it("a null body deletes the file", async () => {
    const cs = await saveConfigDraft({ tenantId: "tenant", kind: "Connections", body: null }, ctx());
    await store.submit(cs.id, "Remove connections", "", ctx());
    expect(repo.last!.files).toEqual([{ path: CONNECTIONS, content: null }]);
  });

  it("submit rejects an invalid cross-reference", async () => {
    const cs = await saveConfigDraft(
      { tenantId: "tenant", kind: "Workflows", body: { workflows: { publish: { connection: "missing", environment: "production", targets: ["asyncapi"], settings: {} } } } },
      ctx(),
    );
    await expect(store.submit(cs.id, "Workflows", "", ctx())).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringContaining("uses unknown connection") });
    expect(repo.prs.size).toBe(0);
  });

  it("a product workflow draft is a product change set", async () => {
    const cs = await saveConfigDraft(
      { tenantId: "tenant", productId: "product", kind: "ProductWorkflow", body: { stages: [{ name: "development", branch: "main" }], targets: [], workflows: {} } },
      ctx(),
    );
    expect(cs).toMatchObject({ scope: "PRODUCT", productId: "product" });
    const [item] = await h.db.changeSetItem.findMany({ where: { changeSetId: cs.id } });
    expect(item.path).toBe(`${ROOT}/identity/accounts/.config/workflow.yaml`);
    expect(item.baseBlobSha).toBeNull();
  });

  it("tenant and product drafts on the same file conflict", async () => {
    const row = await h.db.gitCanonicalDocument.findFirstOrThrow({ where: { kind: "Product" } });
    const doc = validateDocument(row.document);
    const edited = (description: string) => ({ ...doc, spec: { ...doc.spec, record: { ...doc.spec.record, description } } });
    const productDraft = await saveLevelDraft(edited("from product") as never, ctx());
    const tenantDraft = await saveLevelDraft(edited("from tenant") as never, ctx(), { scope: "TENANT" });
    expect(tenantDraft).toMatchObject({ scope: "TENANT", productId: null });
    const first = await store.submit(productDraft.id, "Product edit", "", ctx());
    repo.merge(first.prNumber!);
    await expect(store.submit(tenantDraft.id, "Tenant edit", "", ctx())).rejects.toMatchObject({ code: "OUT_OF_DATE" });
  });

  it("a draft begun on an older file cannot be re-saved over what the repository has now, until it is refreshed", async () => {
    const DICTIONARY = `${ROOT}/.config/dictionary.yaml`;
    const entries = (names: string[]) => ({ entries: Object.fromEntries(names.map((n) => [n, { type: "string" }])) });
    const dictionary = (names: string[]) => serializeConfigFile({ kind: "Dictionary", body: entries(names) });
    repo.seed({ [DICTIONARY]: dictionary(["a"]) });
    await sync();
    const cs = await saveConfigDraft({ tenantId: "tenant", kind: "Dictionary", body: entries(["a", "alice"]) }, ctx());
    // Bob's change merges and is indexed.
    repo.seed({ [DICTIONARY]: dictionary(["a", "bob"]) });
    await sync();
    await expect(saveConfigDraft({ tenantId: "tenant", kind: "Dictionary", body: entries(["a", "alice", "more"]) }, ctx())).rejects.toMatchObject({
      code: "OUT_OF_DATE",
      message: "This file changed in Git since you started this draft; refresh the draft first",
    });
    const item = await h.db.changeSetItem.findFirstOrThrow({ where: { changeSetId: cs.id, objectKind: "Config:Dictionary" } });
    expect(item.baseBlobSha).toBe(blobHash(dictionary(["a"])));
    // Refresh merges Alice's entry onto Bob's file, after which saving works again.
    expect(await store.refresh(cs.id, ctx())).toEqual({ conflicts: 0 });
    expect(Object.keys((await readConfigBody({ tenantId: "tenant" }, "Dictionary", ctx()))!.entries).sort()).toEqual(["a", "alice", "bob"]);
    await saveConfigDraft({ tenantId: "tenant", kind: "Dictionary", body: entries(["a", "alice", "bob", "more"]) }, ctx());
  });

  it("a save from a read older than the change set is refused as a conflict", async () => {
    const cs = await saveConfigDraft({ tenantId: "tenant", kind: "Connections", body: { connections: {} } }, ctx());
    await expect(saveConfigDraft({ tenantId: "tenant", kind: "Connections", body: { connections: {} }, revision: cs.revision - 1 }, ctx())).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("a level file draft is refused once the file changed in the repository", async () => {
    const row = await h.db.gitCanonicalDocument.findFirstOrThrow({ where: { kind: "Domain" } });
    const doc = validateDocument(row.document);
    const edit = (description: string) => ({ ...doc, spec: { ...doc.spec, record: { ...doc.spec.record, description } } }) as never;
    await saveLevelDraft(edit("alice"), ctx());
    repo.seed({ [`${ROOT}/identity/identity.domain.yaml`]: `${level("Domain", "domain")}description: bob\n` });
    await sync();
    await expect(saveLevelDraft(edit("alice again"), ctx())).rejects.toMatchObject({ code: "OUT_OF_DATE" });
  });

  describe("before the initial import is indexed", () => {
    const REFUSAL = "Complete the initial import first; configuration changes open pull requests once the repository is indexed";
    beforeEach(async () => {
      vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 4).toString("base64"));
      await h.db.tenantGitBinding.update({ where: { id: "binding" }, data: { indexedSha: null } });
    });
    /** A refusal is a thrown GitOpsError or a failed Result carrying the same message; either way nothing is staged. */
    const refused = async (run: () => Promise<unknown>) => {
      const outcome = await run().then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      const message = "error" in outcome ? (outcome.error as Error).message : (outcome.value as { success?: boolean; error?: { message?: string } }).error?.message;
      expect(message).toBe(REFUSAL);
      expect(await h.db.changeSetItem.count()).toBe(0);
    };

    it("refuses a connection (and stores no secret for it)", async () => {
      await refused(() => saveTenantDeploymentConnection("tenant", { name: "fresh", method: "http", config: { url: "https://fresh.example" }, credentials: { authType: "bearer", token: "t" }, active: true }, ctx()));
      expect(await h.db.tenantSecret.count()).toBe(0);
    });
    it("refuses an attribute", async () => {
      await refused(() => createMetadataAttribute("tenant", { key: "x-owner", label: "Owner", valueSchema: { type: "string" }, targets: ["field"] }, ctx()));
    });
    it("refuses a dictionary entry", async () => {
      await refused(() => createFieldDictionaryEntry("tenant", { name: "customer_id", type: "string" }, ctx()));
    });
    it("refuses a governance setting", async () => {
      await refused(() => updateTenantSchemaPolicy("tenant", { requireMajorApproval: true }, ctx()));
    });
    it("refuses a webhook (and stores no secret for it)", async () => {
      const admin = { ...ctx(), assignments: [{ role: "ADMIN" as const, scope: { kind: "GLOBAL" as const } }] };
      await refused(() => createEndpoint({ name: "notify", url: "https://example.test/hook", events: ["schema.version.released"], active: true } as never, admin));
      expect(await h.db.tenantSecret.count()).toBe(0);
    });
  });

  it("a non-admin cannot open a tenant draft", async () => {
    await expect(saveConfigDraft({ tenantId: "tenant", kind: "Connections", body: null }, ctx("EDITOR"))).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("the workspace lists the user's open tenant change set", async () => {
    const cs = await saveConfigDraft({ tenantId: "tenant", kind: "Connections", body: null }, ctx());
    const ws = await getGitOpsWorkspace("tenant", "product", ctx());
    expect(ws.changeSets.map((c) => c.id)).toContain(cs.id);
  });

  it("saves Tenant and Domain level documents into the tenant change set", async () => {
    for (const kind of ["Tenant", "Domain"]) {
      const row = await h.db.gitCanonicalDocument.findFirstOrThrow({ where: { kind } });
      const doc = validateDocument(row.document);
      const cs = await saveLevelDraft({ ...doc, spec: { ...doc.spec, record: { ...doc.spec.record, description: `edited ${kind}` } } } as never, ctx());
      expect(cs).toMatchObject({ scope: "TENANT", productId: null });
      const item = await h.db.changeSetItem.findFirstOrThrow({ where: { changeSetId: cs.id, objectKind: kind } });
      expect(item.baseBlobSha).toBe(row.blobSha);
    }
    await expect(saveLevelDraft(validateDocument((await h.db.gitCanonicalDocument.findFirstOrThrow({ where: { kind: "Tenant" } })).document), ctx("EDITOR"))).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("a tenant change set rejects a non-admin and a different author", async () => {
    const cs = await saveConfigDraft({ tenantId: "tenant", kind: "Connections", body: null }, ctx());
    for (const who of [ctx("EDITOR"), ctx("ADMIN", "other")]) {
      const code = who.userId === "other" ? "NOT_FOUND" : "FORBIDDEN";
      await expect(store.submit(cs.id, "t", "", who)).rejects.toMatchObject({ code });
      await expect(store.refresh(cs.id, who)).rejects.toMatchObject({ code });
      await expect(store.discard(cs.id, who)).rejects.toMatchObject({ code });
    }
    expect((await h.db.changeSet.findUniqueOrThrow({ where: { id: cs.id } })).state).toBe("DRAFT");
  });

  it("rejects deleting a file that is not in Git, at save and at submit", async () => {
    await expect(saveConfigDraft({ tenantId: "tenant", kind: "Workflows", body: null }, ctx())).rejects.toThrow("There is no workflows.yaml to delete");
    // A draft that creates the file may be deleted again; the resulting no-op is dropped at submit.
    const body = { workflows: {} };
    await saveConfigDraft({ tenantId: "tenant", kind: "Workflows", body }, ctx());
    const cs = await saveConfigDraft({ tenantId: "tenant", kind: "Workflows", body: null }, ctx());
    await expect(store.submit(cs.id, "t", "", ctx())).rejects.toThrow("The change set has no changes");
    expect(repo.prs.size).toBe(0);
  });

  it("openConfigDraft finds the author's pending change set only, and never creates one", async () => {
    expect(await openConfigDraft({ tenantId: "tenant" }, ctx())).toBeNull();
    expect(await h.db.changeSet.count()).toBe(0);
    const cs = await saveConfigDraft({ tenantId: "tenant", kind: "Governance", body: { schemaPolicy: { requireOwner: true } } }, ctx());
    expect((await openConfigDraft({ tenantId: "tenant" }, ctx()))?.id).toBe(cs.id);
    expect(await openConfigDraft({ tenantId: "tenant" }, ctx("ADMIN", "other"))).toBeNull();
  });

  it("the governance form value is the author's draft, not the stored row", async () => {
    await saveConfigDraft({ tenantId: "tenant", kind: "Governance", body: { schemaPolicy: { requireOwner: true } } }, ctx());
    expect((await draftFirstGovernance("tenant", ctx()))?.schemaPolicy).toEqual({ requireOwner: true });
    expect(await draftFirstGovernance("tenant", ctx("ADMIN", "other"))).toBeUndefined();
    expect((await h.db.tenant.findUniqueOrThrow({ where: { id: "tenant" } })).schemaPolicy).toEqual({});
  });

  it("the connections screen shows the author's open draft of connections.yaml and nobody else's", async () => {
    // The screens parse the connection config: give the projected row a config of the shape they read.
    await projectionTransaction(h.db, (tx) => tx.deploymentConnection.updateMany({ where: { tenantId: "tenant" }, data: { config: { url: "https://kafka.example" } } }));
    const body = { connections: { "kafka-prod": { method: "kafka", config: { url: "https://kafka.example" }, credentialRef: "kafka-prod" }, "kafka-new": { method: "kafka", config: { url: "https://new.example" }, credentialRef: "kafka-new" } } };
    const stored = await h.db.deploymentConnection.findUniqueOrThrow({ where: { tenantId_name: { tenantId: "tenant", name: "kafka-prod" } } });
    const names = async (who = ctx()) => {
      const config = await getTenantDeploymentConfiguration("tenant", who);
      if ("error" in config) throw new Error(String(config.error));
      return config.connections.map((c) => [c.name, c.id]);
    };
    expect(await names()).toEqual([["kafka-prod", stored.id]]);
    await saveConfigDraft({ tenantId: "tenant", kind: "Connections", body }, ctx());
    expect(await names()).toEqual([["kafka-new", "draft:kafka-new"], ["kafka-prod", stored.id]]);
    expect(await names(ctx("ADMIN", "other"))).toEqual([["kafka-prod", stored.id]]);
    expect(await h.db.deploymentConnection.count({ where: { tenantId: "tenant" } })).toBe(1);
  });

  it("the attributes screen shows the author's open draft of attributes.yaml", async () => {
    const body = { attributes: { "x-owner": { label: "Owner", valueSchema: { type: "string" }, targets: ["field"], protobufOptionNumber: 50000 } }, reserved: [] };
    await saveConfigDraft({ tenantId: "tenant", kind: "Attributes", body }, ctx());
    const shown = await listMetadataAttributes("tenant", undefined, undefined, ctx());
    expect(shown.success && shown.data.map((a) => [a.key, a.label, a.protobufOptionNumber])).toEqual([["x-owner", "Owner", 50000]]);
    const other = await listMetadataAttributes("tenant", undefined, undefined, ctx("ADMIN", "other"));
    expect(other.success && other.data).toEqual([]);
  });

  it("the tenant details form shows the author's open draft of the tenant level file", async () => {
    const doc = validateDocument((await h.db.gitCanonicalDocument.findFirstOrThrow({ where: { kind: "Tenant" } })).document);
    await saveLevelDraft({ ...doc, spec: { ...doc.spec, record: { ...doc.spec.record, name: "Renamed", description: "Drafted description" } } } as never, ctx());
    const mine = await loadTenantDetails("tenant", ctx());
    expect(mine.success && [mine.data.name, mine.data.description]).toEqual(["Renamed", "Drafted description"]);
    const theirs = await loadTenantDetails("tenant", ctx("ADMIN", "other"));
    expect(theirs.success && theirs.data.name).toBe("tenant");
  });

  it("a connection, then a workflow on it, can be created and edited through their draft placeholder ids", async () => {
    vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 3).toString("base64"));
    const made = await saveTenantDeploymentConnection("tenant", { name: "fresh", method: "http", config: { url: "https://fresh.example" }, credentials: { authType: "bearer", token: "t" }, active: true }, ctx());
    expect(made).toHaveProperty("draft");
    const workflow = (extra: object) => ({ name: "on-fresh", connectionId: "draft:fresh", supportedTargets: ["asyncapi"], environment: "production", settings: {}, ...extra });
    expect(await saveTenantDeploymentWorkflow("tenant", workflow({}), ctx())).toHaveProperty("draft");
    // Edit both by their placeholder ids: the same draft, no "not found".
    expect(await saveTenantDeploymentWorkflow("tenant", workflow({ id: "draft:on-fresh", environment: "staging" }), ctx())).toHaveProperty("draft");
    expect(await saveTenantDeploymentConnection("tenant", { id: "draft:fresh", name: "fresh", method: "http", config: { url: "https://changed.example" }, active: true }, ctx())).toHaveProperty("draft");
    const connections = await readConfigBody({ tenantId: "tenant" }, "Connections", ctx());
    const workflows = await readConfigBody({ tenantId: "tenant" }, "Workflows", ctx());
    expect(connections?.connections.fresh.config).toMatchObject({ url: "https://changed.example" });
    expect(workflows?.workflows["on-fresh"]).toMatchObject({ connection: "fresh", environment: "staging" });
    expect(await h.db.changeSet.count()).toBe(1);
  });

  it("a draft-only attribute can be edited and deleted by its placeholder id", async () => {
    const body = { attributes: { "x-owner": { label: "Owner", valueSchema: { type: "string" }, targets: ["field"], protobufOptionNumber: 50000 } }, reserved: [] };
    await saveConfigDraft({ tenantId: "tenant", kind: "Attributes", body }, ctx());
    const edited = await updateMetadataAttribute("tenant", "draft:x-owner", { label: "Owner team" }, ctx());
    expect(edited.success).toBe(true);
    expect((await readConfigBody({ tenantId: "tenant" }, "Attributes", ctx()))?.attributes["x-owner"].label).toBe("Owner team");
    expect((await deleteMetadataAttribute("tenant", "draft:x-owner", ctx())).success).toBe(true);
    const after = await readConfigBody({ tenantId: "tenant" }, "Attributes", ctx());
    expect(after?.attributes).toEqual({});
    expect(after?.reserved).toEqual([50000]);
  });

  it("a draft-only dictionary entry can be edited and deleted, and the list pages and searches the draft", async () => {
    const entries = Object.fromEntries(["alpha", "beta", "gamma", "delta", "epsilon"].map((n) => [n, { type: "string", ...(n === "gamma" ? { description: "find me" } : {}) }]));
    await saveConfigDraft({ tenantId: "tenant", kind: "Dictionary", body: { entries } }, ctx());
    const page2 = await listFieldDictionaryPage("tenant", { page: 2, pageSize: 2 }, ctx());
    expect(page2.success && [page2.data.total, page2.data.page, page2.data.items.map((e) => e.name)]).toEqual([5, 2, ["delta", "epsilon"]]);
    const found = await listFieldDictionaryPage("tenant", { q: "FIND" }, ctx());
    expect(found.success && found.data.items.map((e) => e.name)).toEqual(["gamma"]);
    const other = await listFieldDictionaryPage("tenant", {}, ctx("ADMIN", "other"));
    expect(other.success && other.data.total).toBe(0);
    expect((await updateFieldDictionaryEntry("tenant", "draft:alpha", { description: "first" }, ctx())).success).toBe(true);
    expect((await deleteFieldDictionaryEntry("tenant", "draft:beta", ctx())).success).toBe(true);
    const body = await readConfigBody({ tenantId: "tenant" }, "Dictionary", ctx());
    expect(Object.keys(body!.entries).sort()).toEqual(["alpha", "delta", "epsilon", "gamma"]);
    expect(body!.entries.alpha.description).toBe("first");
  });
});
