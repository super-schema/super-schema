import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPGlite } from "@/lib/pglite-adapter";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";
import type { ServiceContext } from "@/types/service-context";
import type { PreparedPlan } from "@/lib/deployments/contracts";

// Deliveries record the version they put on an environment (spec 2026-11-26-publish-is-deploy-design.md §When a record is written).
const h = vi.hoisted(() => ({ db: null as unknown as PrismaClient, prepare: vi.fn(), deliver: vi.fn(), current: vi.fn(), prHealth: vi.fn(), credentialUsers: [] as string[], failRecordFor: null as string | null }));
vi.mock("@/lib/db", () => ({ prisma: new Proxy({}, { get(_t, p) { const v = Reflect.get(h.db, p); return typeof v === "function" ? v.bind(h.db) : v; } }) }));
vi.mock("@/lib/deployments/adapters", () => ({ prepareDelivery: h.prepare, deliverPrepared: h.deliver, gitPreviewStillCurrent: h.current }));
vi.mock("@/lib/deployments/github", async (original) => ({
  ...(await original<typeof import("@/lib/deployments/github")>()),
  GitHubClient: class { prHealth(n: number) { return h.prHealth(n); } },
}));
vi.mock("@/services/deployments/connection-credentials", async (original) => {
  const actual = await original<typeof import("@/services/deployments/connection-credentials")>();
  return { ...actual, credentialsOf: async (...args: Parameters<typeof actual.credentialsOf>) => { h.credentialUsers.push(args[1]); return actual.credentialsOf(...args); } };
});
vi.mock("@/services/deployments/environment-deployments", async (original) => {
  const actual = await original<typeof import("@/services/deployments/environment-deployments")>();
  return { ...actual, recordEnvironmentDeployment: async (...args: Parameters<typeof actual.recordEnvironmentDeployment>) => {
    if (h.failRecordFor && args[1].runId === h.failRecordFor) throw new Error("database unavailable");
    return actual.recordEnvironmentDeployment(...args);
  } };
});
import { discardDeploymentPreview, previewDeployment, processDeploymentRun, queueDeployment, refreshDeploymentReceipt, saveDeploymentConnection, saveDeploymentWorkflow } from "@/services/deployment-workflow.service";
import { confirmPullRequest, confirmPullRequests, refreshSubjectPullRequests } from "@/services/deployments/pr-confirmation";
import { insertVersion } from "@/services/schema-versions.store";

let pg: PGlite;
const originalKey = process.env.SECRETS_ENCRYPTION_KEY;
const ctx = (): ServiceContext => ({ userId: "actor", userRole: "VIEWER", assignments: [{ role: "ADMIN", scope: { kind: "TENANT", tenantId: "tenant" } }], tenantId: "tenant", prisma: h.db });

beforeAll(async () => {
  process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
  pg = new PGlite();
  await applyPgliteMigrations(pg);
  h.db = new PrismaClient({ adapter: new PrismaPGlite(pg) });
}, 120000);
afterAll(async () => { await h.db?.$disconnect(); await pg?.close(); if (originalKey === undefined) delete process.env.SECRETS_ENCRYPTION_KEY; else process.env.SECRETS_ENCRYPTION_KEY = originalKey; });

/** What `prHealth` returns for a PR in `state`; `checks` defaults to one passed check. */
const health = (state: string, checks = { passed: 1, failed: 0, pending: 0, overall: "passed" }) => ({ state, url: "u", headSha: "head1", mergeCommitSha: state === "merged" ? "merge1" : null, mergeable: state === "open" ? true : null, mergeableState: state === "open" ? "clean" : null, checks });

