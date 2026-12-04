import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPGlite } from "@/lib/pglite-adapter";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";
import type { ServiceContext } from "@/types/service-context";
import type { PreparedPlan } from "@/lib/deployments/contracts";
import type { SourceCommit } from "@/lib/deployments/promotion-squash";

// A Git promotion opens one squashed PR into the next environment (spec 2026-12-03-event-deployments-board-design.md §Building the
// squashed content). GitHub is a small in-memory repository; promoteEvent is mocked because its own preconditions have their own tests.
const h = vi.hoisted(() => ({
  db: null as unknown as PrismaClient,
  promote: vi.fn(),
  prs: {} as Record<number, { sha: string; message: string; author: string; date: string }[]>,
  changed: {} as Record<string, SourceCommit["files"]>,
  at: {} as Record<string, Record<string, string>>,
  target: {} as Record<string, string>,
  extra: [] as { path: string; type: string; mode: string }[],
}));
vi.mock("@/lib/db", () => ({ prisma: new Proxy({}, { get(_t, p) { const v = Reflect.get(h.db, p); return typeof v === "function" ? v.bind(h.db) : v; } }) }));
vi.mock("@/lib/deployments/github", async (original) => ({
  ...(await original<typeof import("@/lib/deployments/github")>()),
  GitHubClient: class {
    async pullCommits(n: number) { return h.prs[n] ?? []; }
    async commitFiles(sha: string) { return h.changed[sha] ?? []; }
    async fileAt(sha: string, path: string) { return h.at[sha]?.[path] ?? null; }
    async base(branch: string) { return `base-${branch}`; }
    async branchExists() { return false; }
    async verify() { return { repository: "r", writable: true }; }
    async tree() { return [...Object.keys(h.target).map((path) => ({ path, sha: path, type: "blob", mode: "100644" })), ...h.extra.map((e) => ({ ...e, sha: e.path }))]; }
    async readFiles(_commit: string, select: (path: string) => boolean) { return Object.entries(h.target).filter(([path]) => select(path)).map(([path, content]) => ({ path, content })); }
  },
}));
vi.mock("@/services/events/event-publish.service", async (original) => ({ ...(await original<typeof import("@/services/events/event-publish.service")>()), promoteEvent: h.promote }));
import { compareEnvironments, confirmPromotion, getRunPromotion, listPromotionSources, previewPromotion } from "@/services/deployments/promotion.service";
import { saveDeploymentConnection } from "@/services/deployment-workflow.service";

let pg: PGlite;
const originalKey = process.env.SECRETS_ENCRYPTION_KEY;
const ctx = (): ServiceContext => ({ userId: "actor", userRole: "VIEWER", assignments: [{ role: "ADMIN", scope: { kind: "TENANT", tenantId: "tenant" } }], tenantId: "tenant", prisma: h.db });
const subject = { kind: "event" as const, id: "event", productId: "product" };

beforeAll(async () => {
  process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
  pg = new PGlite();
  await applyPgliteMigrations(pg);
  h.db = new PrismaClient({ adapter: new PrismaPGlite(pg) });
}, 120000);
afterAll(async () => { await h.db?.$disconnect(); await pg?.close(); if (originalKey === undefined) delete process.env.SECRETS_ENCRYPTION_KEY; else process.env.SECRETS_ENCRYPTION_KEY = originalKey; });

const ROOT = "schemas/identity/accounts/orders";
const SNAP = `${ROOT}/1.2.0_snapshot`, REL = `${ROOT}/1.2.0`;
const CONTRACT = `${SNAP}/orders.asyncapi.yaml`, PAYLOAD = `${SNAP}/payload.avsc`, LEVEL = "schemas/identity/accounts/product.yaml";
const bundle = (label: string) => ({ subjectKind: "event", versionLabel: label, entity: { id: "event", name: "Orders", tenant: "t", domain: "identity", product: "accounts", schema: "orders" }, format: "asyncapi", version: 1, sourceEntityVersion: 0, generatedAt: "2026-12-03T00:00:00Z", files: [], primaryFile: "asyncapi.yaml", contentHash: "hash1", referenceEntityIds: [] });
const planOf = (environment: string, label: string, paths: string[], extra: Partial<PreparedPlan> = {}) => ({
  bundle: bundle(label), connectionConfig: { url: "https://github.com/acme/contracts", baseBranch: environment }, settings: { contractVersion: label, title: `Orders: ${label} → ${environment}`, codegen: [{ generator: "java" }], eventContract: false, contractKind: "Topic", change: "create" },
  workflowRevision: 1, environment, validation: [], files: paths.map((path) => ({ path, content: "x" })), fileChanges: paths.map((path) => ({ path, status: "added" })), ...extra,
}) as unknown as PreparedPlan;

