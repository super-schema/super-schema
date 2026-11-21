import { describe, it, expect } from "vitest";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";

// Every field keeps a Protobuf number for life (migration 20261120100000_protobuf_field_numbers): the backfill gives unnumbered fields the
// number generation already gave them, the trigger numbers new ones past every number a version froze.
const NAME = "20261120100000_protobuf_field_numbers";

function migrationsBefore(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "migrations-before-field-numbers-"));
  for (const entry of readdirSync("prisma/migrations", { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== NAME) cpSync(join("prisma/migrations", entry.name), join(dir, entry.name), { recursive: true });
  }
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

async function seedEntity(db: PGlite, id: string): Promise<void> {
  await db.exec(`
    INSERT INTO "users" ("id","email","updatedAt") VALUES ('u-${id}','${id}@example.test',CURRENT_TIMESTAMP) ON CONFLICT DO NOTHING;
    INSERT INTO "tenants" ("id","name","slug","updatedAt") VALUES ('t-${id}','T ${id}','t-${id}',CURRENT_TIMESTAMP) ON CONFLICT DO NOTHING;
    INSERT INTO "entities" ("id","name","slug","tenantId","ownerId","updatedAt") VALUES ('${id}','E ${id}','e-${id}','t-${id}','u-${id}',CURRENT_TIMESTAMP);
  `);
}
const insertField = (db: PGlite, entityId: string, name: string, sortOrder: number, fieldNumber: number | null) =>
  db.query(
    `INSERT INTO "fields" ("id","entityId","name","slug","type","sortOrder","fieldNumber","updatedAt") VALUES ($1,$2,$3,$3,'string',$4,$5,CURRENT_TIMESTAMP)`,
    [`${entityId}-${name}`, entityId, name, sortOrder, fieldNumber]
  );
async function numbers(db: PGlite, entityId: string): Promise<Record<string, number | null>> {
  const res = await db.query<{ name: string; fieldNumber: number | null }>(`SELECT name, "fieldNumber" FROM "fields" WHERE "entityId" = $1 ORDER BY "sortOrder"`, [entityId]);
  return Object.fromEntries(res.rows.map((r) => [r.name, r.fieldNumber]));
}

describe("Protobuf field numbers migration", () => {
  it("backfills each unnumbered field with the number generation gave it, and the next free one on a collision", async () => {
    const before = migrationsBefore();
    const db = new PGlite();
    try {
      await applyPgliteMigrations(db, before.dir);
      await seedEntity(db, "positional");
      await insertField(db, "positional", "a", 0, null);
      await insertField(db, "positional", "b", 1, null);
      await insertField(db, "positional", "c", 2, null);
      await seedEntity(db, "mixed");
      await insertField(db, "mixed", "x", 0, null); // position 1 is free → 1
      await insertField(db, "mixed", "y", 1, 2); // stored
      await insertField(db, "mixed", "z", 2, 7); // stored
      await insertField(db, "mixed", "w", 3, null); // position 4 is free → 4
      await seedEntity(db, "collide");
      await insertField(db, "collide", "p", 0, 2); // stored 2
      await insertField(db, "collide", "q", 1, null); // position 2 is taken → next free (3)

      await applyPgliteMigrations(db);

      expect(await numbers(db, "positional")).toEqual({ a: 1, b: 2, c: 3 });
      expect(await numbers(db, "mixed")).toEqual({ x: 1, y: 2, z: 7, w: 4 });
      expect(await numbers(db, "collide")).toEqual({ p: 2, q: 3 });
    } finally {
      await db.close();
      before.cleanup();
    }
  }, 120_000);

  it("numbers new fields past every number a version froze, and keeps a number an update clears", async () => {
    const db = new PGlite();
    try {
      await applyPgliteMigrations(db);
      await seedEntity(db, "history");
      await insertField(db, "history", "id", 0, null);
      await insertField(db, "history", "email", 1, null);
      expect(await numbers(db, "history")).toEqual({ id: 1, email: 2 });

      // A released version froze a third field (number 3) that the draft has since deleted: 3 stays retired.
      await db.query(
        `INSERT INTO "entity_versions" ("id","entityId","major","minor","sequence","resolvedSource","fieldSnapshot","changeKind","publishedById","releasedAt","releasedById")
         VALUES ('v1','history',1,0,1,'',$1::jsonb,'INITIAL','u-history',CURRENT_TIMESTAMP,'u-history')`,
        [JSON.stringify([{ name: "id", fieldNumber: 1 }, { name: "email", fieldNumber: 2 }, { name: "phone", fieldNumber: 3 }])]
      );
      await insertField(db, "history", "mobile", 2, null);
      expect((await numbers(db, "history")).mobile).toBe(4);

      await db.exec(`UPDATE "fields" SET "fieldNumber" = NULL WHERE id = 'history-email'`);
      expect((await numbers(db, "history")).email).toBe(2);
    } finally {
      await db.close();
    }
  }, 120_000);

  it("skips Protobuf's reserved range 19000-19999", async () => {
    const db = new PGlite();
    try {
      await applyPgliteMigrations(db);
      await seedEntity(db, "range");
      await insertField(db, "range", "high", 0, 18999);
      await insertField(db, "range", "next", 1, null);
      expect((await numbers(db, "range")).next).toBe(20000);
    } finally {
      await db.close();
    }
  }, 120_000);
});