let entityVersionId: string;
beforeEach(async () => {
  h.prepare.mockReset(); h.deliver.mockReset(); h.current.mockReset(); h.current.mockResolvedValue(false); h.prHealth.mockReset(); h.credentialUsers = []; h.failRecordFor = null;
  for (const remove of [() => h.db.environmentDeployment.deleteMany(), () => h.db.deploymentRun.deleteMany(), () => h.db.deploymentWorkflow.deleteMany(), () => h.db.deploymentConnection.deleteMany(), () => h.db.schemaVersionRecord.deleteMany(), () => h.db.userRole.deleteMany(), () => h.db.entity.deleteMany(), () => h.db.product.deleteMany(), () => h.db.domain.deleteMany(), () => h.db.tenant.deleteMany()]) await remove();
  await h.db.user.upsert({ where: { id: "actor" }, update: {}, create: { id: "actor", email: "actor@example.test" } });
  await h.db.tenant.create({ data: { id: "tenant", name: "T", slug: "t", deploymentEnvironments: ["development", "staging"], deploymentTargetMethods: { avro: ["git", "http", "registry"] } } });
  await h.db.domain.create({ data: { id: "domain", tenantId: "tenant", name: "Identity", slug: "identity" } });
  await h.db.product.create({ data: { id: "product", domainId: "domain", name: "Accounts", slug: "accounts" } });
  for (const id of ["root", "other"]) await h.db.entity.create({ data: { id, name: id === "root" ? "Account" : "Other", slug: id, tenantId: "tenant", domainId: "domain", productId: "product", ownerId: "actor" } });
  await h.db.userRole.create({ data: { userId: "actor", role: "ADMIN", scopeKey: "T:tenant", tenantId: "tenant" } });
  entityVersionId = (await h.db.entityVersion.create({ data: { entityId: "root", major: 1, minor: 0, patch: 0, stage: "SNAPSHOT", sequence: 1, resolvedSource: "", fieldSnapshot: [], changeKind: "INITIAL", publishedById: "actor" } })).id;
  await insertVersion(h.db, "root", "avro", { version: 1, status: "published", output: '{"type":"record","name":"Account","fields":[]}', generatedAt: "2026-11-27", entityVersion: 1 } as never);
  h.prepare.mockImplementation(async (input) => ({ bundle: input.bundle, connectionConfig: input.config, settings: input.settings, environment: input.environment, workflowRevision: input.revision, validation: ["prepared"], ...(input.customBase ? { customBaseBranch: input.customBase.branch } : {}), fileChanges: [{ path: "a", status: "added" }] } as PreparedPlan));
});

async function deliver(method: "registry" | "git", baseBranch?: string) {
  const connection = await saveDeploymentConnection("root", method === "git"
    ? { name: "Contracts", method: "git", config: { url: "https://github.com/acme/contracts" }, credentials: { authType: "bearer", token: "t" } }
    : { name: "Registry", method: "registry", config: { url: "https://registry.example" }, credentials: { authType: "none" } }, ctx());
  const workflowId = (await saveDeploymentWorkflow("root", { name: method, connectionId: connection.id, format: "avro", environment: "development", settings: method === "registry" ? { subject: "account-value" } : {} }, ctx())).id;
  const { run } = await previewDeployment("root", { workflowId, version: 1, idempotencyKey: crypto.randomUUID(), ...(baseBranch ? { baseBranch } : {}) }, ctx());
  await queueDeployment("root", { runId: run.id, planHash: run.planHash }, ctx());
  await processDeploymentRun(run.id);
  return h.db.deploymentRun.findUniqueOrThrow({ where: { id: run.id } });
}
const records = () => h.db.environmentDeployment.findMany({ select: { entityId: true, environment: true, entityVersionId: true, source: true, runId: true } });

