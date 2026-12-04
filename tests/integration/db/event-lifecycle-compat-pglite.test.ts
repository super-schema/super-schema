import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import type { TestDb } from "../../helpers/pglite-db";

// Gap G4 (payload compatibility at event publish), the pinned-entity status rules, and the event lifecycle (G11), on PGlite with every
// migration. Only the artifact renderer is a stand-in: an Avro record whose fields the test controls per entity version.
const holder = vi.hoisted(() => ({ db: undefined as undefined | TestDb }));
vi.mock("@/lib/db", async () => {
  holder.db = await (await import("../../helpers/pglite-db")).createPgliteDb();
  return { prisma: holder.db.prisma };
});
vi.mock("@/lib/event-specs/validation/asyncapi-parser-validator", () => ({ AsyncApiParserValidator: class {} }));

import type { Prisma } from "@/generated/prisma/client";
import { StructuralAsyncApi3Validator } from "@/lib/event-specs";
import { emptyEventDocument, type EventDocument } from "@/lib/events/document/types";
import type { ArtifactRenderer } from "@/services/events/artifact-renderer";
import type { EmitDeps } from "@/services/events/event-emit.service";
import { previewEventPublish, promoteEvent, publishEvent } from "@/services/events/event-publish.service";
import { setEventLifecycle } from "@/services/events/event-lifecycle.service";
import { ok, err, type Result } from "@/types/result";
import type { ServiceContext } from "@/types/service-context";

const TENANT = "tenant_default";
let ctx: ServiceContext;
let n = 0;
const prisma = () => holder.db!.prisma;

/** The Avro fields each entity version renders (a version's id → its field names; `total` has no default, so adding it breaks BACKWARD). */
const fieldsByVersion = new Map<string, string[]>();
const entityOfVersion = new Map<string, string>();
const renderer: ArtifactRenderer = {
  async render(subject, format) {
    const versionId = subject.kind === "version" ? subject.entityVersionId : subject.entityId;
    const fields = fieldsByVersion.get(versionId);
    if (!fields) return err({ code: "NOT_FOUND", message: `no stub for ${versionId}` });
    const name = entityOfVersion.get(versionId) ?? "Order";
    if (format !== "avro") return ok({ artifact: { format: "json-schema", dialect: "draft-07", schema: { type: "object", title: name } }, warnings: [] });
    return ok({
      artifact: { format: "avro", schema: { type: "record", name, fields: fields.map((f) => ({ name: f, type: f === "total" ? "long" : "string" })) } },
      warnings: [],
    });
  },
};
const deps: EmitDeps = { renderer, validators: [new StructuralAsyncApi3Validator()] };

function unwrap<T>(r: Result<T>): T {
  if (!r.success) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.data;
}
const codeOf = (r: Result<unknown>) => (r.success ? "OK" : r.error.code);

beforeAll(async () => {
  const user = await prisma().user.create({ data: { email: "event-compat@example.test" } });
  ctx = { userId: user.id, userRole: "AUTHOR", assignments: [{ role: "ADMIN", scope: { kind: "GLOBAL" } }], prisma: prisma() };
}, 120_000);
afterAll(async () => {
  await holder.db?.close();
});

/** A fresh domain and product, an entity with its released 1.0.0, and helpers for events under them. */
async function scope() {
  const s = `cp${++n}`;
  const domain = await prisma().domain.create({ data: { name: `dom-${s}`, slug: `dom-${s}`, tenantId: TENANT } });
  const product = await prisma().product.create({ data: { domainId: domain.id, name: "P", slug: `p-${s}` } });

  const entity = async (name: string, fields: string[]) => {
    const e = await prisma().entity.create({
      data: { name, slug: `${name.toLowerCase()}-${s}`, tenantId: TENANT, domainId: domain.id, productId: product.id, ownerId: ctx.userId },
    });
    const v = await prisma().entityVersion.create({
      data: {
        entityId: e.id, major: 1, minor: 0, patch: 0, sequence: 1, stage: "RELEASED", changeKind: "INITIAL", publishedById: ctx.userId,
        releasedAt: new Date(), resolvedSource: `model ${name} {\n  id: string;\n}\n`, fieldSnapshot: [],
      },
    });
    await prisma().entity.update({ where: { id: e.id }, data: { latestVersionId: v.id, hasUnpublishedChanges: false } });
    fieldsByVersion.set(v.id, fields);
    entityOfVersion.set(v.id, name);
    return { id: e.id, versionId: v.id };
  };
  /** A later released version of the same entity: the pin moves forward (a MINOR for the event) with the fields given. */
  const nextVersion = async (entityId: string, minor: number, fields: string[]) => {
    const v = await prisma().entityVersion.create({
      data: {
        entityId, major: 1, minor, patch: 0, sequence: minor + 1, stage: "RELEASED", changeKind: "MINOR", publishedById: ctx.userId,
        releasedAt: new Date(), resolvedSource: "model next {\n  id: string;\n}\n", fieldSnapshot: [],
      },
    });
    await prisma().entity.update({ where: { id: entityId }, data: { latestVersionId: v.id } });
    fieldsByVersion.set(v.id, fields);
    entityOfVersion.set(v.id, "Order");
    return v.id;
  };

  const document = (payload: { id: string; versionId: string }): EventDocument => ({
    ...emptyEventDocument(`orders-${s}`),
    servers: [{ key: "kafka-prod", protocol: "kafka", host: "kafka-prod.internal:9092" }],
    channels: [{ key: "orders", protocols: [{ address: "payments.orders.v1", protocol: "kafka", serverKeys: ["kafka-prod"] }], format: "avro", messageKeys: ["order-created"] }],
    messages: [{ key: "order-created", contentType: "avro/binary", payload: { entityId: payload.id, entityVersionId: payload.versionId }, traitKeys: [] }],
    operations: [{ key: "publishOrderCreated", action: "send", channelKey: "orders", messageKeys: ["order-created"], traitKeys: [] }],
  });
  const event = async (doc: EventDocument, compatibilityMode: string | null = null) => {
    const row = await prisma().eventSpec.create({
      data: { name: `evt-${s}-${++n}`, tenantId: TENANT, domainId: domain.id, productId: product.id, compatibilityMode, document: doc as unknown as Prisma.InputJsonValue },
    });
    return row.id;
  };
  const edit = (eventId: string, doc: EventDocument) =>
    prisma().eventSpec.update({ where: { id: eventId }, data: { document: doc as unknown as Prisma.InputJsonValue, hasUnpublishedChanges: true } });
  const save = (eventId: string, bump?: "MAJOR" | "MINOR" | "PATCH") => publishEvent(eventId, product.id, bump ? { bump } : {}, ctx, deps);
  const release = async (eventId: string) => {
    unwrap(await save(eventId));
    return unwrap(await promoteEvent(eventId, product.id, ctx));
  };
  return { product, entity, nextVersion, document, event, edit, save, release };
}

