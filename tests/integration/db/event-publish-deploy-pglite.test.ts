import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import type { TestDb } from "../../helpers/pglite-db";

// Publish = deploy for events (spec 2026-11-26-publish-is-deploy-design.md §Publish).
const holder = vi.hoisted(() => ({ db: undefined as undefined | TestDb, prepare: vi.fn(), deliver: vi.fn() }));
vi.mock("@/lib/db", async () => {
  holder.db = await (await import("../../helpers/pglite-db")).createPgliteDb();
  return { prisma: holder.db.prisma };
});
vi.mock("@/lib/event-specs/validation/asyncapi-parser-validator", () => ({ AsyncApiParserValidator: class {} }));
vi.mock("@/lib/deployments/adapters", () => ({ prepareDelivery: holder.prepare, deliverPrepared: holder.deliver }));

import type { Prisma } from "@/generated/prisma/client";
import { DeliveryError, type PreparedPlan } from "@/lib/deployments/contracts";
import { StructuralAsyncApi3Validator } from "@/lib/event-specs";
import { emptyEventDocument, type EventDocument } from "@/lib/events/document/types";
import type { ArtifactRenderer } from "@/services/events/artifact-renderer";
import { getDeploymentWorkspace, previewDeployment, processDeploymentRun, saveProductDeploymentWorkflow as saveProductWorkflowRaw, saveTenantDeploymentConnection as saveConnectionRaw } from "@/services/deployment-workflow.service";
// Database-mode tenant: these saves return rows (a Git-mode tenant gets `{ draft }`).
const saveProductDeploymentWorkflow = async (...args: Parameters<typeof saveProductWorkflowRaw>) => (await saveProductWorkflowRaw(...args)) as { id: string };
const saveTenantDeploymentConnection = async (...args: Parameters<typeof saveConnectionRaw>) => (await saveConnectionRaw(...args)) as { id: string };
import { promoteEvent } from "@/services/events/event-publish.service";
import { getPublishStatus } from "@/services/publish-status.service";
import { confirmEventPublish, prepareEventPublish, publishAndDeployEvent, stopWaiting } from "@/services/events/event-publish-deploy.service";
import { ok, type Result } from "@/types/result";
import type { ServiceContext } from "@/types/service-context";

const TENANT = "tenant_default";
const originalKey = process.env.SECRETS_ENCRYPTION_KEY;
let ctx: ServiceContext;
let n = 0;
const prisma = () => holder.db!.prisma;
const renderer: ArtifactRenderer = {
  async render(_subject, format) {
    if (format !== "avro") return ok({ artifact: { format: "json-schema", dialect: "draft-07", schema: { type: "object" } }, warnings: [] });
    return ok({ artifact: { format: "avro", schema: { type: "record", name: "Order", fields: [{ name: "id", type: "string" }] } }, warnings: [] });
  },
};
const deps = { renderer, validators: [new StructuralAsyncApi3Validator()] };
const unwrap = <T,>(r: Result<T>): T => { if (!r.success) throw new Error(`${r.error.code}: ${r.error.message}`); return r.data; };
const codeOf = (r: Result<unknown>) => (r.success ? "OK" : r.error.code);

beforeAll(async () => {
  process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
  const user = await prisma().user.create({ data: { email: "publish-deploy@example.test" } });
  // The worker re-checks the run creator's stored roles before delivering.
  await prisma().userRole.create({ data: { userId: user.id, role: "ADMIN", scopeKey: `T:${TENANT}`, tenantId: TENANT } });
  ctx = { userId: user.id, userRole: "AUTHOR", assignments: [{ role: "ADMIN", scope: { kind: "GLOBAL" } }], tenantId: TENANT, prisma: prisma() };
}, 120_000);
afterAll(async () => { await holder.db?.close(); if (originalKey === undefined) delete process.env.SECRETS_ENCRYPTION_KEY; else process.env.SECRETS_ENCRYPTION_KEY = originalKey; });
beforeEach(() => {
  holder.prepare.mockReset(); holder.deliver.mockReset();
  holder.prepare.mockImplementation(async (input) => ({ bundle: input.bundle, connectionConfig: input.config, settings: input.settings, environment: input.environment, workflowRevision: input.revision, validation: ["prepared"], fileChanges: [{ path: "a", status: "added" }] } as PreparedPlan));
});