describe("deliveries record the version on the environment", () => {
  it("records a registry delivery when the run succeeds", async () => {
    h.deliver.mockResolvedValue({ outcome: "registered" });
    const run = await deliver("registry");
    expect(run).toMatchObject({ status: "SUCCEEDED", entityVersionId, prState: null });
    expect(await records()).toEqual([{ entityId: "root", environment: "development", entityVersionId, source: "RUN", runId: run.id }]);
  });

  it("marks a git run open after delivery and records it when the PR merges", async () => {
    h.deliver.mockResolvedValue({ outcome: "pr-opened", prNumber: 42, url: "https://github.com/acme/contracts/pull/42" });
    const run = await deliver("git");
    expect(run).toMatchObject({ status: "SUCCEEDED", prState: "open" });
    expect(await records()).toEqual([]);
    h.prHealth.mockResolvedValue(health("merged"));
    expect(await confirmPullRequests()).toBe(1);
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: run.id } })).prState).toBe("merged");
    expect(await records()).toEqual([{ entityId: "root", environment: "development", entityVersionId, source: "RUN", runId: run.id }]);
    expect(h.prHealth).toHaveBeenCalledWith(42);
    // The receipt keeps GitHub's last word on the checks and merge commit, which the board's status chips read.
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: run.id } })).receipt).toMatchObject({ state: "merged", checks: { passed: 1, failed: 0, pending: 0, overall: "passed" }, headSha: "head1", mergeCommitSha: "merge1" });
  });

  it("a manual refresh of a run nobody waits on never writes merged or closed into its receipt", async () => {
    h.deliver.mockResolvedValue({ outcome: "pr-opened", prNumber: 48, url: "https://github.com/acme/contracts/pull/48" });
    const run = await deliver("git");
    await h.db.deploymentRun.update({ where: { id: run.id }, data: { prState: "superseded", receipt: { outcome: "pr-opened", prNumber: 48, state: "open" } } });
    for (const state of ["merged", "closed"]) {
      h.prHealth.mockResolvedValue(health(state));
      const view = await refreshDeploymentReceipt("root", run.id, ctx());
      expect(view.receipt).toMatchObject({ state: "open", prNumber: 48 });
    }
    // Recording a merge is pr-confirmation's job, so a run it does not watch leaves no environment record behind.
    expect(await records()).toEqual([]);
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: run.id } })).prState).toBe("superseded");
  });

  it("records nothing when a PR into a custom base branch merges: that branch is not the environment's", async () => {
    h.deliver.mockResolvedValue({ outcome: "pr-opened", prNumber: 47, url: "https://github.com/acme/contracts/pull/47", customBaseBranch: "feature/try" });
    const run = await deliver("git", "feature/try");
    expect(h.prepare.mock.calls.at(-1)![0].customBase).toEqual({ branch: "feature/try", from: "development" });
    h.prHealth.mockResolvedValue(health("merged"));
    expect(await confirmPullRequests()).toBe(1);
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: run.id } })).prState).toBe("merged");
    expect(await records()).toEqual([]);
  });

  it("keeps the receipt's PR state in step with GitHub (draft included), which the deployments tab shows", async () => {
    h.deliver.mockResolvedValue({ outcome: "pr-opened", prNumber: 52, state: "open" });
    const run = await deliver("git");
    h.prHealth.mockResolvedValue(health("draft"));
    expect(await confirmPullRequest(run.id)).toBe(true);
    let row = await h.db.deploymentRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(row).toMatchObject({ prState: "open", receipt: { prNumber: 52, state: "draft" } });
    h.prHealth.mockResolvedValue(health("merged"));
    expect(await confirmPullRequest(run.id)).toBe(true);
    row = await h.db.deploymentRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(row).toMatchObject({ prState: "merged", receipt: { prNumber: 52, state: "merged" } });
    // A run publishing no longer waits on is not checked again here.
    expect(await confirmPullRequest(run.id)).toBe(false);
  });

  it("still records an abandoned PR (Stop waiting) when it merges later", async () => {
    h.deliver.mockResolvedValue({ outcome: "pr-opened", prNumber: 46 });
    const run = await deliver("git");
    await h.db.deploymentRun.update({ where: { id: run.id }, data: { prState: "abandoned" } });
    h.prHealth.mockResolvedValue(health("merged"));
    expect(await confirmPullRequests()).toBe(1);
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: run.id } })).prState).toBe("merged");
    expect(await records()).toEqual([{ entityId: "root", environment: "development", entityVersionId, source: "RUN", runId: run.id }]);
  });

  it("a late merge adds its version beside a newer delivery's record", async () => {
    h.deliver.mockResolvedValue({ outcome: "pr-opened", prNumber: 47 });
    const run = await deliver("git");
    await h.db.deploymentRun.update({ where: { id: run.id }, data: { prState: "abandoned" } });
    const newerVersionId = (await h.db.entityVersion.create({ data: { entityId: "root", major: 1, minor: 1, patch: 0, stage: "RELEASED", releasedAt: new Date(), releasedById: "actor", sequence: 2, resolvedSource: "", fieldSnapshot: [], changeKind: "INITIAL", publishedById: "actor" } })).id;
    const newer = await h.db.environmentDeployment.create({ data: { tenantId: "tenant", entityId: "root", entityVersionId: newerVersionId, environment: "development", source: "MANUAL", recordedBy: "actor", recordedAt: new Date(Date.now() + 1000) } });
    h.prHealth.mockResolvedValue(health("merged"));
    await confirmPullRequests();
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: run.id } })).prState).toBe("merged");
    const rows = await h.db.environmentDeployment.findMany();
    expect(rows.map((r) => r.entityVersionId).sort()).toEqual([entityVersionId, newerVersionId].sort());
    expect(rows.map((r) => r.id)).toContain(newer.id);
  });

  it("marks a closed PR closed and records nothing", async () => {
    h.deliver.mockResolvedValue({ outcome: "pr-opened", prNumber: 43 });
    const run = await deliver("git");
    h.prHealth.mockResolvedValue(health("closed"));
    await confirmPullRequests();
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: run.id } })).prState).toBe("closed");
    expect(await records()).toEqual([]);
  });

  it("keeps a run open and stores the error when the status check fails, and still checks the next run", async () => {
    h.deliver.mockResolvedValue({ outcome: "pr-opened", prNumber: 44 });
    const failing = await deliver("git");
    const merged = await h.db.deploymentRun.create({ data: { ...failingCopy(failing), idempotencyKey: crypto.randomUUID(), receipt: { prNumber: 45 } } });
    h.prHealth.mockImplementation(async (n: number) => { if (n === 44) throw new Error("Bad credentials"); return health("merged"); });
    await confirmPullRequests();
    const after = await h.db.deploymentRun.findUniqueOrThrow({ where: { id: failing.id } });
    expect(after).toMatchObject({ prState: "open", prCheckError: "Could not check the pull request status" });
    expect(after.prCheckedAt).not.toBeNull();
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: merged.id } })).prState).toBe("merged");
  });

  it("refreshSubjectPullRequests records a merge for that subject only", async () => {
    h.deliver.mockResolvedValue({ outcome: "pr-opened", prNumber: 46 });
    const run = await deliver("git");
    await h.db.deploymentRun.create({ data: { ...failingCopy(run), entityId: "other", entityVersionId: null, idempotencyKey: crypto.randomUUID(), receipt: { prNumber: 47 } } });
    h.prHealth.mockResolvedValue(health("merged"));
    await refreshSubjectPullRequests({ kind: "entity", id: "root" });
    expect(h.prHealth).toHaveBeenCalledTimes(1);
    expect(h.prHealth).toHaveBeenCalledWith(46);
    expect((await records()).map((r) => r.entityId)).toEqual(["root"]);
  });
});