describe("event payload compatibility (G4, PGlite)", () => {
  it("warns about every header a Git delivery would refuse, without blocking the publish", async () => {
    const sc = await scope();
    const order = await sc.entity("Order", ["id"]);
    const base = sc.document({ id: order.id, versionId: order.versionId });
    const headers = { type: "object", properties: { caseType: { type: "string", description: "Case" }, region: { type: "string" } } };
    const doc: EventDocument = {
      ...base,
      traits: [{ key: "routing", kind: "MESSAGE", spec: { headers } }],
      messages: base.messages.map((m) => ({ ...m, traitKeys: ["routing"] })),
    };
    const id = await sc.event(doc);

    const preview = unwrap(await previewEventPublish(id, sc.product.id, ctx, deps));
    expect(preview.blockers).toEqual([]);
    // jsonb orders the header keys, so the order is not the authored one.
    expect(preview.warnings.filter((w) => w.kind === "GIT_DELIVERY").map((w) => w.message).sort()).toEqual([
      expect.stringMatching(/^Git delivery would refuse this version: Trait \S+, header caseType: a CloudEvents extension name is 2–20 lowercase letters/),
      expect.stringMatching(/^Git delivery would refuse this version: Trait \S+, header region: add a description$/),
    ]);
    expect(unwrap(await sc.save(id)).label).toBe("1.0.0_snapshot");

    const clean = await sc.event(base);
    expect(unwrap(await previewEventPublish(clean, sc.product.id, ctx, deps)).warnings.filter((w) => w.kind === "GIT_DELIVERY")).toEqual([]);
  });

  it("refuses an enforced incompatible payload below MAJOR, accepts it as MAJOR, and stores the reports", async () => {
    const sc = await scope();
    const order = await sc.entity("Order", ["id"]);
    const id = await sc.event(sc.document({ id: order.id, versionId: order.versionId }), "BACKWARD");
    const first = await sc.release(id);
    expect(first.label).toBe("1.0.0");

    const v11 = await sc.nextVersion(order.id, 1, ["id", "total"]);
    await sc.edit(id, sc.document({ id: order.id, versionId: v11 }));

    const refused = await sc.save(id);
    expect(refused.success).toBe(false);
    if (refused.success) throw new Error("unreachable");
    expect(refused.error.code).toBe("INCOMPATIBLE_PAYLOAD");
    expect(refused.error.message).toMatch(/Message "order-created" payload \(avro\) breaks the BACKWARD compatibility policy against v1\.0\.0: .+Publish as a MAJOR version/);

    const major = unwrap(await sc.save(id, "MAJOR"));
    expect(major.label).toBe("2.0.0_snapshot");
    const row = await prisma().eventSpecVersion.findFirstOrThrow({ where: { eventSpecId: id, stage: "SNAPSHOT" }, select: { compatReport: true } });
    const stored = row.compatReport as { payloadCompatibility?: Array<{ message: string; subject: string; report: { compatible: boolean; enforced: boolean } }> };
    expect(stored.payloadCompatibility).toEqual([
      expect.objectContaining({ message: "order-created", subject: "payload", report: expect.objectContaining({ compatible: false, enforced: true }) }),
    ]);
  });

  it("warns, and does not force a bump, for an advisory incompatibility (no mode set)", async () => {
    const sc = await scope();
    const order = await sc.entity("Order", ["id"]);
    const id = await sc.event(sc.document({ id: order.id, versionId: order.versionId }));
    await sc.release(id);

    const v11 = await sc.nextVersion(order.id, 1, ["id", "total"]);
    await sc.edit(id, sc.document({ id: order.id, versionId: v11 }));

    const preview = unwrap(await previewEventPublish(id, sc.product.id, ctx, deps));
    expect(preview.suggestedBump).toBe("MINOR");
    expect(preview.warnings).toEqual([expect.objectContaining({ kind: "PAYLOAD_INCOMPATIBLE", message: expect.stringMatching(/Advisory only: publishing is not blocked/) })]);
    expect(preview.compatibility).toEqual({ mode: null, source: null });
    expect(preview.payloadCompatibility).toHaveLength(1);
    // Advisory: the save goes through at the classified MINOR.
    expect(unwrap(await sc.save(id)).label).toBe("1.1.0_snapshot");
  });
});