let workflowId: string, connectionId: string, versionId: string, nextSequence: number;
beforeEach(async () => {
  h.promote.mockReset(); h.prs = {}; h.changed = {}; h.at = {}; h.target = {}; h.extra = []; nextSequence = 2;
  for (const remove of [() => h.db.environmentDeployment.deleteMany(), () => h.db.deploymentRun.deleteMany(), () => h.db.deploymentWorkflow.deleteMany(), () => h.db.deploymentConnection.deleteMany(), () => h.db.eventSpec.deleteMany(), () => h.db.userRole.deleteMany(), () => h.db.entity.deleteMany(), () => h.db.product.deleteMany(), () => h.db.domain.deleteMany(), () => h.db.tenant.deleteMany()]) await remove();
  await h.db.user.upsert({ where: { id: "actor" }, update: {}, create: { id: "actor", email: "actor@example.test" } });
  await h.db.tenant.create({ data: { id: "tenant", name: "T", slug: "t", deploymentEnvironments: ["development", "staging", "production"], deploymentTargetMethods: { asyncapi: ["git", "http", "registry"] } } });
  await h.db.domain.create({ data: { id: "domain", tenantId: "tenant", name: "Identity", slug: "identity" } });
  await h.db.product.create({ data: { id: "product", domainId: "domain", name: "Accounts", slug: "accounts" } });
  await h.db.entity.create({ data: { id: "root", name: "Account", slug: "root", tenantId: "tenant", domainId: "domain", productId: "product", ownerId: "actor" } });
  await h.db.userRole.create({ data: { userId: "actor", role: "ADMIN", scopeKey: "T:tenant", tenantId: "tenant" } });
  await h.db.eventSpec.create({ data: { id: "event", name: "Orders", tenantId: "tenant", domainId: "domain", productId: "product", document: {} } });
  versionId = (await addVersion(1, 2, "SNAPSHOT", 1)).id;
  connectionId = (await saveDeploymentConnection("root", { name: "Contracts", method: "git", config: { url: "https://github.com/acme/contracts" }, credentials: { authType: "bearer", token: "t" } }, ctx())).id;
  workflowId = (await h.db.deploymentWorkflow.create({ data: { tenantId: "tenant", productId: "product", connectionId, name: "events", format: "asyncapi", supportedTargets: ["asyncapi"], environment: "development", settings: {}, createdBy: "actor" } })).id;
  h.promote.mockImplementation(async () => {
    await h.db.eventSpecVersion.updateMany({ where: { id: versionId }, data: { stage: "RELEASED", releasedAt: new Date() } });
    return { success: true, data: {} };
  });
});

const addVersion = (major: number, minor: number, stage: "SNAPSHOT" | "RELEASED", sequence: number) => h.db.eventSpecVersion.create({ data: { eventSpecId: "event", major, minor, patch: 0, stage, sequence, document: {}, sourceDocument: {}, frozenTraits: [], changeKind: "INITIAL", publishedById: "actor", ...(stage === "RELEASED" ? { releasedAt: new Date(), releasedById: "actor" } : {}) } });
let runs = 0;
/** A delivery of a version to an environment, as the worker leaves it. */
const addRun = (environment: string, label: string, plan: PreparedPlan, data: { prNumber?: number; prState?: string; status?: string; version?: string; at?: number; customBase?: boolean } = {}) =>
  h.db.deploymentRun.create({ data: {
    tenantId: "tenant", eventSpecId: "event", eventSpecVersionId: data.version ?? versionId, workflowId, connectionId, connectionRevision: 1, method: "git", format: "asyncapi", artifactVersion: 1, artifactVersionLabel: label, environment,
    status: data.status ?? "SUCCEEDED", prState: data.prState ?? "merged", snapshot: JSON.parse(JSON.stringify(data.customBase ? { ...plan, customBaseBranch: "feature/x" } : plan)), planHash: "sha256:x", idempotencyKey: `run-${++runs}`,
    receipt: { outcome: "pr-opened", prNumber: data.prNumber ?? 10, ...(data.customBase ? { customBaseBranch: "feature/x" } : {}) }, createdBy: "actor", expiresAt: new Date(Date.now() + 60_000), createdAt: new Date(Date.now() + (data.at ?? 0)),
  } });