describe("previews are dropped once their PR opens", () => {
  async function gitPreviews() {
    const connection = await saveDeploymentConnection("root", { name: "Contracts", method: "git", config: { url: "https://github.com/acme/contracts" }, credentials: { authType: "bearer", token: "t" } }, ctx());
    const workflowId = (await saveDeploymentWorkflow("root", { name: "git", connectionId: connection.id, format: "avro", environment: "development", settings: {} }, ctx())).id;
    const preview = async () => (await previewDeployment("root", { workflowId, version: 1, idempotencyKey: crypto.randomUUID() }, ctx())).run;
    const stale = [await preview(), await preview()];
    const run = await preview();
    // Rows the cleanup must leave alone: another environment, another method, another subject, and a preview made after the delivered one.
    const base = await h.db.deploymentRun.findUniqueOrThrow({ where: { id: stale[0].id } });
    const copy = (id: string, data: Record<string, unknown>) => h.db.deploymentRun.create({ data: { ...base, id, idempotencyKey: crypto.randomUUID(), snapshot: base.snapshot as object, receipt: undefined, ...data } });
    const kept = [
      await copy("staging-preview", { environment: "staging", createdAt: new Date(Date.now() - 60000) }),
      await copy("http-preview", { method: "http", createdAt: new Date(Date.now() - 60000) }),
      await copy("other-subject-preview", { entityId: "other", createdAt: new Date(Date.now() - 60000) }),
      await copy("later-preview", { createdAt: new Date(Date.now() + 60000) }),
    ].map((r) => r.id);
    await queueDeployment("root", { runId: run.id, planHash: run.planHash }, ctx());
    return { stale: stale.map((r) => r.id), run: run.id, kept };
  }
  const ids = async () => (await h.db.deploymentRun.findMany({ select: { id: true } })).map((r) => r.id).sort();

  it("deletes the subject's earlier Git previews for that environment when the PR opens, and nothing else", async () => {
    h.deliver.mockResolvedValue({ outcome: "pr-opened", prNumber: 61 });
    const { stale, run, kept } = await gitPreviews();
    await processDeploymentRun(run);
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: run } })).prState).toBe("open");
    expect(await ids()).toEqual([run, ...kept].sort());
    expect(stale.every((id) => !kept.includes(id))).toBe(true);
  });

  it("keeps every preview when the delivery fails", async () => {
    h.deliver.mockRejectedValue(new Error("boom"));
    const { stale, run, kept } = await gitPreviews();
    await processDeploymentRun(run);
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: run } })).status).toBe("FAILED");
    expect(await ids()).toEqual([...stale, run, ...kept].sort());
  });
});

