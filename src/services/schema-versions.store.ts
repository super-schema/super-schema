/**
 * The generated schema versions of entities (`schema_versions`, migration 20261123100000_schema_versions_table). Each target's versions are read
 * as a list newest first (`SchemaVersion`, src/types/schema-version.ts), the shape every caller used when they lived in entity metadata.
 *
 * Rules the database enforces: one row per (entity, target, version); at most one draft and one deployed version per target; a published or
 * deployed row is immutable except for moving between published and deployed.
 */
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import type { CompatibilityReport } from "@/lib/compatibility/types";
import type { SchemaVersion, SchemaVersionsMap } from "@/types/schema-version";

type Db = PrismaClient | Prisma.TransactionClient;
type Row = Prisma.SchemaVersionRecordGetPayload<object>;

/** A JSON column's value: a rewritten draft that no longer has one stores SQL NULL. */
const json = (value: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull => (value === undefined || value === null ? Prisma.DbNull : (value as Prisma.InputJsonValue));
const iso = (d: Date | null | undefined): string | undefined => (d ? d.toISOString() : undefined);

/** A row as the `SchemaVersion` callers read. */
export function toSchemaVersion(row: Row): SchemaVersion {
  return {
    version: row.version,
    status: row.status as SchemaVersion["status"],
    output: row.output,
    generatedAt: row.generatedAt.toISOString(),
    entityVersion: row.entityVersion,
    ...(row.files ? { files: row.files as unknown as SchemaVersion["files"] } : {}),
    ...(row.primaryFile ? { primaryFile: row.primaryFile } : {}),
    ...(row.resolution ? { resolution: row.resolution as unknown as SchemaVersion["resolution"] } : {}),
    ...(row.fieldTypeMappings ? { fieldTypeMappings: row.fieldTypeMappings as unknown as SchemaVersion["fieldTypeMappings"] } : {}),
    ...(row.typeOverrideSnapshot ? { typeOverrideSnapshot: row.typeOverrideSnapshot as unknown as SchemaVersion["typeOverrideSnapshot"] } : {}),
    ...(row.overrideDriftSummary ? { overrideDriftSummary: row.overrideDriftSummary as unknown as SchemaVersion["overrideDriftSummary"] } : {}),
    ...(row.compatibility ? { compatibility: row.compatibility as unknown as CompatibilityReport } : {}),
    ...(row.gitCanonicalCommit ? { gitCanonicalCommit: row.gitCanonicalCommit } : {}),
    ...(row.gitCanonicalVersion ? { gitCanonicalVersion: row.gitCanonicalVersion } : {}),
    ...(iso(row.publishedAt) ? { publishedAt: iso(row.publishedAt) } : {}),
    ...(iso(row.deployedAt) ? { deployedAt: iso(row.deployedAt) } : {}),
  };
}

/** Every target's versions of an entity, newest first. */
export async function loadSchemaVersions(db: Db, entityId: string): Promise<SchemaVersionsMap> {
  const rows = await db.schemaVersionRecord.findMany({ where: { entityId }, orderBy: [{ target: "asc" }, { version: "desc" }] });
  const map: SchemaVersionsMap = {};
  for (const row of rows) (map[row.target] ??= []).push(toSchemaVersion(row));
  return map;
}

/** One target's versions, newest first. */
export async function loadTargetVersions(db: Db, entityId: string, target: string): Promise<SchemaVersion[]> {
  const rows = await db.schemaVersionRecord.findMany({ where: { entityId, target }, orderBy: { version: "desc" } });
  return rows.map(toSchemaVersion);
}

/** Each listed entity's versions, by entity id (entities without versions are absent). */
export async function loadSchemaVersionsOf(db: Db, entityIds: readonly string[]): Promise<Map<string, SchemaVersionsMap>> {
  if (entityIds.length === 0) return new Map();
  const rows = await db.schemaVersionRecord.findMany({ where: { entityId: { in: [...entityIds] } }, orderBy: [{ target: "asc" }, { version: "desc" }] });
  const out = new Map<string, SchemaVersionsMap>();
  for (const row of rows) {
    const map = out.get(row.entityId) ?? {};
    (map[row.target] ??= []).push(toSchemaVersion(row));
    out.set(row.entityId, map);
  }
  return out;
}

/**
 * Which targets each listed entity has a published (or deployed) version of, by the entity version it was generated from:
 * entity id -> entity version sequence -> targets. Target names and numbers only, never a file or an output.
 */
export async function loadPublishedTargets(db: Db, entityIds: readonly string[]): Promise<Map<string, Map<number, Set<string>>>> {
  const out = new Map<string, Map<number, Set<string>>>();
  if (entityIds.length === 0) return out;
  const rows = await db.schemaVersionRecord.findMany({ where: { entityId: { in: [...entityIds] }, status: { in: ["published", "deployed"] } }, select: { entityId: true, target: true, entityVersion: true } });
  for (const row of rows) {
    const byVersion = out.get(row.entityId) ?? new Map<number, Set<string>>();
    const targets = byVersion.get(row.entityVersion) ?? new Set<string>();
    targets.add(row.target);
    byVersion.set(row.entityVersion, targets);
    out.set(row.entityId, byVersion);
  }
  return out;
}

function content(version: SchemaVersion) {
  return {
    entityVersion: version.entityVersion,
    output: version.output,
    files: json(version.files),
    primaryFile: version.primaryFile ?? null,
    resolution: json(version.resolution),
    fieldTypeMappings: json(version.fieldTypeMappings),
    typeOverrideSnapshot: json(version.typeOverrideSnapshot),
    overrideDriftSummary: json(version.overrideDriftSummary),
    generatedAt: new Date(version.generatedAt),
  };
}

/**
 * Stores a generation as the target's draft: it rewrites the head draft in place when there is one (same number), else adds the next number.
 * Returns the version as stored.
 */
export async function saveDraft(db: Db, entityId: string, target: string, version: Omit<SchemaVersion, "version" | "status">): Promise<SchemaVersion> {
  const head = await db.schemaVersionRecord.findFirst({ where: { entityId, target }, orderBy: { version: "desc" } });
  const draft = { ...version, version: 0, status: "draft" as const };
  if (head?.status === "draft") {
    const row = await db.schemaVersionRecord.update({ where: { id: head.id }, data: content(draft) });
    return toSchemaVersion(row);
  }
  const row = await db.schemaVersionRecord.create({ data: { entityId, target, version: (head?.version ?? 0) + 1, status: "draft", ...content(draft) } });
  return toSchemaVersion(row);
}

/** Inserts a version as it is (GitOps artifacts, imports): the caller gives its number and status. */
export async function insertVersion(db: Db, entityId: string, target: string, version: SchemaVersion): Promise<void> {
  await db.schemaVersionRecord.create({
    data: {
      entityId, target, version: version.version, status: version.status, ...content(version),
      compatibility: json(version.compatibility),
      gitCanonicalCommit: version.gitCanonicalCommit ?? null,
      gitCanonicalVersion: version.gitCanonicalVersion ?? null,
      publishedAt: version.publishedAt ? new Date(version.publishedAt) : null,
      deployedAt: version.deployedAt ? new Date(version.deployedAt) : null,
    },
  });
}

/** Publishes a draft, recording its compatibility verdict. False when the version is not a draft of the target (nothing written). */
export async function publishDraft(db: Db, entityId: string, target: string, version: number, compatibility?: CompatibilityReport): Promise<boolean> {
  const updated = await db.schemaVersionRecord.updateMany({
    where: { entityId, target, version, status: "draft" },
    data: { status: "published", publishedAt: new Date(), ...(compatibility ? { compatibility: compatibility as unknown as Prisma.InputJsonValue } : {}) },
  });
  return updated.count === 1;
}

/**
 * Deploys a published version: the target's deployed version (if another) goes back to published first, so there is one deployed version
 * per target. False when the version is not published (nothing written). Run inside a transaction.
 */
export async function deployPublished(db: Db, entityId: string, target: string, version: number): Promise<boolean> {
  const row = await db.schemaVersionRecord.findFirst({ where: { entityId, target, version }, select: { id: true, status: true } });
  if (!row || row.status !== "published") return false;
  await db.schemaVersionRecord.updateMany({ where: { entityId, target, status: "deployed" }, data: { status: "published" } });
  await db.schemaVersionRecord.update({ where: { id: row.id }, data: { status: "deployed", deployedAt: new Date() } });
  return true;
}
