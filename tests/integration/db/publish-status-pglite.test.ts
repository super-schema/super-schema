import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import type { TestDb } from "../../helpers/pglite-db";

// The header's state, computed without the compiler (spec 2026-11-26-publish-is-deploy-design.md §Header).
const holder = vi.hoisted(() => ({ db: undefined as undefined | TestDb, renders: 0 }));
vi.mock("@/lib/db", async () => {
  holder.db = await (await import("../../helpers/pglite-db")).createPgliteDb();
  return { prisma: holder.db.prisma };
});
vi.mock("@/lib/event-specs/validation/asyncapi-parser-validator", () => ({ AsyncApiParserValidator: class {} }));

import type { Prisma } from "@/generated/prisma/client";
import { StructuralAsyncApi3Validator } from "@/lib/event-specs";
import { emptyEventDocument, type EventDocument } from "@/lib/events/document/types";
import type { ArtifactRenderer } from "@/services/events/artifact-renderer";
import { publishEvent } from "@/services/events/event-publish.service";
import { getPublishStatus } from "@/services/publish-status.service";
import { recordEnvironmentDeployment } from "@/services/deployments/environment-deployments";
import { ok, type Result } from "@/types/result";
import type { ServiceContext } from "@/types/service-context";

const TENANT = "tenant_default";
let ctx: ServiceContext;
const prisma = () => holder.db!.prisma;
const renderer: ArtifactRenderer = {
  async render(_subject, format) {
    holder.renders += 1;
    if (format !== "avro") return ok({ artifact: { format: "json-schema", dialect: "draft-07", schema: { type: "object" } }, warnings: [] });
    return ok({ artifact: { format: "avro", schema: { type: "record", name: "Order", fields: [{ name: "id", type: "string" }] } }, warnings: [] });
  },
};
const unwrap = <T,>(r: Result<T>): T => { if (!r.success) throw new Error(`${r.error.code}: ${r.error.message}`); return r.data; };

beforeAll(async () => {
  const user = await prisma().user.create({ data: { email: "publish-status@example.test" } });
  ctx = { userId: user.id, userRole: "AUTHOR", assignments: [{ role: "ADMIN", scope: { kind: "GLOBAL" } }], prisma: prisma() };
}, 120_000);
afterAll(async () => { await holder.db?.close(); });