const commit = (sha: string, files: SourceCommit["files"], contents: Record<string, string> = {}) => { h.changed[sha] = files; h.at[sha] = contents; return { sha, message: `change ${sha}`, author: "Ann", date: "2026-12-01T00:00:00Z" }; };
const target = (environment: string, selectedCommits: string[]) => ({ workflowId, version: 1, environment, selectedCommits, idempotencyKey: crypto.randomUUID() });

/** The version's first delivery on development: PR 10 with an older commit (contract, payload) and a newer one (payload, a level file, an unowned file). */
async function devDelivery() {
  const c1 = commit("c1", [{ path: CONTRACT, status: "added" }, { path: PAYLOAD, status: "added" }], { [CONTRACT]: "version: 1.2.0_snapshot", [PAYLOAD]: "payload v1" });
  const c2 = commit("c2", [{ path: PAYLOAD, status: "modified" }, { path: LEVEL, status: "modified" }, { path: "README.md", status: "modified" }], { [PAYLOAD]: "payload v2 for 1.2.0_snapshot", [LEVEL]: "level" });
  h.prs[10] = [c1, c2];
  return addRun("development", "1.2.0_snapshot", planOf("development", "1.2.0_snapshot", [CONTRACT, PAYLOAD, LEVEL]), { prNumber: 10 });
}

describe("what goes up", () => {
  it("lists the version's merged dev commits, oldest first, with the release label", async () => {
    await devDelivery();
    const sources = await listPromotionSources(subject, { workflowId, version: 1, environment: "staging" }, ctx());
    expect(sources).toMatchObject({ sourceEnvironment: "development", targetEnvironment: "staging", releasedFrom: "1.2.0_snapshot", releaseLabel: "1.2.0" });
    expect(sources.commits).toEqual([
      { sha: "c1", message: "change c1", author: "Ann", date: "2026-12-01T00:00:00Z", prNumber: 10, files: 2 },
      { sha: "c2", message: "change c2", author: "Ann", date: "2026-12-01T00:00:00Z", prNumber: 10, files: 3 },
    ]);
  });

  it("refuses a source whose PR is still open", async () => {
    await addRun("development", "1.2.0_snapshot", planOf("development", "1.2.0_snapshot", [CONTRACT]), { prState: "open" });
    await expect(listPromotionSources(subject, { workflowId, version: 1, environment: "staging" }, ctx())).rejects.toThrow("v1.2.0_snapshot is not on development yet");
  });

  it("refuses a dead-end source", async () => {
    await addRun("development", "1.2.0_snapshot", planOf("development", "1.2.0_snapshot", [CONTRACT]), { customBase: true });
    await expect(previewPromotion(subject, target("staging", ["c1"]), ctx())).rejects.toThrow("v1.2.0_snapshot is not on development yet");
  });

  it("refuses the first environment, which Publish fills, and a registry workflow", async () => {
    await devDelivery();
    await expect(previewPromotion(subject, target("development", ["c1"]), ctx())).rejects.toThrow(/after the first environment/);
    const registry = await h.db.deploymentConnection.create({ data: { ...(await h.db.deploymentConnection.findUniqueOrThrow({ where: { id: connectionId } })), config: { url: "https://registry.example" }, id: "reg", name: "Registry", method: "registry" } });
    const other = await h.db.deploymentWorkflow.create({ data: { tenantId: "tenant", productId: "product", connectionId: registry.id, name: "registry", format: "asyncapi", supportedTargets: ["asyncapi"], environment: "development", settings: {}, createdBy: "actor" } });
    await expect(previewPromotion(subject, { ...target("staging", ["c1"]), workflowId: other.id }, ctx())).rejects.toThrow("Promotion by squash applies to Git workflows");
  });

  it("refuses a second promotion while one is open on the target, and a target that has the version", async () => {
    await devDelivery();
    const open = await addRun("staging", "1.2.0", planOf("staging", "1.2.0", [REL]), { prState: "open", prNumber: 11 });
    await expect(previewPromotion(subject, target("staging", ["c1"]), ctx())).rejects.toThrow("A PR for v1.2.0 is already open on staging");
    await h.db.deploymentRun.update({ where: { id: open.id }, data: { prState: "merged" } });
    await h.db.environmentDeployment.create({ data: { tenantId: "tenant", eventSpecId: "event", eventSpecVersionId: versionId, environment: "staging", source: "RUN", runId: open.id, recordedBy: "actor" } });
    await expect(previewPromotion(subject, target("staging", ["c1"]), ctx())).rejects.toThrow("staging already has v1.2.0");
  });

  it("requires a non-empty selection from the listed commits", async () => {
    await devDelivery();
    await expect(previewPromotion(subject, target("staging", []), ctx())).rejects.toThrow("Select at least one commit to promote");
    await expect(previewPromotion(subject, target("staging", ["nope"]), ctx())).rejects.toThrow("not part of v1.2.0_snapshot on development");
  });
});

