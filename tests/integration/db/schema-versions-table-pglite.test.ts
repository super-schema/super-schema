import { describe, it, expect, vi } from "vitest";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPGlite } from "@/lib/pglite-adapter";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";

vi.mock("@/lib/db", () => ({ prisma: {} }));
import { deployPublished, loadSchemaVersions, loadTargetVersions, publishDraft, saveDraft } from "@/services/schema-versions.store";

// Generated schema versions live in `schema_versions` (migration 20261123100000_schema_versions_table): moved out of entity metadata, a published
// row is immutable, one draft and one deployed version per target.
const NAME = "20261123100000_schema_versions_table";

function migrationsBefore(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "migrations-before-schema-versions-"));
  for (const entry of readdirSync("prisma/migrations", { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== NAME) cpSync(join("prisma/migrations", entry.name), join(dir, entry.name), { recursive: true });
  }
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

async function seed(db: PGlite, metadata: unknown): Promise<void> {
  await db.exec(`
    INSERT INTO "users" ("id","email","updatedAt") VALUES ('u1','u1@example.test',CURRENT_TIMESTAMP);
    INSERT INTO "tenants" ("id","name","slug","updatedAt") VALUES ('t1','T','t1',CURRENT_TIMESTAMP);
  `);
  await db.query(`INSERT INTO "entities" ("id","name","slug","tenantId","ownerId","metadata","updatedAt") VALUES ('e1','E','e','t1','u1',$1::jsonb,CURRENT_TIMESTAMP)`, [JSON.stringify(metadata)]);
}

const sv = (version: number, status: string, extra: Record<string, unknown> = {}) => ({ version, status, output: `v${version}`, generatedAt: "2026-11-01T00:00:00.000Z", entityVersion: version, ...extra });

describe("schema versions table", () => {
  it("moves metadata.schemaVersions into rows, keeps one draft and one deployed per target, and drops the key", async () => {
    const before = migrationsBefore();
    const db = new PGlite();
    try {
      await applyPgliteMigrations(db, before.dir);
      await seed(db, {
        tags: ["keep"],
        schemaVersions: {
          avro: [sv(4, "draft"), sv(3, "deployed", { deployedAt: "2026-11-02T00:00:00.000Z" }), sv(2, "deployed"), sv(1, "published", { compatibility: { mode: "BACKWARD", compatible: true } })],
          "json-schema": [sv(2, "draft"), sv(1, "draft"), { status: "published" }],
        },
      });
      await applyPgliteMigrations(db);
      const rows = await db.query<{ target: string; version: number; status: string; compatibility: unknown }>(`SELECT target, version, status, compatibility FROM "schema_versions" ORDER BY target, version`);
      expect(rows.rows.map((r) => `${r.target}@${r.version}:${r.status}`)).toEqual([
        "avro@1:published", "avro@2:published", "avro@3:deployed", "avro@4:draft", "json-schema@2:draft",
      ]);
      expect(rows.rows[0].compatibility).toEqual({ mode: "BACKWARD", compatible: true });
      const meta = await db.query<{ metadata: Record<string, unknown> }>(`SELECT metadata FROM "entities" WHERE id = 'e1'`);
      expect(meta.rows[0].metadata).toEqual({ tags: ["keep"] });
    } finally {
      await db.close();
      before.cleanup();
    }
  }, 120_000);

  it("stores drafts, publishes, deploys one version at a time, and freezes what is published", async () => {
    const pg = new PGlite();
    await applyPgliteMigrations(pg);
    const prisma = new PrismaClient({ adapter: new PrismaPGlite(pg) });
    try {
      await seed(pg, {});
      const base = { output: "a", generatedAt: new Date().toISOString(), entityVersion: 1 };
      expect((await saveDraft(prisma, "e1", "avro", base)).version).toBe(1);
      // The head draft is rewritten in place: same number.
      expect((await saveDraft(prisma, "e1", "avro", { ...base, output: "b" })).version).toBe(1);
      expect(await publishDraft(prisma, "e1", "avro", 1, { mode: "BACKWARD", enforced: false, compatible: true, checkedAgainst: [], findings: [], checkedAt: "now" })).toBe(true);
      expect(await publishDraft(prisma, "e1", "avro", 1)).toBe(false); // no longer a draft
      expect((await saveDraft(prisma, "e1", "avro", { ...base, output: "c", entityVersion: 2 })).version).toBe(2);
      expect(await publishDraft(prisma, "e1", "avro", 2)).toBe(true);

      expect(await prisma.$transaction((tx) => deployPublished(tx, "e1", "avro", 1))).toBe(true);
      expect(await prisma.$transaction((tx) => deployPublished(tx, "e1", "avro", 2))).toBe(true);
      const avro = await loadTargetVersions(prisma, "e1", "avro");
      expect(avro.map((v) => `${v.version}:${v.status}:${v.output}`)).toEqual(["2:deployed:c", "1:published:b"]);
      expect(avro[1].compatibility).toMatchObject({ mode: "BACKWARD", compatible: true });
      expect(Object.keys(await loadSchemaVersions(prisma, "e1"))).toEqual(["avro"]);

      // A published row cannot change content, cannot go back to draft; a second deployed row is refused by the database.
      await expect(prisma.schemaVersionRecord.updateMany({ where: { entityId: "e1", version: 1 }, data: { output: "tampered" } })).rejects.toThrow(/SCHEMA_VERSION_IMMUTABLE/);
      await expect(prisma.schemaVersionRecord.updateMany({ where: { entityId: "e1", version: 1 }, data: { status: "draft" } })).rejects.toThrow(/SCHEMA_VERSION_IMMUTABLE/);
      await expect(prisma.schemaVersionRecord.updateMany({ where: { entityId: "e1", version: 1 }, data: { status: "deployed" } })).rejects.toThrow();
      // Deleting the entity removes its versions.
      await prisma.entity.delete({ where: { id: "e1" } });
      expect(await prisma.schemaVersionRecord.count()).toBe(0);
    } finally {
      await prisma.$disconnect();
      await pg.close();
    }
  }, 120_000);
});
