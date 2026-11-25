/**
 * An in-memory stand-in for the `schemaVersionRecord` Prisma delegate (table `schema_versions`), for tests that mock `prisma`. Seed it with what
 * the entity's versions are (the shape `metadata.schemaVersions` had: target -> versions, any order); it answers the calls
 * src/services/schema-versions.store.ts makes (findMany / findFirst / create / update / updateMany / count / deleteMany), with the same rules
 * as the database: one draft and one deployed per target is the caller's business, a published row only moves between published and deployed.
 *
 *   const store = schemaVersionStore({ "ent-1": { avro: [{ version: 1, status: "published", ... }] } });
 *   mockPrisma.schemaVersionRecord = store.delegate;
 *   ...
 *   expect(store.versions("ent-1").avro[0].status).toBe("deployed");
 */
import { vi } from "vitest";
import type { SchemaVersion, SchemaVersionsMap } from "@/types/schema-version";

export interface StoredRow {
  id: string;
  entityId: string;
  target: string;
  version: number;
  status: string;
  entityVersion: number;
  output: string;
  files: unknown;
  primaryFile: string | null;
  resolution: unknown;
  fieldTypeMappings: unknown;
  typeOverrideSnapshot: unknown;
  overrideDriftSummary: unknown;
  compatibility: unknown;
  gitCanonicalCommit: string | null;
  gitCanonicalVersion: string | null;
  generatedAt: Date;
  publishedAt: Date | null;
  deployedAt: Date | null;
}

type Where = Record<string, unknown>;
let next = 0;

function rowOf(entityId: string, target: string, v: SchemaVersion): StoredRow {
  return {
    id: `svr-${++next}`, entityId, target, version: v.version, status: v.status, entityVersion: v.entityVersion, output: v.output,
    files: v.files ?? null, primaryFile: v.primaryFile ?? null, resolution: v.resolution ?? null,
    fieldTypeMappings: v.fieldTypeMappings ?? null, typeOverrideSnapshot: v.typeOverrideSnapshot ?? null, overrideDriftSummary: v.overrideDriftSummary ?? null,
    compatibility: v.compatibility ?? null, gitCanonicalCommit: v.gitCanonicalCommit ?? null, gitCanonicalVersion: v.gitCanonicalVersion ?? null,
    generatedAt: new Date(v.generatedAt), publishedAt: v.publishedAt ? new Date(v.publishedAt) : null, deployedAt: v.deployedAt ? new Date(v.deployedAt) : null,
  };
}

function matches(row: StoredRow, where: Where = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    const value = (row as unknown as Record<string, unknown>)[key];
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as { in?: unknown[]; not?: unknown };
      if (c.in) return c.in.includes(value);
      if ("not" in c) return value !== c.not;
    }
    return value === cond;
  });
}

/** Prisma's DbNull and JSON values reach the store as objects; a DbNull reads back as null. */
const clean = (data: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v && typeof v === "object" && (v as object).constructor?.name?.includes("Null") ? null : v]));

function sortRows(rows: StoredRow[], orderBy: unknown): StoredRow[] {
  const keys = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []) as Array<Record<string, "asc" | "desc">>;
  return [...rows].sort((a, b) => {
    for (const key of keys) {
      const [field, dir] = Object.entries(key)[0];
      const x = (a as unknown as Record<string, string | number>)[field];
      const y = (b as unknown as Record<string, string | number>)[field];
      if (x !== y) return (x < y ? -1 : 1) * (dir === "desc" ? -1 : 1);
    }
    return 0;
  });
}

export function schemaVersionStore(seed: Record<string, SchemaVersionsMap> = {}) {
  const rows: StoredRow[] = [];
  for (const [entityId, map] of Object.entries(seed)) for (const [target, list] of Object.entries(map)) for (const v of list) rows.push(rowOf(entityId, target, v));

  const delegate = {
    findMany: vi.fn(async (args: { where?: Where; orderBy?: unknown } = {}) => sortRows(rows.filter((r) => matches(r, args.where)), args.orderBy)),
    findFirst: vi.fn(async (args: { where?: Where; orderBy?: unknown } = {}) => sortRows(rows.filter((r) => matches(r, args.where)), args.orderBy)[0] ?? null),
    count: vi.fn(async (args: { where?: Where } = {}) => rows.filter((r) => matches(r, args.where)).length),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const row = { ...rowOf("", "", { version: 0, status: "draft", output: "", generatedAt: new Date().toISOString(), entityVersion: 0 }), ...clean(data) } as StoredRow;
      rows.push(row);
      return row;
    }),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const row = rows.find((r) => r.id === where.id);
      if (!row) throw new Error("Record to update not found");
      Object.assign(row, clean(data));
      return row;
    }),
    updateMany: vi.fn(async ({ where, data }: { where?: Where; data: Record<string, unknown> }) => {
      const hit = rows.filter((r) => matches(r, where));
      for (const row of hit) Object.assign(row, clean(data));
      return { count: hit.length };
    }),
    deleteMany: vi.fn(async ({ where }: { where?: Where } = {}) => {
      const keep = rows.filter((r) => !matches(r, where));
      const count = rows.length - keep.length;
      rows.splice(0, rows.length, ...keep);
      return { count };
    }),
  };

  /** What the store holds for an entity, as target -> versions newest first (the shape callers read). */
  function versions(entityId: string): SchemaVersionsMap {
    const map: SchemaVersionsMap = {};
    for (const row of sortRows(rows.filter((r) => r.entityId === entityId), [{ target: "asc" }, { version: "desc" }])) {
      (map[row.target] ??= []).push({
        version: row.version, status: row.status as SchemaVersion["status"], output: row.output, entityVersion: row.entityVersion, generatedAt: row.generatedAt.toISOString(),
        ...(row.files ? { files: row.files as SchemaVersion["files"] } : {}),
        ...(row.primaryFile ? { primaryFile: row.primaryFile } : {}),
        ...(row.resolution ? { resolution: row.resolution as SchemaVersion["resolution"] } : {}),
        ...(row.compatibility ? { compatibility: row.compatibility as SchemaVersion["compatibility"] } : {}),
        ...(row.publishedAt ? { publishedAt: row.publishedAt.toISOString() } : {}),
        ...(row.deployedAt ? { deployedAt: row.deployedAt.toISOString() } : {}),
      });
    }
    return map;
  }

  /** Replace everything stored (a test that re-seeds between steps). */
  function reset(next: Record<string, SchemaVersionsMap> = {}) {
    rows.splice(0, rows.length);
    for (const [entityId, map] of Object.entries(next)) for (const [target, list] of Object.entries(map)) for (const v of list) rows.push(rowOf(entityId, target, v));
  }

  return { delegate, rows, versions, reset };
}
