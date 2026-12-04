import { describe, it, expect, beforeAll, vi } from "vitest";
import { markEntityDraftChanged } from "@/lib/entity-versioning/draft-state";
import type { TestDb } from "../../helpers/pglite-db";

// The MAJOR release gate (G8) on the real entity-version and governance services, over a PGlite database. The TypeSpec compile gate is a
// pass-through (the compiler is not what is tested here), as in entity-versioning-pglite.test.ts.
const holder = vi.hoisted(() => ({ db: undefined as undefined | TestDb }));
vi.mock("@/lib/db", async () => {
  holder.db = await (await import("../../helpers/pglite-db")).createPgliteDb();
  return { prisma: holder.db.prisma };
});
vi.mock("@/lib/compiler/typespec-compiler", () => ({
  compileTypeSpecWithGovernance: async () => ({ success: true, diagnostics: [] }),
}));
vi.mock("@/lib/event-specs/validation/asyncapi-parser-validator", () => ({ AsyncApiParserValidator: class {} }));

import { promoteEntityVersion, publishEntity } from "@/services/entity-version.service";
import { approveRequest, rejectRequest, getAllRequests, countPendingRequests } from "@/services/governance.service";
import type { ServiceContext } from "@/types/service-context";
import { err, ok, type Result } from "@/types/result";
import type { Prisma } from "@/generated/prisma/client";
import { StructuralAsyncApi3Validator, type SchemaArtifact } from "@/lib/event-specs";
import { emptyEventDocument, type EventDocument } from "@/lib/events/document/types";
import type { ArtifactRenderer } from "@/services/events/artifact-renderer";
import type { EmitDeps } from "@/services/events/event-emit.service";
import { promoteEvent, publishEvent } from "@/services/events/event-publish.service";

const TENANT = "tenant_default";
let n = 0;
const prisma = () => holder.db!.prisma;

function unwrap<T>(r: Result<T>): T {
  if (!r.success) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.data;
}
const codeOf = (r: Result<unknown>) => (r.success ? "OK" : r.error.code);
const detailsOf = (r: Result<unknown>) => (r.success ? {} : ((r.error.details ?? {}) as { requestId?: string | null; created?: boolean }));

let requester: ServiceContext;
let steward: ServiceContext;

beforeAll(async () => {
  const author = await prisma().user.create({ data: { email: "requester@example.test" } });
  const approver = await prisma().user.create({ data: { email: "steward@example.test" } });
  // Both are stewards of the tenant: the requester may decide (and so is refused by the self-approval rule), the other one may approve.
  requester = { userId: author.id, userRole: "STEWARD", assignments: [{ role: "STEWARD", scope: { kind: "TENANT", tenantId: TENANT } }], prisma: prisma() };
  steward = { userId: approver.id, userRole: "STEWARD", assignments: [{ role: "STEWARD", scope: { kind: "TENANT", tenantId: TENANT } }], prisma: prisma() };
}, 120_000);

async function setPolicy(requireMajorApproval: boolean | undefined) {
  await prisma().tenant.update({
    where: { id: TENANT },
    data: { schemaPolicy: requireMajorApproval === undefined ? {} : { requireMajorApproval } },
  });
}

/** A fresh domain + product with one entity, released once at 1.0.0 (an INITIAL release is never gated). */
async function releasedEntity(label: string) {
  const s = `gov${++n}`;
  const domain = await prisma().domain.create({ data: { name: `gov-${s}`, slug: `gov-${s}`, tenantId: TENANT } });
  const product = await prisma().product.create({ data: { domainId: domain.id, name: "P", slug: `p-${s}` } });
  const entity = await prisma().entity.create({
    data: { name: label, slug: `${label.toLowerCase()}-${s}`, tenantId: TENANT, domainId: domain.id, productId: product.id, ownerId: requester.userId },
  });
  await prisma().field.create({ data: { entityId: entity.id, name: "id", slug: "id", type: "string", nullable: true, sortOrder: 0, decorators: {} } });
  unwrap(await publishEntity(entity.id, {}, requester));
  unwrap(await promoteEntityVersion(entity.id, requester));
  return entity.id;
}

/** Edits the draft (a new optional field) and saves it as a MAJOR snapshot (a forced bump: the rule a removed field would suggest anyway). */
async function saveMajor(entityId: string, sortOrder: number) {
  await prisma().field.create({ data: { entityId, name: `f${sortOrder}`, slug: `f${sortOrder}`, type: "string", nullable: true, sortOrder, decorators: {} } });
  await markEntityDraftChanged(prisma(), entityId);
  return unwrap(await publishEntity(entityId, { bump: "MAJOR", changeSummary: "remove and rename" }, requester));
}