describe("the squashed plan", () => {
  it("squashes only owned paths, relabels the snapshot, and stores a PREVIEWED run with the release label", async () => {
    await devDelivery();
    h.target = { [PAYLOAD.replace("_snapshot", "")]: "old payload", [LEVEL]: "level" };
    const { run, plan } = await previewPromotion(subject, target("staging", ["c1", "c2"]), ctx());
    expect(plan.files).toEqual([
      { path: `${REL}/orders.asyncapi.yaml`, content: "version: 1.2.0" },
      { path: `${REL}/payload.avsc`, content: "payload v2 for 1.2.0" },
      { path: LEVEL, content: "level" },
    ].sort((a, b) => plan.files!.findIndex((f) => f.path === a.path) - plan.files!.findIndex((f) => f.path === b.path)));
    expect(plan.fileChanges).toEqual(expect.arrayContaining([
      { path: `${REL}/orders.asyncapi.yaml`, status: "added" },
      { path: `${REL}/payload.avsc`, status: "modified", before: "old payload" },
      { path: LEVEL, status: "unchanged", before: "level" },
    ]));
    expect(plan.promotion).toMatchObject({ sourceEnvironment: "development", selectedCommits: ["c1", "c2"], skippedPaths: ["README.md"], releasedFrom: "1.2.0_snapshot", hotPatches: [] });
    expect(plan).toMatchObject({ environment: "staging", baseSha: "base-staging", connectionConfig: { baseBranch: "staging" }, settings: { contractVersion: "1.2.0", title: "Orders: 1.2.0 → staging", codegen: [] }, bundle: { versionLabel: "1.2.0" } });
    expect(plan.branch).toMatch(/^orders-1\.2\.0-\d{4}-\d{2}-\d{2}$/);
    const row = await h.db.deploymentRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(row).toMatchObject({ status: "PREVIEWED", artifactVersionLabel: "1.2.0", eventSpecVersionId: versionId, environment: "staging", method: "git" });
    expect(plan.promotion!.sourceRunIds).toHaveLength(1);
  });

  it("takes each path from the newest selected commit, so unticking the later one keeps the earlier payload", async () => {
    await devDelivery();
    const { plan } = await previewPromotion(subject, target("staging", ["c1"]), ctx());
    expect(plan.files!.find((f) => f.path === `${REL}/payload.avsc`)!.content).toBe("payload v1");
    expect(plan.files!.map((f) => f.path)).not.toContain(LEVEL);
  });

  it("refuses a promotion that changes nothing on the target", async () => {
    await devDelivery();
    h.target = { [`${REL}/orders.asyncapi.yaml`]: "version: 1.2.0", [`${REL}/payload.avsc`]: "payload v1" };
    await expect(previewPromotion(subject, target("staging", ["c1"]), ctx())).rejects.toThrow("The promotion contains no file changes");
  });

  // The integrity check shares relabel's pattern, so no real input leaves a mention behind for it to refuse (leftoverLabel has unit tests);
  // what matters end to end is that a prefixed mention is released rather than blocking the promotion.
  it("releases a label written behind a prefix such as v, and leaves a longer version alone", async () => {
    await devDelivery();
    h.at.c2[PAYLOAD] = "tag v1.2.0_snapshot, base 11.2.0_snapshot";
    const { plan } = await previewPromotion(subject, target("staging", ["c1", "c2"]), ctx());
    expect(plan.files!.find((f) => f.path === `${REL}/payload.avsc`)!.content).toBe("tag v1.2.0, base 11.2.0_snapshot");
  });

  it("refuses squash paths that collide with the target's tree", async () => {
    await devDelivery();
    const preview = () => previewPromotion(subject, target("staging", ["c1"]), ctx());
    // Another case of a squash path.
    h.extra = [{ path: `${REL}/Orders.asyncapi.yaml`, type: "blob", mode: "100644" }];
    await expect(preview()).rejects.toThrow("A planned path collides with an existing repository entry");
    // A tree where the squash writes a file.
    h.extra = [{ path: `${REL}/orders.asyncapi.yaml`, type: "tree", mode: "040000" }];
    await expect(preview()).rejects.toThrow("A planned path collides with an existing repository entry");
    // A file where the squash needs a directory.
    h.extra = [{ path: REL, type: "blob", mode: "100644" }];
    await expect(preview()).rejects.toThrow("A planned directory collides with an existing repository entry");
    // A symlink at a squash path.
    h.extra = [{ path: `${REL}/payload.avsc`, type: "blob", mode: "120000" }];
    await expect(preview()).rejects.toThrow("A planned path collides with an existing repository entry");
  });

  it("plans a path the picked commit deleted as a deletion when the target still has it", async () => {
    await devDelivery();
    h.prs[10] = [...h.prs[10], commit("c3", [{ path: PAYLOAD, status: "removed" }])];
    h.target = { [`${REL}/payload.avsc`]: "old" };
    const { plan } = await previewPromotion(subject, target("staging", ["c1", "c2", "c3"]), ctx());
    expect(plan.fileChanges).toContainEqual({ path: `${REL}/payload.avsc`, status: "deleted", before: "old" });
    expect(plan.files!.map((f) => f.path)).not.toContain(`${REL}/payload.avsc`);
  });

  it("lists hot patches when staging changed since the last promotion; confirm requires acknowledgement", async () => {
    await devDelivery();
    const previous = await addVersion(1, 1, "RELEASED", nextSequence++);
    const last = await addRun("staging", "1.1.0", { ...planOf("staging", "1.1.0", [LEVEL]), files: [{ path: LEVEL, content: "level as promoted" }] }, { version: previous.id, prNumber: 5, at: -10_000 });
    await h.db.environmentDeployment.create({ data: { tenantId: "tenant", eventSpecId: "event", eventSpecVersionId: previous.id, environment: "staging", source: "RUN", runId: last.id, recordedBy: "actor" } });
    h.target = { [LEVEL]: "level hot-patched on staging" };
    const { run, plan } = await previewPromotion(subject, target("staging", ["c1", "c2"]), ctx());
    expect(plan.promotion!.hotPatches).toEqual([{ path: LEVEL, before: "level hot-patched on staging", promoted: "level as promoted" }]);
    await expect(confirmPromotion(subject, { runId: run.id, planHash: run.planHash }, ctx())).rejects.toThrow("Confirm replacing the changes made directly on staging");
    expect(h.promote).not.toHaveBeenCalled();
    expect((await h.db.eventSpecVersion.findUniqueOrThrow({ where: { id: versionId } })).stage).toBe("SNAPSHOT");
    await expect(confirmPromotion(subject, { runId: run.id, planHash: run.planHash, acknowledgeOverwrites: true }, ctx())).resolves.toMatchObject({ status: "QUEUED" });
  });

  it("compares each path with the newest promotion that wrote it, not only with the newest run", async () => {
    await devDelivery();
    const v1 = await addVersion(1, 0, "RELEASED", nextSequence++), v2 = await addVersion(1, 1, "RELEASED", nextSequence++);
    const first = await addRun("staging", "1.0.0", { ...planOf("staging", "1.0.0", [LEVEL]), files: [{ path: LEVEL, content: "level as promoted" }] }, { version: v1.id, prNumber: 4, at: -20_000 });
    const second = await addRun("staging", "1.1.0", { ...planOf("staging", "1.1.0", ["other.txt"]), files: [{ path: "other.txt", content: "t" }] }, { version: v2.id, prNumber: 5, at: -10_000 });
    const record = (versionRowId: string, runId: string, recordedAt: number) => h.db.environmentDeployment.create({ data: { tenantId: "tenant", eventSpecId: "event", eventSpecVersionId: versionRowId, environment: "staging", source: "RUN", runId, recordedBy: "actor", recordedAt: new Date(Date.now() + recordedAt) } });
    await record(v1.id, first.id, -20_000); await record(v2.id, second.id, -10_000);
    // Nobody touched the shared file on staging: the second promotion simply did not write it.
    h.target = { [LEVEL]: "level as promoted" };
    expect((await previewPromotion(subject, target("staging", ["c1", "c2"]), ctx())).plan.promotion!.hotPatches).toEqual([]);
    // A real edit moves the branch tip, which is what keeps an earlier preview from being reused; the mock's tip is fixed, so drop it.
    await h.db.deploymentRun.deleteMany({ where: { status: "PREVIEWED" } });
    h.target = { [LEVEL]: "edited on staging" };
    expect((await previewPromotion(subject, target("staging", ["c1", "c2"]), ctx())).plan.promotion!.hotPatches).toEqual([{ path: LEVEL, before: "edited on staging", promoted: "level as promoted" }]);
  });
});