describe("PR checks are isolated, throttled, and use the delivery's credentials", () => {
  it("a database failure on one run does not stop the next run from being checked", async () => {
    h.deliver.mockResolvedValue({ outcome: "pr-opened", prNumber: 50 });
    const failing = await deliver("git");
    const next = await h.db.deploymentRun.create({ data: { ...failingCopy(failing), idempotencyKey: crypto.randomUUID(), receipt: { prNumber: 51 }, prCheckedAt: new Date(0) } });
    await h.db.deploymentRun.update({ where: { id: failing.id }, data: { prCheckedAt: null } });
    h.failRecordFor = failing.id;
    h.prHealth.mockResolvedValue(health("merged"));
    await expect(confirmPullRequests()).resolves.toBe(2);
    expect((await h.db.deploymentRun.findUniqueOrThrow({ where: { id: next.id } })).prState).toBe("merged");
    const kept = await h.db.deploymentRun.findUniqueOrThrow({ where: { id: failing.id } });
    expect(kept).toMatchObject({ prState: "open", prCheckError: "Could not check the pull request status" });
  });

  it("does not ask GitHub again for a run checked moments ago when the page loads", async () => {
    h.deliver.mockResolvedValue({ outcome: "pr-opened", prNumber: 52 });
    const run = await deliver("git");
    await h.db.deploymentRun.update({ where: { id: run.id }, data: { prCheckedAt: new Date(Date.now() - 5_000) } });
    h.prHealth.mockResolvedValue(health("open"));
    await refreshSubjectPullRequests({ kind: "entity", id: "root" });
    expect(h.prHealth).not.toHaveBeenCalled();
    await h.db.deploymentRun.update({ where: { id: run.id }, data: { prCheckedAt: new Date(Date.now() - 60_000) } });
    await refreshSubjectPullRequests({ kind: "entity", id: "root" });
    expect(h.prHealth).toHaveBeenCalledTimes(1);
  });

  it("checks a PR with the credentials of whoever delivered it, not the viewer's", async () => {
    h.deliver.mockResolvedValue({ outcome: "pr-opened", prNumber: 53 });
    await deliver("git");
    h.prHealth.mockResolvedValue(health("open"));
    h.credentialUsers = [];
    // No viewer is involved at all: the check runs as the run creator ("actor").
    await refreshSubjectPullRequests({ kind: "entity", id: "root" });
    expect(h.prHealth).toHaveBeenCalledTimes(1);
    expect(h.credentialUsers).toEqual(["actor"]);
  });
});

/** A second open git run like `run` (same workflow and connection). */
function failingCopy(run: Awaited<ReturnType<typeof deliver>>) {
  const copy: Record<string, unknown> = { ...run, snapshot: run.snapshot as object, prState: "open", prCheckedAt: null, prCheckError: null };
  for (const key of ["id", "createdAt", "updatedAt", "receipt"]) delete copy[key];
  return copy as Omit<typeof run, "id" | "createdAt" | "updatedAt" | "receipt" | "snapshot"> & { snapshot: object };
}