const requestsOf = (entityId: string) => prisma().governanceRequest.findMany({ where: { entityId }, orderBy: { createdAt: "asc" } });
const releasedRow = (entityId: string) => prisma().entityVersion.findFirstOrThrow({ where: { entityId, stage: "RELEASED", major: 2 } });

describe("MAJOR release gate (entity, PGlite)", () => {
  it("does not gate a MAJOR release when no policy requires approval (policy off)", async () => {
    await setPolicy(undefined);
    const entityId = await releasedEntity("Off");
    await saveMajor(entityId, 10);
    const promoted = unwrap(await promoteEntityVersion(entityId, requester));
    expect(promoted).toMatchObject({ label: "2.0.0", stage: "RELEASED", changeKind: "MAJOR" });
    expect((await releasedRow(entityId)).governanceRequestId).toBeNull();
    expect(await requestsOf(entityId)).toHaveLength(0);
  });

  it("refuses a MAJOR release without an approval, opens one request, and does not open a second one", async () => {
    await setPolicy(true);
    const entityId = await releasedEntity("Gated");
    await saveMajor(entityId, 10);
    const promotesBefore = await prisma().auditLog.count({ where: { entityId, action: "PROMOTE_VERSION" } });

    const first = await promoteEntityVersion(entityId, requester);
    expect(codeOf(first)).toBe("GOVERNANCE_REQUIRED");
    const opened = detailsOf(first);
    expect(opened.created).toBe(true);
    expect(opened.requestId).toEqual(expect.any(String));

    const [request] = await requestsOf(entityId);
    expect(request).toMatchObject({ id: opened.requestId, status: "PENDING", subjectKind: "ENTITY", changeType: "breaking", requestedBy: requester.userId });
    expect(request.impactReport).toMatchObject({ summary: expect.stringContaining("MAJOR release of Gated v2.0.0_snapshot") });
    // Nothing was released: the snapshot is still a snapshot.
    expect(await prisma().entityVersion.count({ where: { entityId, stage: "RELEASED", major: 2 } })).toBe(0);
    expect(await prisma().auditLog.count({ where: { entityId, action: "PROMOTE_VERSION" } })).toBe(promotesBefore);

    const again = await promoteEntityVersion(entityId, requester);
    expect(codeOf(again)).toBe("GOVERNANCE_REQUIRED");
    expect(detailsOf(again)).toEqual({ requestId: opened.requestId, created: false });
    expect(await requestsOf(entityId)).toHaveLength(1);
  });

  it("the requester cannot approve their own request; another steward can, and the promote then releases with the approval recorded", async () => {
    await setPolicy(true);
    const entityId = await releasedEntity("Approved");
    await saveMajor(entityId, 10);
    const { requestId } = detailsOf(await promoteEntityVersion(entityId, requester));
    expect(requestId).toBeTruthy();

    const own = await approveRequest(requestId!, null, requester);
    expect(codeOf(own)).toBe("FORBIDDEN");

    unwrap(await approveRequest(requestId!, "reviewed", steward));
    const released = unwrap(await promoteEntityVersion(entityId, requester));
    expect(released).toMatchObject({ label: "2.0.0", stage: "RELEASED" });
    expect((await releasedRow(entityId)).governanceRequestId).toBe(requestId);
    // One audited promote for the 1.0.0 release and one for this one.
    expect(await prisma().auditLog.count({ where: { entityId, action: "PROMOTE_VERSION" } })).toBe(2);

    // The released row is immutable: nothing more to promote, and the request stays decided.
    expect(codeOf(await promoteEntityVersion(entityId, requester))).toBe("NO_SNAPSHOT");
    expect(codeOf(await approveRequest(requestId!, null, steward))).toBe("INVALID_STATE");
  });

  it("refuses a rejected release with GOVERNANCE_REJECTED and opens no new request for the same snapshot", async () => {
    await setPolicy(true);
    const entityId = await releasedEntity("Rejected");
    await saveMajor(entityId, 10);
    const { requestId } = detailsOf(await promoteEntityVersion(entityId, requester));
    unwrap(await rejectRequest(requestId!, "breaks consumers", steward));

    const refused = await promoteEntityVersion(entityId, requester);
    expect(codeOf(refused)).toBe("GOVERNANCE_REJECTED");
    expect(detailsOf(refused)).toMatchObject({ requestId, created: false });
    expect(await requestsOf(entityId)).toHaveLength(1);
    expect(await prisma().entityVersion.count({ where: { entityId, stage: "RELEASED", major: 2 } })).toBe(0);
  });

  it("a save after a rejection asks again: the decided request covered the content it was given for", async () => {
    await setPolicy(true);
    const entityId = await releasedEntity("Resaved");
    await saveMajor(entityId, 10);
    const { requestId } = detailsOf(await promoteEntityVersion(entityId, requester));
    unwrap(await rejectRequest(requestId!, null, steward));

    // A later save is a later write: the rejected request is no longer the one for this snapshot.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await prisma().field.create({ data: { entityId, name: "late", slug: "late", type: "string", nullable: true, sortOrder: 20, decorators: {} } });
    await markEntityDraftChanged(prisma(), entityId);
    unwrap(await publishEntity(entityId, { bump: "MAJOR" }, requester));

    const asked = await promoteEntityVersion(entityId, requester);
    expect(codeOf(asked)).toBe("GOVERNANCE_REQUIRED");
    expect(detailsOf(asked).created).toBe(true);
    expect(detailsOf(asked).requestId).not.toBe(requestId);
    expect(await requestsOf(entityId)).toHaveLength(2);
  });

  it("the pending request shows in the governance list and counts as pending for its tenant", async () => {
    await setPolicy(true);
    const entityId = await releasedEntity("Listed");
    await saveMajor(entityId, 10);
    const { requestId } = detailsOf(await promoteEntityVersion(entityId, requester));

    const listed = unwrap(await getAllRequests(TENANT, () => true, () => true));
    expect(listed.find((r) => r.id === requestId)).toMatchObject({ entityId, subjectKind: "ENTITY", status: "PENDING" });
    expect(await countPendingRequests(TENANT)).toBeGreaterThanOrEqual(1);
  });
});

