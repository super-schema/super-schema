import { describe, expect, it } from "vitest";
import { findPinnedDependents } from "@/services/schema-dependents.service";

// An in-memory stand-in for the Prisma delegates the finder reads. Each `where` clause it honours is the one the finder sends; anything else
// would be a bug in the finder, so the fake matches only those shapes.

type Ref = { id: string; name: string; tenantId: string; ownerId?: string; latestVersionId?: string | null };

interface Fixture {
  /** Released or snapshot versions of entities: `entity` is the owner row the finder reads. */
  entityVersions: Array<{ id: string; entityId: string; major: number; minor: number; patch: number; stage: string; entity: Ref }>;
  eventVersions: Array<{ id: string; eventSpecId: string; major: number; minor: number; patch: number; stage: string; publishedById: string; eventSpec: Ref }>;
  traits: Array<{ id: string; name: string; tenantId: string }>;
  edges: Array<{ fromKind: string; fromId: string; role: string; toKind: string; toId: string; isDraft: boolean }>;
}

function fakeDb(f: Fixture) {
  const inList = (value: string, list: unknown) => Array.isArray((list as { in?: string[] }).in) && (list as { in: string[] }).in.includes(value);
  return {
    entityVersion: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        if (where.entityId !== undefined) {
          return f.entityVersions
            .filter((v) => v.entityId === where.entityId && v.stage === where.stage && v.entity.tenantId === (where.entity as { tenantId: string }).tenantId)
            .filter((v) => where.id === undefined || (where.id as { not: string }).not !== v.id)
            .map(({ id, major, minor, patch }) => ({ id, major, minor, patch }));
        }
        return f.entityVersions.filter((v) => inList(v.id, where.id) && v.stage === where.stage);
      },
    },
    eventSpecVersion: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        if (where.eventSpecId !== undefined) {
          return f.eventVersions
            .filter((v) => v.eventSpecId === where.eventSpecId && v.stage === where.stage && v.eventSpec.tenantId === (where.eventSpec as { tenantId: string }).tenantId)
            .filter((v) => where.id === undefined || (where.id as { not: string }).not !== v.id)
            .map(({ id, major, minor, patch }) => ({ id, major, minor, patch }));
        }
        return f.eventVersions.filter((v) => inList(v.id, where.id) && v.stage === where.stage);
      },
    },
    trait: {
      findMany: async ({ where }: { where: { id: { in: string[] }; tenantId: string } }) =>
        f.traits.filter((t) => where.id.in.includes(t.id) && t.tenantId === where.tenantId),
    },
    schemaReference: {
      findMany: async ({ where }: { where: { toKind: string; toId: { in: string[] }; isDraft: boolean } }) =>
        f.edges.filter((e) => e.toKind === where.toKind && where.toId.in.includes(e.toId) && e.isDraft === where.isDraft),
    },
  } as unknown as Parameters<typeof findPinnedDependents>[0];
}

const TENANT = "t1";
const v = (id: string, entityId: string, label: string, stage = "RELEASED", owner: Partial<Ref> = {}) => {
  const [major, minor, patch] = label.split(".").map(Number);
  return {
    id, entityId, major, minor, patch, stage,
    entity: { id: entityId, name: `E-${entityId}`, tenantId: TENANT, ownerId: "owner-" + entityId, latestVersionId: null, ...owner } as Ref,
  };
};