describe("pinned entity status (PGlite)", () => {
  it("warns about a deprecated pinned entity and blocks a publish that pins a retired one", async () => {
    const sc = await scope();
    const order = await sc.entity("Order", ["id"]);
    const id = await sc.event(sc.document({ id: order.id, versionId: order.versionId }));
    await sc.release(id);
    const v11 = await sc.nextVersion(order.id, 1, ["id"]);
    await sc.edit(id, sc.document({ id: order.id, versionId: v11 }));

    await prisma().entity.update({ where: { id: order.id }, data: { status: "DEPRECATED" } });
    const deprecated = unwrap(await previewEventPublish(id, sc.product.id, ctx, deps));
    expect(deprecated.warnings).toEqual([expect.objectContaining({ kind: "DEPRECATED_PIN", message: expect.stringMatching(/Order is deprecated/) })]);
    expect(deprecated.blockers).toEqual([]);

    await prisma().entity.update({ where: { id: order.id }, data: { status: "RETIRED" } });
    const retired = unwrap(await previewEventPublish(id, sc.product.id, ctx, deps));
    expect(retired.blockers).toEqual([expect.objectContaining({ kind: "RETIRED_PIN", message: "Order is retired and cannot be pinned by a publish" })]);
    expect(codeOf(await sc.save(id))).toBe("PUBLISH_BLOCKED");
  });
});

describe("event lifecycle (G11, PGlite)", () => {
  it("deprecates, edits, retires, and refuses to reactivate a retired event", async () => {
    const sc = await scope();
    const order = await sc.entity("Order", ["id"]);
    const id = await sc.event(sc.document({ id: order.id, versionId: order.versionId }));

    const deprecated = unwrap(await setEventLifecycle(id, sc.product.id, { status: "DEPRECATED", sunset: "2099-01-01", reason: "moving to v2" }, ctx));
    const today = new Date().toISOString().slice(0, 10);
    expect(deprecated).toEqual({ status: "DEPRECATED", deprecation: { since: today, sunset: "2099-01-01", reason: "moving to v2" } });
    let row = await prisma().eventSpec.findUniqueOrThrow({ where: { id }, select: { status: true, deprecation: true } });
    expect(row.status).toBe("DEPRECATED");
    expect(row.deprecation).toMatchObject({ sunset: "2099-01-01" });

    expect(codeOf(await setEventLifecycle(id, sc.product.id, { status: "DEPRECATED" }, ctx))).toBe("INVALID_TRANSITION");
    expect(unwrap(await setEventLifecycle(id, sc.product.id, { status: "DEPRECATED", sunset: "2099-06-30" }, ctx)).deprecation).toMatchObject({ since: today, sunset: "2099-06-30" });

    unwrap(await setEventLifecycle(id, sc.product.id, { status: "RETIRED" }, ctx));
    row = await prisma().eventSpec.findUniqueOrThrow({ where: { id }, select: { status: true, deprecation: true } });
    expect(row.status).toBe("RETIRED");
    expect(codeOf(await setEventLifecycle(id, sc.product.id, { status: "ACTIVE" }, ctx))).toBe("INVALID_TRANSITION");
  });

  it("names a replacement only from the same tenant", async () => {
    const sc = await scope();
    const order = await sc.entity("Order", ["id"]);
    const id = await sc.event(sc.document({ id: order.id, versionId: order.versionId }));
    const replacement = await sc.event(sc.document({ id: order.id, versionId: order.versionId }));
    expect(codeOf(await setEventLifecycle(id, sc.product.id, { status: "DEPRECATED", sunset: "2099-01-01", replacementEventId: replacement }, ctx))).toBe("OK");
    expect(codeOf(await setEventLifecycle(id, sc.product.id, { status: "DEPRECATED", sunset: "2099-01-01", replacementEventId: id }, ctx))).toBe("VALIDATION_ERROR");
    expect(codeOf(await setEventLifecycle(id, sc.product.id, { status: "DEPRECATED", sunset: "2099-01-01", replacementEventId: "no-such-event" }, ctx))).toBe("VALIDATION_ERROR");
  });
});