describe("an unchanged Git preview is reused, and a discarded one is generated again", () => {
  async function gitWorkflow() {
    const connection = await saveDeploymentConnection("root", { name: "Contracts", method: "git", config: { url: "https://github.com/acme/contracts" }, credentials: { authType: "bearer", token: "t" } }, ctx());
    return (await saveDeploymentWorkflow("root", { name: "git", connectionId: connection.id, format: "avro", environment: "development", settings: {} }, ctx())).id;
  }
  const preview = (workflowId: string, variables?: Record<string, unknown>) => previewDeployment("root", { workflowId, version: 1, idempotencyKey: crypto.randomUUID(), ...(variables ? { variables } : {}) }, ctx());

  it("returns the stored preview with a renewed expiry when nothing changed and the repository still matches", async () => {
    const workflowId = await gitWorkflow();
    const first = await preview(workflowId);
    await h.db.deploymentRun.update({ where: { id: first.run.id }, data: { expiresAt: new Date(Date.now() - 60000) } });
    h.current.mockResolvedValue(true);
    const second = await preview(workflowId);
    expect(second.reused).toBe(true);
    expect(second.run.id).toBe(first.run.id);
    expect(second.run.planHash).toBe(first.run.planHash);
    expect(Date.parse(second.run.expiresAt)).toBeGreaterThan(Date.now() + 25 * 60000);
    expect(h.prepare).toHaveBeenCalledTimes(1);
    // The renewed preview still delivers: its plan hash is unchanged.
    await expect(queueDeployment("root", { runId: second.run.id, planHash: second.run.planHash }, ctx())).resolves.toMatchObject({ id: first.run.id });
  });

  it("prepares afresh when the repository moved, or when anything that shapes the preview changed", async () => {
    const workflowId = await gitWorkflow();
    const first = await preview(workflowId);
    const moved = await preview(workflowId);
    expect(moved.reused).toBeUndefined();
    expect(moved.run.id).not.toBe(first.run.id);
    h.current.mockResolvedValue(true);
    const retitled = await preview(workflowId, { title: "Another PR title" });
    expect(retitled.reused).toBeUndefined();
    expect(h.prepare).toHaveBeenCalledTimes(3);
  });

  it("never reuses another deployer's preview", async () => {
    const workflowId = await gitWorkflow();
    const first = await preview(workflowId);
    await h.db.user.upsert({ where: { id: "colleague" }, update: {}, create: { id: "colleague", email: "colleague@example.test" } });
    await h.db.deploymentRun.update({ where: { id: first.run.id }, data: { createdBy: "colleague" } });
    h.current.mockResolvedValue(true);
    expect((await preview(workflowId)).run.id).not.toBe(first.run.id);
  });

  it("discard deletes the preview and identical ones, never another preview or a delivered run, and the next preview is generated", async () => {
    const workflowId = await gitWorkflow();
    const first = await preview(workflowId);
    const twin = await preview(workflowId);
    const other = await preview(workflowId, { title: "Another PR title" });
    const delivered = await h.db.deploymentRun.create({ data: { ...(await h.db.deploymentRun.findUniqueOrThrow({ where: { id: first.run.id } })), id: "delivered", idempotencyKey: crypto.randomUUID(), status: "SUCCEEDED", snapshot: (await h.db.deploymentRun.findUniqueOrThrow({ where: { id: first.run.id } })).snapshot as object, receipt: undefined } });
    expect(await discardDeploymentPreview("root", first.run.id, ctx())).toEqual({ discarded: 2 });
    const left = (await h.db.deploymentRun.findMany({ select: { id: true } })).map((r) => r.id).sort();
    expect(left).toEqual([other.run.id, delivered.id].sort());
    expect(left).not.toContain(twin.run.id);
    await expect(discardDeploymentPreview("root", "delivered", ctx())).rejects.toThrow(/already discarded or delivered/);
    h.current.mockResolvedValue(true);
    const again = await preview(workflowId);
    expect(again.reused).toBeUndefined();
    expect(h.prepare).toHaveBeenCalledTimes(4);
  });
});