/** A product with an event pinned to a released entity version, and optionally a default workflow of `method`. */
async function scope(method: "http" | "git" | null) {
  const s = `pd${++n}`;
  const domain = await prisma().domain.create({ data: { name: `dom-${s}`, slug: `dom-${s}`, tenantId: TENANT } });
  const product = await prisma().product.create({ data: { domainId: domain.id, name: "P", slug: `p-${s}` } });
  const entity = await prisma().entity.create({ data: { name: "Order", slug: `order-${s}`, tenantId: TENANT, domainId: domain.id, productId: product.id, ownerId: ctx.userId } });
  const ev = await prisma().entityVersion.create({ data: { entityId: entity.id, major: 1, minor: 0, patch: 0, sequence: 1, stage: "RELEASED", changeKind: "INITIAL", publishedById: ctx.userId, releasedAt: new Date(), resolvedSource: "model Order { id: string; }", fieldSnapshot: [] } });
  await prisma().entity.update({ where: { id: entity.id }, data: { latestVersionId: ev.id, hasUnpublishedChanges: false } });
  const doc = (title = `orders-${s}`): EventDocument => ({
    ...emptyEventDocument(title),
    servers: [{ key: "kafka", protocol: "kafka", host: "kafka.internal:9092" }],
    channels: [{ key: "orders", protocols: [{ address: "orders.v1", protocol: "kafka", serverKeys: ["kafka"] }], format: "avro", messageKeys: ["created"] }],
    messages: [{ key: "created", contentType: "avro/binary", payload: { entityId: entity.id, entityVersionId: ev.id }, traitKeys: [] }],
    operations: [{ key: "send", action: "send", channelKey: "orders", messageKeys: ["created"], traitKeys: [] }],
  });
  const event = await prisma().eventSpec.create({ data: { name: `orders-${s}`, tenantId: TENANT, domainId: domain.id, productId: product.id, document: doc() as unknown as Prisma.InputJsonValue } });
  let workflowId: string | null = null;
  if (method) {
    const connection = await saveTenantDeploymentConnection(TENANT, method === "git"
      ? { name: `Git ${s}`, method: "git", config: { url: `https://github.com/acme/${s}` }, credentials: { authType: "bearer", token: "t" } }
      : { name: `API ${s}`, method: "http", config: { url: `https://receiver.example/${s}`, supportsIdempotency: false }, credentials: { authType: "bearer", token: "secret-token" } }, ctx);
    workflowId = (await saveProductDeploymentWorkflow(product.id, { name: `Dev ${s}`, connectionId: connection.id, supportedTargets: ["asyncapi"], environment: "development", isDefault: true, settings: {} }, ctx)).id;
  }
  const edit = (title: string) => prisma().eventSpec.update({ where: { id: event.id }, data: { document: doc(title) as unknown as Prisma.InputJsonValue, hasUnpublishedChanges: true } });
  const publish = () => publishAndDeployEvent(event.id, product.id, {}, ctx, deps);
  const versions = () => prisma().eventSpecVersion.findMany({ where: { eventSpecId: event.id }, orderBy: { sequence: "asc" } });
  const runs = () => prisma().deploymentRun.findMany({ where: { eventSpecId: event.id }, orderBy: { createdAt: "asc" } });
  return { product, event, workflowId, edit, publish, versions, runs };
}