describe("confirming", () => {
  it("releases the snapshot on confirming the first promotion and queues the run", async () => {
    await devDelivery();
    const { run } = await previewPromotion(subject, target("staging", ["c1", "c2"]), ctx());
    const queued = await confirmPromotion(subject, { runId: run.id, planHash: run.planHash }, ctx());
    expect(queued).toMatchObject({ id: run.id, status: "QUEUED" });
    expect(h.promote).toHaveBeenCalledWith("event", "product", expect.objectContaining({ userId: "actor" }));
    expect((await h.db.eventSpecVersion.findUniqueOrThrow({ where: { id: versionId } })).stage).toBe("RELEASED");
  });

  it("refuses the first promotion when the draft changed since the snapshot", async () => {
    await devDelivery();
    const { run } = await previewPromotion(subject, target("staging", ["c1", "c2"]), ctx());
    h.promote.mockReset();
    h.promote.mockResolvedValue({ success: false, error: { code: "DRAFT_NOT_SAVED", message: "The draft has changes the snapshot does not have" } });
    await expect(confirmPromotion(subject, { runId: run.id, planHash: run.planHash }, ctx())).rejects.toThrow("The draft has changes the snapshot does not have");
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("PREVIEWED");
    expect((await h.db.eventSpecVersion.findUniqueOrThrow({ where: { id: versionId } })).stage).toBe("SNAPSHOT");
  });

  it("refuses to release when the workflow changed after the preview", async () => {
    await devDelivery();
    const { run } = await previewPromotion(subject, target("staging", ["c1", "c2"]), ctx());
    await h.db.deploymentWorkflow.update({ where: { id: workflowId }, data: { revision: { increment: 1 } } });
    await expect(confirmPromotion(subject, { runId: run.id, planHash: run.planHash }, ctx())).rejects.toThrow("Workflow or connection changed; create a new preview");
    expect(h.promote).not.toHaveBeenCalled();
    expect((await h.db.eventSpecVersion.findUniqueOrThrow({ where: { id: versionId } })).stage).toBe("SNAPSHOT");
  });

  it("does not let two previews of the same version and target both open a PR", async () => {
    await devDelivery();
    const first = await previewPromotion(subject, target("staging", ["c1", "c2"]), ctx());
    const second = await previewPromotion(subject, target("staging", ["c1"]), ctx());
    await confirmPromotion(subject, { runId: first.run.id, planHash: first.run.planHash }, ctx());
    h.promote.mockClear();
    await expect(confirmPromotion(subject, { runId: second.run.id, planHash: second.run.planHash }, ctx())).rejects.toThrow("A PR for v1.2.0 is already open on staging");
    expect(h.promote).not.toHaveBeenCalled();
  });

  it("refuses when the target recorded the version after the preview", async () => {
    await devDelivery();
    const { run } = await previewPromotion(subject, target("staging", ["c1", "c2"]), ctx());
    await h.db.environmentDeployment.create({ data: { tenantId: "tenant", eventSpecId: "event", eventSpecVersionId: versionId, environment: "staging", source: "MANUAL", recordedBy: "actor" } });
    await expect(confirmPromotion(subject, { runId: run.id, planHash: run.planHash }, ctx())).rejects.toThrow("staging already has v1.2.0");
    expect(h.promote).not.toHaveBeenCalled();
  });

  it("promotes again after a closed promotion PR without releasing twice", async () => {
    await devDelivery();
    const first = await previewPromotion(subject, target("staging", ["c1", "c2"]), ctx());
    await confirmPromotion(subject, { runId: first.run.id, planHash: first.run.planHash }, ctx());
    await h.db.deploymentRun.update({ where: { id: first.run.id }, data: { status: "SUCCEEDED", prState: "closed", receipt: { outcome: "pr-opened", prNumber: 11 } } });
    h.promote.mockClear();
    const again = await previewPromotion(subject, target("staging", ["c1", "c2"]), ctx());
    expect(again.plan.promotion!.releasedFrom).toBe("1.2.0_snapshot");
    expect(again.plan.files!.map((f) => f.path)).toContain(`${REL}/orders.asyncapi.yaml`);
    await expect(confirmPromotion(subject, { runId: again.run.id, planHash: again.run.planHash }, ctx())).resolves.toMatchObject({ status: "QUEUED" });
    expect(h.promote).not.toHaveBeenCalled();
  });
});