describe("findPinnedDependents", () => {
  it("reports a dependent whose current release pins an older release of the target, with that pin's version", () => {
    const target = v("target-1", "E", "1.0.0");
    const newer = v("target-2", "E", "2.0.0");
    const dependent = v("dep-1", "D", "3.0.0", "RELEASED", { latestVersionId: "dep-1" });
    const fixture: Fixture = {
      entityVersions: [target, newer, dependent],
      eventVersions: [],
      traits: [],
      edges: [{ fromKind: "ENTITY_VERSION", fromId: "dep-1", role: "FIELD", toKind: "ENTITY_VERSION", toId: "target-1", isDraft: false }],
    };
    return findPinnedDependents(fakeDb(fixture), { kind: "ENTITY", id: "E", tenantId: TENANT }, { excludeVersionId: "target-2" }).then((deps) => {
      expect(deps).toEqual([
        { kind: "ENTITY", id: "D", name: "E-D", ownerId: "owner-D", role: "FIELD", pinnedVersion: "1.0.0", pinnedVersionId: "target-1" },
      ]);
    });
  });

  it("does not count a pin from a version that is not its owner's current release (history is not a dependency)", async () => {
    const dependentOld = v("dep-old", "D", "1.0.0", "RELEASED", { latestVersionId: "dep-new" });
    const fixture: Fixture = {
      entityVersions: [v("target-1", "E", "1.0.0"), dependentOld],
      eventVersions: [],
      traits: [],
      edges: [{ fromKind: "ENTITY_VERSION", fromId: "dep-old", role: "FIELD", toKind: "ENTITY_VERSION", toId: "target-1", isDraft: false }],
    };
    expect(await findPinnedDependents(fakeDb(fixture), { kind: "ENTITY", id: "E", tenantId: TENANT })).toEqual([]);
  });

  it("ignores draft pins, snapshot dependents, and pins of the release that was just made", async () => {
    const fixture: Fixture = {
      entityVersions: [v("target-1", "E", "1.0.0"), v("target-2", "E", "2.0.0"), v("dep-snap", "D", "1.0.0", "SNAPSHOT", { latestVersionId: "dep-snap" })],
      eventVersions: [],
      traits: [],
      edges: [
        { fromKind: "ENTITY_VERSION", fromId: "dep-snap", role: "FIELD", toKind: "ENTITY_VERSION", toId: "target-1", isDraft: false },
        { fromKind: "ENTITY_VERSION", fromId: "dep-snap", role: "FIELD", toKind: "ENTITY_VERSION", toId: "target-2", isDraft: true },
      ],
    };
    expect(await findPinnedDependents(fakeDb(fixture), { kind: "ENTITY", id: "E", tenantId: TENANT }, { excludeVersionId: "target-2" })).toEqual([]);
  });

  it("keeps a dependent once, with the highest older version it pins", async () => {
    const fixture: Fixture = {
      entityVersions: [v("target-1", "E", "1.0.0"), v("target-2", "E", "1.5.0"), v("target-3", "E", "2.0.0"), v("dep", "D", "1.0.0", "RELEASED", { latestVersionId: "dep" })],
      eventVersions: [],
      traits: [],
      edges: [
        { fromKind: "ENTITY_VERSION", fromId: "dep", role: "FIELD", toKind: "ENTITY_VERSION", toId: "target-1", isDraft: false },
        { fromKind: "ENTITY_VERSION", fromId: "dep", role: "PAYLOAD", toKind: "ENTITY_VERSION", toId: "target-2", isDraft: false },
      ],
    };
    const deps = await findPinnedDependents(fakeDb(fixture), { kind: "ENTITY", id: "E", tenantId: TENANT }, { excludeVersionId: "target-3" });
    expect(deps).toHaveLength(1);
    expect(deps[0]).toMatchObject({ id: "D", pinnedVersion: "1.5.0", pinnedVersionId: "target-2", role: "PAYLOAD" });
  });

  it("never reports a dependent of another tenant, nor the target itself", async () => {
    const foreign = { ...v("dep-x", "X", "1.0.0", "RELEASED", { latestVersionId: "dep-x" }), entity: { id: "X", name: "X", tenantId: "t2", ownerId: "o", latestVersionId: "dep-x" } as Ref };
    const selfPin = v("self", "E", "2.0.0", "RELEASED", { latestVersionId: "self" });
    const fixture: Fixture = {
      entityVersions: [v("target-1", "E", "1.0.0"), v("target-2", "E", "2.0.0"), foreign, selfPin],
      eventVersions: [],
      traits: [],
      edges: [
        { fromKind: "ENTITY_VERSION", fromId: "dep-x", role: "FIELD", toKind: "ENTITY_VERSION", toId: "target-1", isDraft: false },
        { fromKind: "ENTITY_VERSION", fromId: "self", role: "FIELD", toKind: "ENTITY_VERSION", toId: "target-1", isDraft: false },
      ],
    };
    expect(await findPinnedDependents(fakeDb(fixture), { kind: "ENTITY", id: "E", tenantId: TENANT }, { excludeVersionId: "target-2" })).toEqual([]);
  });

  it("finds event dependents (owned by their current release's publisher) and trait dependents (no owner)", async () => {
    const eventRow = {
      id: "ev-v2", eventSpecId: "ev", major: 2, minor: 0, patch: 0, stage: "RELEASED", publishedById: "publisher-1",
      eventSpec: { id: "ev", name: "orders", tenantId: TENANT, latestVersionId: "ev-v2" },
    };
    const fixture: Fixture = {
      entityVersions: [v("target-1", "E", "1.0.0"), v("target-2", "E", "2.0.0")],
      eventVersions: [eventRow],
      traits: [{ id: "trait-1", name: "audited", tenantId: TENANT }],
      edges: [
        { fromKind: "EVENT_SPEC_VERSION", fromId: "ev-v2", role: "PAYLOAD", toKind: "ENTITY_VERSION", toId: "target-1", isDraft: false },
        { fromKind: "TRAIT", fromId: "trait-1", role: "HEADERS", toKind: "ENTITY_VERSION", toId: "target-1", isDraft: false },
      ],
    };
    const deps = await findPinnedDependents(fakeDb(fixture), { kind: "ENTITY", id: "E", tenantId: TENANT }, { excludeVersionId: "target-2" });
    // Sorted by name: "audited" (the trait) before "orders" (the event).
    expect(deps.map((d) => [d.kind, d.id, d.ownerId, d.pinnedVersion])).toEqual([
      ["TRAIT", "trait-1", null, "1.0.0"],
      ["EVENT", "ev", "publisher-1", "1.0.0"],
    ]);
  });

  it("answers nothing when the target has no release to pin", async () => {
    const fixture: Fixture = { entityVersions: [v("snap", "E", "1.0.0", "SNAPSHOT")], eventVersions: [], traits: [], edges: [] };
    expect(await findPinnedDependents(fakeDb(fixture), { kind: "ENTITY", id: "E", tenantId: TENANT })).toEqual([]);
  });
});
