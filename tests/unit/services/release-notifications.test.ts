import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceContext } from "@/types/service-context";
import { WEBHOOK_EVENT_TYPES } from "@/types/schemas/webhook";
import { NotificationType } from "@/types/schemas/notification";

// Release notifications (G9): the webhook payloads and the in-app notices of a release, and of the pinned dependents it leaves behind.
// The database is a small in-memory fake; dispatch and in-app writes are recorded, not sent.

const h = vi.hoisted(() => ({
  entityVersion: new Map<string, Record<string, unknown>>(),
  eventVersion: new Map<string, Record<string, unknown>>(),
  entities: new Map<string, Record<string, unknown>>(),
  dependentVersions: [] as Array<Record<string, unknown>>,
  edges: [] as Array<Record<string, unknown>>,
  targetVersions: [] as Array<Record<string, unknown>>,
  dispatched: [] as Array<{ event: string; data: Record<string, unknown> }>,
  notifications: [] as Array<{ userId: string; type: string; title: string; body: string }>,
  dispatchFails: false,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    entityVersion: {
      findUnique: async ({ where }: { where: { id: string } }) => h.entityVersion.get(where.id) ?? null,
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        if (where.entityId !== undefined) return h.targetVersions;
        return h.dependentVersions;
      },
      findFirst: async () => null,
    },
    eventSpecVersion: {
      findUnique: async ({ where }: { where: { id: string } }) => h.eventVersion.get(where.id) ?? null,
      findMany: async () => [],
      findFirst: async () => null,
    },
    entity: {
      findUnique: async ({ where }: { where: { id: string } }) => h.entities.get(where.id) ?? null,
    },
    eventSpec: { findUnique: async () => null },
    schemaReference: {
      findMany: async ({ where }: { where: { toKind: string; toId: { in: string[] }; isDraft: boolean } }) =>
        h.edges.filter((e) => where.toId.in.includes(e.toId as string)),
    },
    trait: { findMany: async () => [] },
    userRole: { findMany: async () => [] },
    governanceRequest: { findUnique: async () => null },
  },
}));

vi.mock("@/services/webhook.service", () => ({
  dispatchEvent: async (payload: { event: string; data: Record<string, unknown> }) => {
    if (h.dispatchFails) throw new Error("webhook transport down");
    h.dispatched.push({ event: payload.event, data: payload.data });
  },
}));

vi.mock("@/services/notification.service", () => ({
  createNotification: async ({ userId, type, title, body }: { userId: string; type: string; title: string; body: string }) => {
    h.notifications.push({ userId, type, title, body });
    return { success: true, data: {} };
  },
}));

// Every user who asks is a steward of the tenant: the in-app notices reach them.
vi.mock("@/lib/access/granter", () => ({
  loadActorAssignments: async (_db: unknown, userId: string) =>
    userId === "gone" ? null : [{ role: "STEWARD", scope: { kind: "TENANT", tenantId: "t1" } }],
}));

import { notifyVersionReleased } from "@/services/notification.triggers";

const TENANT = "t1";
const ctx = (userId: string): ServiceContext => ({ userId, userRole: "STEWARD", assignments: [], prisma: {} as never });

function release(over: Partial<Record<string, unknown>> = {}) {
  return {
    major: 2, minor: 0, patch: 0, changeKind: "MAJOR", compatReport: { reasons: ["removed field \"email\""], referencedVersions: [] },
    entity: { id: "E", name: "Customer", tenantId: TENANT, ownerId: "owner-E", domainId: "d1", productId: "p1", product: { domainId: "d1" } },
    ...over,
  };
}

beforeEach(() => {
  h.entityVersion.clear();
  h.eventVersion.clear();
  h.entities.clear();
  h.dependentVersions = [];
  h.edges = [];
  h.targetVersions = [];
  h.dispatched = [];
  h.notifications = [];
  h.dispatchFails = false;
  h.entityVersion.set("v2", release());
  h.entities.set("D", { id: "D", tenantId: TENANT, domainId: "d1", productId: "p2", product: { domainId: "d1" } });
});