describe("staging to production", () => {
  it("uses the one staging commit and does not relabel", async () => {
    await devDelivery();
    await h.db.eventSpecVersion.update({ where: { id: versionId }, data: { stage: "RELEASED", releasedAt: new Date(), releasedById: "actor" } });
    const squash = commit("s1", [{ path: `${REL}/orders.asyncapi.yaml`, status: "added" }, { path: `${REL}/payload.avsc`, status: "added" }], { [`${REL}/orders.asyncapi.yaml`]: "version: 1.2.0", [`${REL}/payload.avsc`]: "payload v2 for 1.2.0" });
    h.prs[20] = [squash];
    await addRun("staging", "1.2.0", planOf("staging", "1.2.0", [`${REL}/orders.asyncapi.yaml`, `${REL}/payload.avsc`]), { prNumber: 20, at: 5_000 });
    const sources = await listPromotionSources(subject, { workflowId, version: 1, environment: "production" }, ctx());
    expect(sources).toMatchObject({ sourceEnvironment: "staging", targetEnvironment: "production", releaseLabel: "1.2.0" });
    expect(sources.releasedFrom).toBeUndefined();
    expect(sources.commits.map((c) => c.sha)).toEqual(["s1"]);
    const { run, plan } = await previewPromotion(subject, target("production", ["s1"]), ctx());
    expect(plan.files).toEqual([{ path: `${REL}/orders.asyncapi.yaml`, content: "version: 1.2.0" }, { path: `${REL}/payload.avsc`, content: "payload v2 for 1.2.0" }]);
    expect(plan).toMatchObject({ environment: "production", connectionConfig: { baseBranch: "production" }, baseSha: "base-production", settings: { title: "Orders: 1.2.0 → production" } });
    expect(plan.promotion!.releasedFrom).toBeUndefined();
    await expect(confirmPromotion(subject, { runId: run.id, planHash: run.planHash }, ctx())).resolves.toMatchObject({ status: "QUEUED" });
    expect(h.promote).not.toHaveBeenCalled();
  });
});