// ---------------------------------------------------------------------------
// Events: the same gate on the event promote (the artifact renderer is a stand-in, as in event-versioning-pglite.test.ts)
// ---------------------------------------------------------------------------

describe("MAJOR release gate (event, PGlite)", () => {
  const modelNames = new Map<string, string>();
  const eventRenderer: ArtifactRenderer = {
    async render(subject, format) {
      const id = subject.kind === "version" ? subject.entityVersionId : subject.entityId;
      const name = modelNames.get(id);
      if (!name) return err({ code: "NOT_FOUND", message: `no stub for ${id}` });
      const artifact: SchemaArtifact =
        format === "avro"
          ? { format: "avro", schema: { type: "record", name, fields: [{ name: "id", type: "string" }] } }
          : { format: "json-schema", dialect: "draft-07", schema: { type: "object", title: name, properties: { id: { type: "string" } } } };
      return ok({ artifact, warnings: [] });
    },
  };
  const emitDeps: EmitDeps = { renderer: eventRenderer, validators: [new StructuralAsyncApi3Validator()] };
  let owner: ServiceContext;
  let approver: ServiceContext;
  let product: { id: string; domainId: string };

  beforeAll(async () => {
    const author = await prisma().user.create({ data: { email: "event-requester@example.test" } });
    const reviewer = await prisma().user.create({ data: { email: "event-steward@example.test" } });
    owner = { userId: author.id, userRole: "STEWARD", assignments: [{ role: "STEWARD", scope: { kind: "TENANT", tenantId: TENANT } }], prisma: prisma() };
    approver = { userId: reviewer.id, userRole: "STEWARD", assignments: [{ role: "STEWARD", scope: { kind: "TENANT", tenantId: TENANT } }], prisma: prisma() };
    const domain = await prisma().domain.create({ data: { name: "evgov", slug: "evgov", tenantId: TENANT } });
    product = await prisma().product.create({ data: { domainId: domain.id, name: "P", slug: "evgov-p" } });
  }, 60_000);

  /** A released entity the event's message pins, and an event with one message on it, saved and released at 1.0.0. */
  async function releasedEvent(label: string) {
    const e = await prisma().entity.create({
      data: { name: `Order${label}`, slug: `order-${label.toLowerCase()}`, tenantId: TENANT, domainId: product.domainId, productId: product.id, ownerId: owner.userId },
    });
    const v = await prisma().entityVersion.create({
      data: { entityId: e.id, major: 1, minor: 0, patch: 0, sequence: 1, stage: "RELEASED", changeKind: "INITIAL", publishedById: owner.userId, releasedAt: new Date(), resolvedSource: "model O {}", fieldSnapshot: [] },
    });
    await prisma().entity.update({ where: { id: e.id }, data: { latestVersionId: v.id, hasUnpublishedChanges: false } });
    modelNames.set(e.id, `Order${label}`);
    modelNames.set(v.id, `Order${label}`);
    const document = (description?: string): EventDocument => ({
      ...emptyEventDocument(`orders-${label}`, description),
      servers: [{ key: "kafka-prod", protocol: "kafka", host: "kafka-prod.internal:9092" }],
      channels: [{ key: "orders", protocols: [{ address: "payments.orders.v1", protocol: "kafka", serverKeys: ["kafka-prod"] }], format: "avro", messageKeys: ["order-created"] }],
      messages: [{ key: "order-created", contentType: "avro/binary", payload: { entityId: e.id, entityVersionId: v.id }, traitKeys: [] }],
      operations: [{ key: "publishOrderCreated", action: "send", channelKey: "orders", messageKeys: ["order-created"], traitKeys: [] }],
    });
    const row = await prisma().eventSpec.create({
      data: { name: `orders-${label}`, tenantId: TENANT, domainId: product.domainId, productId: product.id, document: document() as unknown as Prisma.InputJsonValue },
    });
    unwrap(await publishEvent(row.id, product.id, {}, owner, emitDeps));
    unwrap(await promoteEvent(row.id, product.id, owner));
    /** A save that changes the draft and forces the MAJOR bump (a raise is always allowed). */
    const saveMajor = async () => {
      await prisma().eventSpec.update({ where: { id: row.id }, data: { document: document(`changed ${Date.now()}`) as unknown as Prisma.InputJsonValue, hasUnpublishedChanges: true } });
      return unwrap(await publishEvent(row.id, product.id, { bump: "MAJOR" }, owner, emitDeps));
    };
    return { eventId: row.id, saveMajor };
  }

  it("refuses a MAJOR event release without approval, then releases it once a steward approves; the requester cannot approve their own", async () => {
    await prisma().tenant.update({ where: { id: TENANT }, data: { schemaPolicy: { requireMajorApproval: true } } });
    const { eventId, saveMajor } = await releasedEvent("Gate");
    await saveMajor();

    const first = await promoteEvent(eventId, product.id, owner);
    expect(codeOf(first)).toBe("GOVERNANCE_REQUIRED");
    const requestId = detailsOf(first).requestId!;
    expect(detailsOf(first).created).toBe(true);
    const request = await prisma().governanceRequest.findUniqueOrThrow({ where: { id: requestId } });
    expect(request).toMatchObject({ subjectKind: "EVENT", eventSpecId: eventId, entityId: eventId, status: "PENDING", requestedBy: owner.userId });
    expect(await prisma().eventSpecVersion.count({ where: { eventSpecId: eventId, stage: "RELEASED", major: 2 } })).toBe(0);

    const again = await promoteEvent(eventId, product.id, owner);
    expect(detailsOf(again)).toEqual({ requestId, created: false });
    expect(codeOf(await approveRequest(requestId, null, owner))).toBe("FORBIDDEN");

    unwrap(await approveRequest(requestId, "ok", approver));
    const released = unwrap(await promoteEvent(eventId, product.id, owner));
    expect(released).toMatchObject({ label: "2.0.0", stage: "RELEASED" });
    const row = await prisma().eventSpecVersion.findFirstOrThrow({ where: { eventSpecId: eventId, stage: "RELEASED", major: 2 } });
    expect(row.governanceRequestId).toBe(requestId);

    // The event request is in the governance list, with its event as the subject.
    const listed = unwrap(await getAllRequests(TENANT, () => true, () => true));
    expect(listed.find((r) => r.id === requestId)).toMatchObject({ subjectKind: "EVENT", entityId: eventId, status: "APPROVED" });
  });

  it("a rejected event release is refused with GOVERNANCE_REJECTED", async () => {
    await prisma().tenant.update({ where: { id: TENANT }, data: { schemaPolicy: { requireMajorApproval: true } } });
    const { eventId, saveMajor } = await releasedEvent("Reject");
    await saveMajor();
    const { requestId } = detailsOf(await promoteEvent(eventId, product.id, owner));
    unwrap(await rejectRequest(requestId!, "no", approver));
    expect(codeOf(await promoteEvent(eventId, product.id, owner))).toBe("GOVERNANCE_REJECTED");
  });

  it("policy off: a MAJOR event release goes through with no request", async () => {
    await prisma().tenant.update({ where: { id: TENANT }, data: { schemaPolicy: {} } });
    const { eventId, saveMajor } = await releasedEvent("Free");
    await saveMajor();
    const released = unwrap(await promoteEvent(eventId, product.id, owner));
    expect(released).toMatchObject({ label: "2.0.0", stage: "RELEASED" });
    expect(await prisma().governanceRequest.count({ where: { eventSpecId: eventId } })).toBe(0);
  });
});