describe("publishAndDeployEvent", () => {
  it("refuses with NO_DEFAULT_WORKFLOW when no default workflow exists", async () => {
    const sc = await scope(null);
    expect(codeOf(await sc.publish())).toBe("NO_DEFAULT_WORKFLOW");
    expect(await sc.versions()).toEqual([]);
  });

  it("creates the snapshot and queues delivery to the default workflow's environment", async () => {
    const sc = await scope("http");
    const result = unwrap(await sc.publish());
    expect(result.version).toMatchObject({ label: "1.0.0_snapshot", sequence: 1 });
    expect(result.deliveryError).toBeNull();
    const [version] = await sc.versions();
    expect(await sc.runs()).toEqual([expect.objectContaining({ workflowId: sc.workflowId, environment: "development", status: "QUEUED", eventSpecVersionId: version.id, artifactVersion: 1 })]);
  });

  it("returns PUBLISH_PENDING on a second publish while the PR is open", async () => {
    const sc = await scope("git");
    holder.deliver.mockResolvedValue({ outcome: "pr-opened", prNumber: 42, url: "https://github.com/acme/x/pull/42" });
    const first = unwrap(await sc.publish());
    await processDeploymentRun(first.run!.id);
    await sc.edit("changed title");
    const second = await sc.publish();
    expect(codeOf(second)).toBe("PUBLISH_PENDING");
    expect(second.success ? "" : second.error.message).toBe("Version 1.0.0 is waiting for PR #42 to merge");
    expect(await sc.versions()).toHaveLength(1);
    expect(await sc.runs()).toHaveLength(1);
  });

  for (const mode of ["append", "new"] as const) {
    it(`with a PR open, publishes the new changes as chosen (${mode === "append" ? "a commit on that PR" : "a new PR"}) and stops waiting on the earlier run`, async () => {
      const sc = await scope("git");
      holder.deliver.mockResolvedValueOnce({ outcome: "pr-opened", prNumber: 42, branch: "orders-1.0.0", url: "https://github.com/acme/x/pull/42", state: "open" });
      const first = unwrap(await sc.publish());
      await processDeploymentRun(first.run!.id);
      await sc.edit("changed title");
      holder.prepare.mockClear();
      const second = unwrap(await publishAndDeployEvent(sc.event.id, sc.product.id, { pullRequest: mode }, ctx, deps));
      expect(second.version).toMatchObject({ label: "1.0.0_snapshot" }); // a snapshot takes the changes in place
      const prepared = holder.prepare.mock.calls[0][0] as { appendTo?: unknown };
      expect(prepared.appendTo).toEqual(mode === "append" ? { prNumber: 42, branch: "orders-1.0.0" } : undefined);
      holder.deliver.mockResolvedValueOnce(mode === "append"
        ? { outcome: "pr-updated", prNumber: 42, branch: "orders-1.0.0", state: "open" }
        : { outcome: "pr-opened", prNumber: 43, branch: "orders-1.0.0-2", state: "open" });
      await processDeploymentRun(second.run!.id);
      const [earlier, later] = await sc.runs();
      expect(earlier).toMatchObject({ id: first.run!.id, prState: "superseded" });
      expect(later).toMatchObject({ id: second.run!.id, status: "SUCCEEDED", prState: "open", receipt: expect.objectContaining({ prNumber: mode === "append" ? 42 : 43 }) });
    });
  }

  it("a choice made for a PR that is no longer waited on is refused, and the version stands", async () => {
    const sc = await scope("git");
    holder.deliver.mockResolvedValueOnce({ outcome: "pr-opened", prNumber: 42, branch: "orders-1.0.0" });
    const first = unwrap(await sc.publish());
    await processDeploymentRun(first.run!.id);
    await sc.edit("changed title");
    // The earlier run went away between the dialog and the publish (merged, or Stop waiting): nothing pending, a plain new delivery.
    await prisma().deploymentRun.update({ where: { id: first.run!.id }, data: { prState: "merged" } });
    const second = unwrap(await publishAndDeployEvent(sc.event.id, sc.product.id, { pullRequest: "append" }, ctx, deps));
    expect((holder.prepare.mock.calls.at(-1)![0] as { appendTo?: unknown }).appendTo).toBeUndefined();
    expect(second.run).toMatchObject({ status: "QUEUED" });
  });

  it("returns PUBLISH_PENDING while the first delivery is still queued (a double click), and the header shows it as pending", async () => {
    const sc = await scope("http");
    const first = unwrap(await sc.publish());
    expect((await getPublishStatus({ kind: "event", id: sc.event.id, productId: sc.product.id })).pending).toMatchObject({ runId: first.run!.id, stage: "queued", label: "1.0.0" });
    expect(codeOf(await sc.publish())).toBe("PUBLISH_PENDING");
    expect(await sc.versions()).toHaveLength(1);
    expect(await sc.runs()).toHaveLength(1);
  });

  it("makes one version and one run when two publishes start together", async () => {
    const sc = await scope("http");
    const results = await Promise.all([sc.publish(), sc.publish()]);
    expect(results.map(codeOf).sort()).toEqual(["OK", "PUBLISH_PENDING"]);
    expect(await sc.versions()).toHaveLength(1);
    expect(await sc.runs()).toHaveLength(1);
  });

  it("keeps the version when delivery is refused, and delivers that version on the next publish without a new one", async () => {
    const sc = await scope("http");
    holder.prepare.mockRejectedValueOnce(new DeliveryError("Rename this event before deploying"));
    const refused = unwrap(await sc.publish());
    expect(refused).toMatchObject({ run: null, deliveryError: "Rename this event before deploying" });
    expect(refused.version).toMatchObject({ sequence: 1 });
    const retried = unwrap(await sc.publish());
    expect(retried.version).toBeNull();
    expect(retried.run).toMatchObject({ artifactVersion: 1, status: "QUEUED" });
    expect(await sc.versions()).toHaveLength(1);
  });

  it("stopWaiting closes the pending run so publishing works again", async () => {
    const sc = await scope("git");
    holder.deliver.mockResolvedValue({ outcome: "pr-opened", prNumber: 7 });
    const first = unwrap(await sc.publish());
    await processDeploymentRun(first.run!.id);
    unwrap(await stopWaiting({ kind: "event", id: sc.event.id, productId: sc.product.id }, first.run!.id, ctx));
    expect((await prisma().deploymentRun.findUniqueOrThrow({ where: { id: first.run!.id } })).prState).toBe("abandoned");
    const again = unwrap(await sc.publish());
    expect(again.version).toBeNull(); // nothing changed: the same version goes out again
    expect(again.run).toMatchObject({ artifactVersion: 1 });
  });

  it("delivers an edited snapshot again even when its new delivery was refused, and the header no longer says up to date", async () => {
    const sc = await scope("http");
    holder.deliver.mockResolvedValue({ outcome: "delivered", httpStatus: 200 });
    const first = unwrap(await sc.publish());
    await processDeploymentRun(first.run!.id); // registry/API deliveries record the environment at once
    await sc.edit("edited after delivery");
    holder.prepare.mockRejectedValueOnce(new DeliveryError("refused"));
    const edited = unwrap(await sc.publish());
    expect(edited).toMatchObject({ run: null, deliveryError: "refused" });
    expect(edited.version).toMatchObject({ label: "1.0.0_snapshot", sequence: 1 }); // rewritten in place
    expect(await getPublishStatus({ kind: "event", id: sc.event.id, productId: sc.product.id })).toMatchObject({ hasChanges: false, latestOnFirst: false });
    const again = unwrap(await sc.publish());
    expect(again.run).toMatchObject({ artifactVersion: 1, status: "QUEUED" });
  });

  it("stopWaiting cancels a delivery still queued (no worker picked it up), and the next publish delivers again", async () => {
    const sc = await scope("http");
    const first = unwrap(await sc.publish());
    unwrap(await stopWaiting({ kind: "event", id: sc.event.id, productId: sc.product.id }, first.run!.id, ctx));
    expect(await prisma().deploymentRun.findUniqueOrThrow({ where: { id: first.run!.id } })).toMatchObject({ status: "FAILED", error: "Cancelled before delivery started" });
    await processDeploymentRun(first.run!.id); // a late worker no longer claims it
    expect(holder.deliver).not.toHaveBeenCalled();
    const again = unwrap(await sc.publish());
    expect(again.run).toMatchObject({ artifactVersion: 1, status: "QUEUED" });
  });
});