describe("comparing environments", () => {
  const record = (environment: string, versionRowId: string, runId: string) => h.db.environmentDeployment.create({ data: { tenantId: "tenant", eventSpecId: "event", environment, eventSpecVersionId: versionRowId, source: "RUN", runId, recordedBy: "actor" } });
  const withFiles = (environment: string, label: string, files: Record<string, string>) =>
    ({ ...planOf(environment, label, []), files: Object.entries(files).map(([path, content]) => ({ path, content })) }) as PreparedPlan;

  it("returns only differing paths of the newest recorded runs", async () => {
    const newer = await addVersion(1, 3, "RELEASED", 5);
    const stagingOld = await addRun("staging", "1.2.0", withFiles("staging", "1.2.0", { "old.txt": "never compared" }));
    const stagingNew = await addRun("staging", "1.3.0", withFiles("staging", "1.3.0", { "a.txt": "two", "same.txt": "s", "only-a.txt": "x" }), { version: newer.id });
    const production = await addRun("production", "1.2.0", withFiles("production", "1.2.0", { "a.txt": "one", "same.txt": "s", "only-b.txt": "y" }));
    await record("staging", versionId, stagingOld.id); await record("staging", newer.id, stagingNew.id); await record("production", versionId, production.id);
    await expect(compareEnvironments(subject, { workflowId, a: "staging", b: "production" }, ctx())).resolves.toEqual({
      a: "1.3.0", b: "1.2.0",
      files: [{ path: "a.txt", a: "two", b: "one" }, { path: "only-a.txt", a: "x", b: null }, { path: "only-b.txt", a: null, b: "y" }],
    });
    await expect(compareEnvironments(subject, { workflowId, a: "staging", b: "development" }, ctx())).resolves.toMatchObject({ a: "1.3.0", b: null, files: expect.arrayContaining([{ path: "same.txt", a: "s", b: null }]) });
  });

  it("reads a run's promotion for a promotion run and null for any other, with hot-patch paths but never their contents", async () => {
    const promotion = { sourceEnvironment: "development", sourceRunIds: ["r1"], selectedCommits: ["c1"], skippedPaths: ["README.md"], releasedFrom: "1.2.0_snapshot", hotPatches: [{ path: LEVEL, before: "secret staging edit", promoted: "level" }] };
    const promoted = await addRun("staging", "1.2.0", { ...planOf("staging", "1.2.0", []), promotion } as PreparedPlan);
    const plain = await addRun("development", "1.2.0_snapshot", planOf("development", "1.2.0_snapshot", []));
    await expect(getRunPromotion(subject, promoted.id, ctx())).resolves.toEqual({ ...promotion, hotPatches: [LEVEL] });
    await expect(getRunPromotion(subject, plain.id, ctx())).resolves.toBeNull();
  });

  it("compares only the runs of the given workflow", async () => {
    const other = await h.db.deploymentWorkflow.create({ data: { tenantId: "tenant", productId: "product", connectionId, name: "other", format: "asyncapi", supportedTargets: ["asyncapi"], environment: "development", settings: {}, createdBy: "actor" } });
    const mine = await addRun("staging", "1.2.0", withFiles("staging", "1.2.0", { "mine.txt": "m" }));
    const newer = await addVersion(1, 3, "RELEASED", 5);
    const foreign = await h.db.deploymentRun.create({ data: { tenantId: "tenant", eventSpecId: "event", eventSpecVersionId: newer.id, workflowId: other.id, connectionId, connectionRevision: 1, method: "git", format: "asyncapi", artifactVersion: 1, artifactVersionLabel: "1.3.0", environment: "staging", status: "SUCCEEDED", snapshot: JSON.parse(JSON.stringify(withFiles("staging", "1.3.0", { "foreign.txt": "f" }))), planHash: "sha256:x", idempotencyKey: `run-foreign-${++runs}`, createdBy: "actor", expiresAt: new Date(Date.now() + 60_000) } });
    await record("staging", versionId, mine.id); await record("staging", newer.id, foreign.id);
    await expect(compareEnvironments(subject, { workflowId, a: "staging", b: "production" }, ctx())).resolves.toEqual({ a: "1.2.0", b: null, files: [{ path: "mine.txt", a: "m", b: null }] });
  });

  it("refuses a run id that belongs to another event", async () => {
    await h.db.eventSpec.create({ data: { id: "other", name: "Other", tenantId: "tenant", domainId: "domain", productId: "product", document: {} } });
    const foreign = await h.db.deploymentRun.create({ data: { tenantId: "tenant", eventSpecId: "other", workflowId, connectionId, connectionRevision: 1, method: "git", format: "asyncapi", artifactVersion: 1, environment: "staging", status: "SUCCEEDED", snapshot: JSON.parse(JSON.stringify(planOf("staging", "1.0.0", []))), planHash: "sha256:x", idempotencyKey: `run-foreign-${++runs}`, createdBy: "actor", expiresAt: new Date(Date.now() + 60_000) } });
    await expect(getRunPromotion(subject, foreign.id, ctx())).rejects.toThrow("Run not found");
  });
});
