import { afterAll, describe, expect, it } from "vitest";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";

const MIGRATION = "20261130100000_platform_code_generators";
const dirs: string[] = [];
let pg: PGlite | undefined;
afterAll(async () => { await pg?.close(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

/** Every migration before the platform code generators one, so tenants can hold per-tenant settings first. */
function migrationsBefore(): string {
  const dir = mkdtempSync(join(tmpdir(), "migrations-"));
  dirs.push(dir);
  for (const name of readdirSync("prisma/migrations")) if (name < MIGRATION || name === "migration_lock.toml") cpSync(join("prisma/migrations", name), join(dir, name), { recursive: true });
  return dir;
}

describe(`migration ${MIGRATION}`, () => {
  it("keeps the settings of a tenant that enabled a generator over a system tenant that saved nothing enabled", async () => {
    pg = new PGlite();
    await applyPgliteMigrations(pg, migrationsBefore());
    const insert = (id: string, isSystem: boolean, settings: object) => pg!.query(
      `INSERT INTO "tenants" (id, name, slug, "isSystem", "deploymentCodeGenerators", "updatedAt") VALUES ($1, $1, $1, $2, $3::jsonb, NOW())`, [id, isSystem, JSON.stringify(settings)]);
    await insert("Acme", true, { enabled: {}, defaults: {}, locked: {} });
    await insert("Globex", false, { enabled: { code: true }, defaults: {}, locked: {}, packagePattern: "org.{product}.{schema}" });
    await insert("Initech", false, {});
    expect(await applyPgliteMigrations(pg)).toEqual([MIGRATION]);
    const rows = await pg.query<{ id: string; settings: unknown }>(`SELECT id, settings FROM "codegen_config"`);
    expect(rows.rows).toEqual([{ id: "global", settings: { enabled: { code: true }, defaults: {}, locked: {}, packagePattern: "org.{product}.{schema}" } }]);
    const column = await pg.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'tenants' AND column_name = 'deploymentCodeGenerators'`);
    expect(column.rows).toEqual([]);
  }, 120000);
});