describe("reviewed publish: prepare, then confirm", () => {
  it("prepare cuts the version and a PREVIEWED run (nothing delivered); confirm queues exactly that plan", async () => {
    const sc = await scope("http");
    const prepared = unwrap(await prepareEventPublish(sc.event.id, sc.product.id, {}, ctx, deps));
    expect(prepared).toMatchObject({ label: "1.0.0_snapshot", deliveryError: null, version: { sequence: 1 } });
    expect(prepared.preview?.plan.validation).toContain("prepared");
    expect(await sc.runs()).toEqual([expect.objectContaining({ status: "PREVIEWED", artifactVersion: 1 })]);
    expect(holder.deliver).not.toHaveBeenCalled();

    const run = unwrap(await confirmEventPublish(sc.event.id, sc.product.id, { runId: prepared.preview!.run.id, planHash: prepared.preview!.run.planHash }, ctx));
    expect(run).toMatchObject({ id: prepared.preview!.run.id, status: "QUEUED" });
    expect(await sc.versions()).toHaveLength(1);
  });

  it("closing the review leaves the version ready: the next prepare delivers it again without a new version", async () => {
    const sc = await scope("http");
    unwrap(await prepareEventPublish(sc.event.id, sc.product.id, {}, ctx, deps));
    const again = unwrap(await prepareEventPublish(sc.event.id, sc.product.id, {}, ctx, deps));
    expect(again).toMatchObject({ version: null, label: "1.0.0_snapshot" });
    expect(await sc.versions()).toHaveLength(1);
  });

  it("a refused preparation keeps the version and says why; confirm of a plan that is not there is refused", async () => {
    const sc = await scope("http");
    holder.prepare.mockRejectedValueOnce(new DeliveryError("Rename this event before deploying"));
    const refused = unwrap(await prepareEventPublish(sc.event.id, sc.product.id, {}, ctx, deps));
    expect(refused).toMatchObject({ preview: null, deliveryError: "Rename this event before deploying", version: { sequence: 1 } });
    const missing = await confirmEventPublish(sc.event.id, sc.product.id, { runId: "missing-run", planHash: `sha256:${"0".repeat(64)}` }, ctx);
    expect(codeOf(missing)).toBe("DELIVERY_FAILED");
  });
});

