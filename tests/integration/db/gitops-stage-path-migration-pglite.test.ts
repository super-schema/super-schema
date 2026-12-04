import { afterAll, describe, expect, it } from "vitest";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";

const MIGRATION = "20261204100000_config_in_git";
const dirs: string[] = [];
let pg: PGlite | undefined;
afterAll(async () => { await pg?.close(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function migrationsBefore(): string {
  const dir = mkdtempSync(join(tmpdir(), "migrations-"));
  dirs.push(dir);
  for (const name of readdirSync("prisma/migrations")) if (name < MIGRATION || name === "migration_lock.toml") cpSync(join("prisma/migrations", name), join(dir, name), { recursive: true });
  return dir;
}

describe(`migration ${MIGRATION}`, () => {
  it("strips the stage output path from stored product settings and binding workflow defaults", async () => {
    pg = new PGlite();
    await applyPgliteMigrations(pg, migrationsBefore());
    await pg.query(`INSERT INTO "tenants" (id, name, slug, "contentStorage", "updatedAt") VALUES ('t', 't', 't', 'git', NOW())`);
    await pg.query(`INSERT INTO "users" (id, email, "updatedAt") VALUES ('u', 'u@example.test', NOW())`);
    await pg.query(`INSERT INTO "domains" (id, "tenantId", name, slug, "updatedAt") VALUES ('d', 't', 'D', 'd', NOW())`);
    for (const id of ["p", "q"]) await pg.query(`INSERT INTO "products" (id, "domainId", name, slug, "updatedAt") VALUES ($1, 'd', $1, $1, NOW())`, [id]);
    const stages = [{ name: "dev", branch: "main", path: "out/dev" }, { name: "prod", branch: "prod", path: "out/prod" }];
    await pg.query(
      `INSERT INTO "tenant_git_bindings" (id, "tenantId", "repositoryUrl", "installationId", branch, "basePath", "createdBy", "workflowDefaults", "updatedAt")
       VALUES ('b', 't', 'https://github.com/o/r', '1', 'main', 'schemas', 'u', $1::jsonb, NOW())`,
      [JSON.stringify({ stages, targets: [] })],
    );
    await pg.query(`INSERT INTO "product_git_settings" ("productId", "tenantId", "bindingId", stages, "updatedAt") VALUES ('p', 't', 'b', $1::jsonb, NOW())`, [JSON.stringify(stages)]);
    await pg.query(`INSERT INTO "product_git_settings" ("productId", "tenantId", "bindingId", stages, "updatedAt") VALUES ('q', 't', 'b', '[]'::jsonb, NOW())`);

    expect(await applyPgliteMigrations(pg)).toContain(MIGRATION);
    const clean = [{ name: "dev", branch: "main" }, { name: "prod", branch: "prod" }];
    const settings = await pg.query<{ productId: string; stages: unknown }>(`SELECT "productId", stages FROM "product_git_settings" ORDER BY "productId"`);
    expect(settings.rows).toEqual([{ productId: "p", stages: clean }, { productId: "q", stages: [] }]);
    const binding = await pg.query<{ workflowDefaults: unknown }>(`SELECT "workflowDefaults" FROM "tenant_git_bindings"`);
    expect(binding.rows).toEqual([{ workflowDefaults: { stages: clean, targets: [] } }]);
  }, 120000);
});