describe("notifyVersionReleased — webhooks", () => {
  it("dispatches schema.version.released with the release's facts, and nothing breaking for a MINOR release", async () => {
    h.entityVersion.set("v2", release({ major: 1, minor: 1, changeKind: "MINOR", compatReport: { reasons: ["added field \"nickname\""] } }));
    await notifyVersionReleased("ENTITY", "v2", ctx("releaser"));
    expect(h.dispatched.map((d) => d.event)).toEqual(["schema.version.released"]);
    expect(h.dispatched[0].data).toEqual({
      tenantId: TENANT, kind: "entity", id: "E", name: "Customer", version: "1.1.0", changeKind: "MINOR", reasons: ['added field "nickname"'],
    });
  });

  it("adds schema.breaking_change to the release for a MAJOR one", async () => {
    await notifyVersionReleased("ENTITY", "v2", ctx("releaser"));
    expect(h.dispatched.map((d) => d.event)).toEqual(["schema.version.released", "schema.breaking_change"]);
    expect(h.dispatched[1].data).toMatchObject({ version: "2.0.0", changeKind: "MAJOR", reasons: ['removed field "email"'] });
  });

  it("tells an event release the same way, with the event as the kind and no in-app notice (it has no owner)", async () => {
    h.eventVersion.set("ev2", {
      major: 2, minor: 0, patch: 0, changeKind: "MAJOR", compatReport: { reasons: ["message removed"] },
      eventSpec: { id: "ev", name: "orders", tenantId: TENANT, domainId: "d1", productId: "p1", product: { domainId: "d1" } },
    });
    await notifyVersionReleased("EVENT", "ev2", ctx("releaser"));
    expect(h.dispatched.map((d) => d.event)).toEqual(["schema.version.released", "schema.breaking_change"]);
    expect(h.dispatched[0].data).toMatchObject({ kind: "event", id: "ev", name: "orders", version: "2.0.0" });
    expect(h.notifications).toEqual([]);
  });

  it("caps the reasons it sends", async () => {
    h.entityVersion.set("v2", release({ compatReport: { reasons: Array.from({ length: 30 }, (_, i) => `r${i}`) } }));
    await notifyVersionReleased("ENTITY", "v2", ctx("releaser"));
    expect((h.dispatched[0].data.reasons as string[]).length).toBe(20);
  });

  it("a failing webhook transport does not stop the in-app notices, and never throws", async () => {
    h.dispatchFails = true;
    h.targetVersions = [];
    await expect(notifyVersionReleased("ENTITY", "v2", ctx("releaser"))).resolves.toBeUndefined();
    // The owner was still told (the dispatch failure is caught inside the webhook path, the notice goes on).
    expect(h.notifications.map((n) => n.type)).toEqual(["VERSION_RELEASED"]);
  });
});

describe("notifyVersionReleased — the owner and the outdated dependents", () => {
  it("tells the owner of the entity unless the owner made the release", async () => {
    await notifyVersionReleased("ENTITY", "v2", ctx("releaser"));
    expect(h.notifications[0]).toMatchObject({ userId: "owner-E", type: "VERSION_RELEASED", title: "Customer v2.0.0 released (MAJOR)" });

    h.notifications = [];
    await notifyVersionReleased("ENTITY", "v2", ctx("owner-E"));
    expect(h.notifications.filter((n) => n.type === "VERSION_RELEASED")).toEqual([]);
  });

  it("tells each dependent pinned to an older version: an in-app notice to its owner and schema.dependency.outdated", async () => {
    // Checkout (entity D) is on its current release and pins Customer 1.0.0; the release just made is 2.0.0.
    h.dependentVersions = [{ id: "d-v3", major: 3, minor: 0, patch: 0, stage: "RELEASED", entity: { id: "D", name: "Checkout", tenantId: TENANT, ownerId: "owner-D", latestVersionId: "d-v3" } }];
    h.edges = [{ fromKind: "ENTITY_VERSION", fromId: "d-v3", role: "FIELD", toKind: "ENTITY_VERSION", toId: "t-v1", isDraft: false }];
    h.targetVersions = [{ id: "t-v1", major: 1, minor: 0, patch: 0 }];

    await notifyVersionReleased("ENTITY", "v2", ctx("releaser"));

    const outdated = h.dispatched.find((d) => d.event === "schema.dependency.outdated");
    expect(outdated?.data).toEqual({
      tenantId: TENANT, entityId: "E", entityName: "Customer", version: "2.0.0", changeKind: "MAJOR",
      dependentKind: "entity", dependentId: "D", dependentName: "Checkout", pinnedVersion: "1.0.0",
    });
    const notice = h.notifications.find((n) => n.type === "DEPENDENCY_OUTDATED");
    expect(notice).toMatchObject({
      userId: "owner-D",
      title: "Customer v2.0.0 released (MAJOR); Checkout pins v1.0.0",
    });
    expect(notice?.body).toContain("Checkout pins Customer v1.0.0");
  });

  it("names the notification types the release uses", () => {
    expect(NotificationType.options).toEqual(expect.arrayContaining(["VERSION_RELEASED", "DEPENDENCY_OUTDATED"]));
  });
});

describe("webhook event types", () => {
  it("lists the release events an endpoint can subscribe to", () => {
    expect(WEBHOOK_EVENT_TYPES).toEqual(expect.arrayContaining(["schema.version.released", "schema.breaking_change", "schema.dependency.outdated"]));
  });
});