describe("promotion to production takes releases; the release keeps the first environment", () => {
  async function productionWorkflow(productId: string) {
    const connection = await saveTenantDeploymentConnection(TENANT, { name: `Prod API ${++n}`, method: "http", config: { url: `https://prod.example/${n}`, supportsIdempotency: false }, credentials: { authType: "bearer", token: "secret-token" } }, ctx);
    return (await saveProductDeploymentWorkflow(productId, { name: `Prod ${n}`, connectionId: connection.id, supportedTargets: ["asyncapi"], environment: "production", settings: {} }, ctx)).id;
  }

  it("refuses a snapshot to production without releasing it: a preview never releases", async () => {
    const sc = await scope("http");
    unwrap(await sc.publish());
    const prod = await productionWorkflow(sc.product.id);
    await expect(previewDeployment({ kind: "event", id: sc.event.id, productId: sc.product.id }, { workflowId: prod, format: "asyncapi", version: 1, environment: "production", idempotencyKey: crypto.randomUUID() }, ctx))
      .rejects.toThrow(/v1\.0\.0_snapshot is a snapshot, and production is a production environment/);
    expect((await sc.versions()).map((v) => v.stage)).toEqual(["SNAPSHOT"]);
  });

  it("delivers the release to production once the snapshot is released", async () => {
    const sc = await scope("http");
    unwrap(await sc.publish());
    unwrap(await promoteEvent(sc.event.id, sc.product.id, ctx));
    const prod = await productionWorkflow(sc.product.id);
    const { run } = await previewDeployment({ kind: "event", id: sc.event.id, productId: sc.product.id }, { workflowId: prod, format: "asyncapi", version: 1, environment: "production", idempotencyKey: crypto.randomUUID() }, ctx);
    expect(run.artifactVersionLabel).toBe("1.0.0");
  });

  it("refuses to regenerate and deliver a Git promotion beyond the first environment; the Deployments tab squashes it", async () => {
    const sc = await scope("git");
    unwrap(await sc.publish());
    unwrap(await promoteEvent(sc.event.id, sc.product.id, ctx));
    await expect(previewDeployment({ kind: "event", id: sc.event.id, productId: sc.product.id }, { workflowId: sc.workflowId!, format: "asyncapi", version: 1, environment: "production", idempotencyKey: crypto.randomUUID() }, ctx))
      .rejects.toThrow(/Promote v1\.0\.0 to production from the Deployments tab: Git promotions carry the changes tested on /);
  });

  it("keeps the first environment on the snapshot it was delivered as after the release, still current", async () => {
    const sc = await scope("http");
    holder.deliver.mockResolvedValue({ outcome: "delivered", httpStatus: 200 });
    const first = unwrap(await sc.publish());
    await processDeploymentRun(first.run!.id);
    unwrap(await promoteEvent(sc.event.id, sc.product.id, ctx));
    const status = await getPublishStatus({ kind: "event", id: sc.event.id, productId: sc.product.id });
    expect(status).toMatchObject({ hasChanges: false, latestOnFirst: true });
    const { recorded } = await getDeploymentWorkspace({ kind: "event", id: sc.event.id, productId: sc.product.id }, ctx);
    expect(recorded).toEqual([expect.objectContaining({ environment: "development", label: "1.0.0_snapshot", current: true })]);
    // Nothing to publish: the release changed the label, not what development tested.
    expect(codeOf(await sc.publish())).toBe("NO_CHANGES");
  });
});