describe("getPublishStatus (events)", () => {
  it("reports the next label, the first environment's version and every environment in workflow order without compiling", async () => {
    const domain = await prisma().domain.create({ data: { name: "dom-ps", slug: "dom-ps", tenantId: TENANT } });
    const product = await prisma().product.create({ data: { domainId: domain.id, name: "P", slug: "p-ps" } });
    const entity = await prisma().entity.create({ data: { name: "Order", slug: "order-ps", tenantId: TENANT, domainId: domain.id, productId: product.id, ownerId: ctx.userId } });
    const ev = await prisma().entityVersion.create({ data: { entityId: entity.id, major: 1, minor: 0, patch: 0, sequence: 1, stage: "RELEASED", changeKind: "INITIAL", publishedById: ctx.userId, releasedAt: new Date(), resolvedSource: "model Order { id: string; }", fieldSnapshot: [] } });
    await prisma().entity.update({ where: { id: entity.id }, data: { latestVersionId: ev.id, hasUnpublishedChanges: false } });
    const doc: EventDocument = {
      ...emptyEventDocument("orders-ps"),
      servers: [{ key: "kafka", protocol: "kafka", host: "kafka.internal:9092" }],
      channels: [{ key: "orders", protocols: [{ address: "orders.v1", protocol: "kafka", serverKeys: ["kafka"] }], format: "avro", messageKeys: ["created"] }],
      messages: [{ key: "created", contentType: "avro/binary", payload: { entityId: entity.id, entityVersionId: ev.id }, traitKeys: [] }],
      operations: [{ key: "send", action: "send", channelKey: "orders", messageKeys: ["created"], traitKeys: [] }],
    };
    const event = await prisma().eventSpec.create({ data: { name: "orders-ps", tenantId: TENANT, domainId: domain.id, productId: product.id, document: doc as unknown as Prisma.InputJsonValue } });
    const subject = { kind: "event" as const, id: event.id, productId: product.id };

    // No default workflow yet: publishing needs one.
    expect(await getPublishStatus(subject)).toMatchObject({ workflow: null, setupHref: "/schemas/dom-ps/p-ps?tab=workflows" });

    const connection = await prisma().deploymentConnection.create({ data: { tenantId: TENANT, name: "Reg", method: "registry", config: { url: "https://r.example" }, credentials: "sealed", createdBy: ctx.userId } });
    const workflow = await prisma().deploymentWorkflow.create({ data: { tenantId: TENANT, productId: product.id, connectionId: connection.id, name: "Dev registry", format: "asyncapi", environment: "development", settings: {}, isDefault: true, createdBy: ctx.userId } });
    holder.renders = 0;
    expect(await getPublishStatus(subject)).toMatchObject({ workflow: { id: workflow.id, name: "Dev registry", environment: "development" }, nextLabel: "1.0.0", hasChanges: true, latestOnFirst: false, firstLabel: null, pending: null });

    const version = unwrap(await publishEvent(event.id, product.id, {}, ctx, { renderer, validators: [new StructuralAsyncApi3Validator()] }));
    const row = await prisma().eventSpecVersion.findFirstOrThrow({ where: { eventSpecId: event.id, sequence: version.sequence } });
    await recordEnvironmentDeployment(prisma(), { tenantId: TENANT, subject: { eventSpecId: event.id }, environment: "development", versionId: row.id, source: "RUN", userId: ctx.userId });
    holder.renders = 0;
    const status = await getPublishStatus(subject);
    expect(holder.renders).toBe(0);
    expect(status).toMatchObject({ hasChanges: false, latestOnFirst: true, firstLabel: "1.0.0" });
    const tenant = await prisma().tenant.findUniqueOrThrow({ where: { id: TENANT }, select: { deploymentEnvironments: true } });
    expect(status.environments.map((e) => [e.environment, e.label, e.first])).toEqual(tenant.deploymentEnvironments.map((name) => [name, name === "development" ? "1.0.0" : null, name === "development"]));
    expect(status.environments.find((e) => e.first)).toMatchObject({ via: "registry", source: "RUN", production: false });
    expect(status.environments.filter((e) => e.production).map((e) => e.environment)).toEqual(tenant.deploymentEnvironments.filter((name) => /^prod(uction)?$/i.test(name)));

    // A Git delivery waiting for its PR: the receipt (as GitHub delivery writes it) carries the PR number and its `url`.
    const gitConnection = await prisma().deploymentConnection.create({ data: { tenantId: TENANT, name: "Git", method: "git", config: { url: "https://github.com/acme/c" }, credentials: "sealed", createdBy: ctx.userId } });
    await prisma().deploymentRun.create({ data: {
      tenantId: TENANT, eventSpecId: event.id, eventSpecVersionId: row.id, workflowId: workflow.id, connectionId: gitConnection.id, connectionRevision: 1, method: "git", format: "asyncapi",
      artifactVersion: 1, artifactVersionLabel: "1.0.0_snapshot", environment: "development", status: "SUCCEEDED", snapshot: {}, planHash: "h", idempotencyKey: crypto.randomUUID(),
      expiresAt: new Date(), createdBy: ctx.userId, prState: "open", prCheckedAt: new Date(), receipt: { outcome: "pr-opened", prNumber: 9, url: "https://github.com/acme/c/pull/9" },
    } });
    expect((await getPublishStatus(subject)).pending).toMatchObject({ label: "1.0.0", prNumber: 9, prUrl: "https://github.com/acme/c/pull/9" });
  });

  it("never answers 'nothing pending, not on the first environment' for a delivery that lands while the status is read", async () => {
    // Seen end to end: the header asked while a registry delivery was finishing, read the environments before the delivery committed and
    // the pending runs after it, showed "Publish 1.0.1 · development has 1.0.0" and, with nothing pending, never asked again.
    const domain = await prisma().domain.create({ data: { name: "dom-ps2", slug: "dom-ps2", tenantId: TENANT } });
    const product = await prisma().product.create({ data: { domainId: domain.id, name: "P", slug: "p-ps2" } });
    const entity = await prisma().entity.create({ data: { name: "Order", slug: "order-ps2", tenantId: TENANT, domainId: domain.id, productId: product.id, ownerId: ctx.userId } });
    const ev = await prisma().entityVersion.create({ data: { entityId: entity.id, major: 1, minor: 0, patch: 0, sequence: 1, stage: "RELEASED", changeKind: "INITIAL", publishedById: ctx.userId, releasedAt: new Date(), resolvedSource: "model Order { id: string; }", fieldSnapshot: [] } });
    await prisma().entity.update({ where: { id: entity.id }, data: { latestVersionId: ev.id, hasUnpublishedChanges: false } });
    const doc: EventDocument = {
      ...emptyEventDocument("orders-ps2"),
      servers: [{ key: "kafka", protocol: "kafka", host: "kafka.internal:9092" }],
      channels: [{ key: "orders", protocols: [{ address: "orders.v1", protocol: "kafka", serverKeys: ["kafka"] }], format: "avro", messageKeys: ["created"] }],
      messages: [{ key: "created", contentType: "avro/binary", payload: { entityId: entity.id, entityVersionId: ev.id }, traitKeys: [] }],
      operations: [{ key: "send", action: "send", channelKey: "orders", messageKeys: ["created"], traitKeys: [] }],
    };
    const event = await prisma().eventSpec.create({ data: { name: "orders-ps2", tenantId: TENANT, domainId: domain.id, productId: product.id, document: doc as unknown as Prisma.InputJsonValue } });
    const subject = { kind: "event" as const, id: event.id, productId: product.id };
    const connection = await prisma().deploymentConnection.create({ data: { tenantId: TENANT, name: "Reg2", method: "registry", config: { url: "https://r.example" }, credentials: "sealed", createdBy: ctx.userId } });
    const workflow = await prisma().deploymentWorkflow.create({ data: { tenantId: TENANT, productId: product.id, connectionId: connection.id, name: "Dev registry 2", format: "asyncapi", environment: "development", settings: {}, isDefault: true, createdBy: ctx.userId } });
    const version = unwrap(await publishEvent(event.id, product.id, {}, ctx, { renderer, validators: [new StructuralAsyncApi3Validator()] }));
    const row = await prisma().eventSpecVersion.findFirstOrThrow({ where: { eventSpecId: event.id, sequence: version.sequence } });
    const run = await prisma().deploymentRun.create({ data: {
      tenantId: TENANT, eventSpecId: event.id, eventSpecVersionId: row.id, workflowId: workflow.id, connectionId: connection.id, connectionRevision: 1, method: "registry", format: "asyncapi",
      artifactVersion: 1, artifactVersionLabel: "1.0.0_snapshot", environment: "development", status: "RUNNING", snapshot: {}, planHash: "h", idempotencyKey: crypto.randomUUID(),
      expiresAt: new Date(), createdBy: ctx.userId,
    } });

    // The delivery commits (as processDeploymentRun does, in one transaction) right after the status read its FIRST of the two.
    let reads = 0;
    let delivered = false;
    const deliver = async () => {
      if (delivered) return;
      delivered = true;
      await prisma().$transaction(async (tx) => {
        await tx.deploymentRun.update({ where: { id: run.id }, data: { status: "SUCCEEDED", receipt: { outcome: "registered" } } });
        await recordEnvironmentDeployment(tx, { tenantId: TENANT, subject: { eventSpecId: event.id }, environment: "development", versionId: row.id, source: "RUN", runId: run.id, userId: ctx.userId });
      });
    };
    const findRuns = prisma().deploymentRun.findFirst.bind(prisma().deploymentRun);
    const findRows = prisma().environmentDeployment.findMany.bind(prisma().environmentDeployment);
    const runsSpy = vi.spyOn(prisma().deploymentRun, "findFirst").mockImplementation(((args: never) => (async () => { const result = await findRuns(args); if (++reads === 1) await deliver(); return result; })()) as never);
    const rowsSpy = vi.spyOn(prisma().environmentDeployment, "findMany").mockImplementation(((args: never) => (async () => { const result = await findRows(args); if (++reads === 1) await deliver(); return result; })()) as never);
    try {
      const status = await getPublishStatus(subject);
      expect(delivered).toBe(true);
      // Either still delivering (the header keeps asking) or delivered: never neither.
      expect(status.pending !== null || status.latestOnFirst).toBe(true);
    } finally {
      runsSpy.mockRestore();
      rowsSpy.mockRestore();
    }
    // The next read sees the delivery.
    expect(await getPublishStatus(subject)).toMatchObject({ pending: null, latestOnFirst: true, firstLabel: "1.0.0" });
  });
});
