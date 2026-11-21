/**
 * The pinned dependents of an entity's or event's released versions (gap report G9): who uses an older version of it and would move on a new
 * release. The edges are the SchemaReference rows (every pin, role FIELD / PAYLOAD / HEADERS / KEY / MESSAGE, drafts left out). A dependent
 * counts only through its owner's CURRENT release: a pin of an entity version or an event version that is not that owner's latest release is
 * history, not a dependency. A trait's header pin is live, so a trait always counts (it has no owner to tell).
 *
 * Read-only. Used by the release gate (the impact report of a MAJOR release) and by the release notifications (DEPENDENCY_OUTDATED).
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { formatVersionLabel } from "@/lib/entity-versioning/version-math";

type Db = PrismaClient | Prisma.TransactionClient;

export type DependentKind = "ENTITY" | "EVENT" | "TRAIT";

export interface PinnedDependent {
  kind: DependentKind;
  /** The dependent's own id: its entity, its event spec or its trait. */
  id: string;
  name: string;
  /** Who is told: an entity's owner, an event's publisher of its current release; null for a trait. */
  ownerId: string | null;
  /** The pin's role (FIELD, PAYLOAD, HEADERS, KEY, MESSAGE). */
  role: string;
  /** The older version it pins, as a label ("1.2.0"). When it pins several, the highest. */
  pinnedVersion: string;
  pinnedVersionId: string;
}

/** The entity or event whose released versions are pinned. `tenantId` bounds every row read. */
export interface DependencyTarget {
  kind: "ENTITY" | "EVENT";
  id: string;
  tenantId: string;
}

type Version = { id: string; major: number; minor: number; patch: number };
const compareVersion = (a: Version, b: Version): number => a.major - b.major || a.minor - b.minor || a.patch - b.patch;

/**
 * The dependents of the target's RELEASED versions, other than `excludeVersionId` (the release that was just made: a dependent already on it is
 * current). Each dependent appears once, with the highest older version it pins. Sorted by name.
 */
export async function findPinnedDependents(db: Db, target: DependencyTarget, opts: { excludeVersionId?: string } = {}): Promise<PinnedDependent[]> {
  const exclude = opts.excludeVersionId ? { not: opts.excludeVersionId } : undefined;
  const targetVersions: Version[] =
    target.kind === "ENTITY"
      ? await db.entityVersion.findMany({
          where: { entityId: target.id, stage: "RELEASED", entity: { tenantId: target.tenantId }, ...(exclude ? { id: exclude } : {}) },
          select: { id: true, major: true, minor: true, patch: true },
        })
      : await db.eventSpecVersion.findMany({
          where: { eventSpecId: target.id, stage: "RELEASED", eventSpec: { tenantId: target.tenantId }, ...(exclude ? { id: exclude } : {}) },
          select: { id: true, major: true, minor: true, patch: true },
        });
  if (targetVersions.length === 0) return [];
  const byId = new Map(targetVersions.map((v) => [v.id, v]));

  const edges = await db.schemaReference.findMany({
    where: { toKind: target.kind === "ENTITY" ? "ENTITY_VERSION" : "EVENT_SPEC_VERSION", toId: { in: [...byId.keys()] }, isDraft: false },
    select: { fromKind: true, fromId: true, role: true, toId: true },
  });
  if (edges.length === 0) return [];

  const fromVersionIds = edges.filter((e) => e.fromKind === "ENTITY_VERSION").map((e) => e.fromId);
  const fromEventVersionIds = edges.filter((e) => e.fromKind === "EVENT_SPEC_VERSION").map((e) => e.fromId);
  const traitIds = edges.filter((e) => e.fromKind === "TRAIT").map((e) => e.fromId);
  const tenantId = target.tenantId;

  // An entity version counts when it is its entity's current release (the entity's latestVersionId) and the entity is another one of the tenant.
  const entityVersions = fromVersionIds.length
    ? await db.entityVersion.findMany({
        where: { id: { in: fromVersionIds }, stage: "RELEASED" },
        select: { id: true, entityId: true, entity: { select: { id: true, name: true, ownerId: true, tenantId: true, latestVersionId: true } } },
      })
    : [];
  const eventVersions = fromEventVersionIds.length
    ? await db.eventSpecVersion.findMany({
        where: { id: { in: fromEventVersionIds }, stage: "RELEASED" },
        select: { id: true, eventSpecId: true, publishedById: true, eventSpec: { select: { id: true, name: true, tenantId: true, latestVersionId: true } } },
      })
    : [];
  const traits = traitIds.length ? await db.trait.findMany({ where: { id: { in: traitIds }, tenantId }, select: { id: true, name: true } }) : [];

  const found = new Map<string, PinnedDependent>();
  const consider = (dependent: Omit<PinnedDependent, "pinnedVersion" | "pinnedVersionId">, toId: string) => {
    const pinned = byId.get(toId);
    if (!pinned) return;
    const key = `${dependent.kind}:${dependent.id}`;
    const previous = found.get(key);
    const pinnedVersion = formatVersionLabel(pinned);
    if (previous && compareVersion(byId.get(previous.pinnedVersionId)!, pinned) >= 0) return;
    found.set(key, { kind: dependent.kind, id: dependent.id, name: dependent.name, ownerId: dependent.ownerId, role: dependent.role, pinnedVersion, pinnedVersionId: toId });
  };

  const roleOf = new Map<string, Array<{ role: string; toId: string }>>();
  for (const edge of edges) {
    const list = roleOf.get(`${edge.fromKind}:${edge.fromId}`) ?? [];
    list.push({ role: edge.role, toId: edge.toId });
    roleOf.set(`${edge.fromKind}:${edge.fromId}`, list);
  }
  const pinsOf = (fromKind: string, fromId: string) => roleOf.get(`${fromKind}:${fromId}`) ?? [];

  for (const version of entityVersions) {
    const owner = version.entity;
    if (owner.tenantId !== tenantId || owner.latestVersionId !== version.id) continue;
    if (target.kind === "ENTITY" && owner.id === target.id) continue;
    for (const pin of pinsOf("ENTITY_VERSION", version.id)) {
      consider({ kind: "ENTITY", id: owner.id, name: owner.name, ownerId: owner.ownerId, role: pin.role }, pin.toId);
    }
  }
  for (const version of eventVersions) {
    const owner = version.eventSpec;
    if (owner.tenantId !== tenantId || owner.latestVersionId !== version.id) continue;
    if (target.kind === "EVENT" && owner.id === target.id) continue;
    for (const pin of pinsOf("EVENT_SPEC_VERSION", version.id)) {
      consider({ kind: "EVENT", id: owner.id, name: owner.name, ownerId: version.publishedById, role: pin.role }, pin.toId);
    }
  }
  for (const trait of traits) {
    for (const pin of pinsOf("TRAIT", trait.id)) {
      consider({ kind: "TRAIT", id: trait.id, name: trait.name, ownerId: null, role: pin.role }, pin.toId);
    }
  }

  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
