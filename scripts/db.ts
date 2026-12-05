// Database migration helper for both backends.
//
//   tsx scripts/db.ts dev      — apply pending PGlite migrations and bootstrap the local dev database.
//   tsx scripts/db.ts ensure    — PGlite: apply pending migrations.
//   tsx scripts/db.ts deploy    — PGlite: apply pending migrations; PostgreSQL: `prisma migrate deploy`.
//
// The `dev` mode runs before Next.js. For local PostgreSQL, the admin
// bootstrap is best effort and migrations remain explicit. `build` never runs it: a build
// writes to no database. Production runs `deploy` (npm run db:deploy).
//
// All modes then install the built-in message properties (CloudEvents, W3C Trace Context) as
// library traits of every tenant that lacks them (src/lib/db-built-in-traits.ts). Development treats that
// step as best effort: a failure is logged and never fails the start. `deploy` fails when it fails:
// an app that starts without its built-in traits is the failure the step exists to prevent.

import { createRequire } from "node:module";
import { config as loadDotenv } from "dotenv";

import type { PrismaClient } from "../src/generated/prisma/client";
import { installBuiltInTraits } from "../src/lib/db-built-in-traits";
import { getDbProvider, getPgliteDataDir } from "../src/lib/db-provider";
import { applyPgliteMigrations } from "../src/lib/pglite-migrate";
import { openPglite } from "../src/lib/pglite-open";

const mode = process.argv[2] ?? "ensure";
const isDevStartup = mode === "dev" && (process.env.NODE_ENV ?? "development") === "development";
if (mode === "dev") {
  // Read the same .env files, in the same order, as the Next.js server.
  const requireFromNext = createRequire(require.resolve("next/package.json"));
  const { loadEnvConfig } = requireFromNext("@next/env") as { loadEnvConfig: (dir: string, dev: boolean) => void };
  loadEnvConfig(process.cwd(), true);
} else {
  loadDotenv({ path: ".env.local", quiet: true });
  loadDotenv({ quiet: true });
}

async function bootstrapDevDatabase(prisma: PrismaClient): Promise<void> {
  try {
    const { ensureBootstrapAdmin, planSeedAdmin } = await import("../src/lib/admin-bootstrap");
    const plan = planSeedAdmin(process.env);
    if (plan.kind === "invalid") throw new Error(plan.message);
    if (plan.kind === "none") return;

    if (!await prisma.tenant.findFirst({ select: { id: true } })) {
      const { ensureDefaultTenantId } = await import("../src/lib/org-defaults");
      await ensureDefaultTenantId(prisma);
    }

    const { scopeKey } = await import("../src/lib/access/scope");
    // An existing global administrator takes precedence over the fallback account.
    if (plan.kind === "development-default" && await prisma.userRole.findFirst({
      where: { role: "ADMIN", scopeKey: scopeKey({ kind: "GLOBAL" }) },
      select: { id: true },
    })) return;

    const result = await ensureBootstrapAdmin(plan, prisma);
    if (result.status === "refused") {
      if (plan.kind === "configured") throw new Error(result.message);
      console.warn(`[db] Development administrator ${plan.email} left as it is: ${result.message}`);
    } else if (result.status !== "unchanged") {
      console.log(`[db] Development administrator ready: ${plan.email}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

async function runPglite(): Promise<void> {
  // Creates ./data (PGlite's own mkdir is not recursive); an unopenable directory fails with `npm run db:reset` named.
  const db = await openPglite(getPgliteDataDir());
  try {
    const applied = await applyPgliteMigrations(db);
    console.log(
      applied.length
        ? `[db] PGlite: applied ${applied.length} migration(s): ${applied.join(", ")}`
        : "[db] PGlite: schema up to date.",
    );
    if (isDevStartup) {
      const { PrismaClient } = await import("../src/generated/prisma/client");
      const { PrismaPGlite } = await import("../src/lib/pglite-adapter");
      await bootstrapDevDatabase(new PrismaClient({ adapter: new PrismaPGlite(db) }));
    }
  } finally {
    await db.close();
  }
}

function isLoopbackPostgres(connectionString: string): boolean {
  const url = URL.parse(connectionString);
  return url !== null
    && (url.protocol === "postgresql:" || url.protocol === "postgres:")
    && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    // node-postgres can use the query parameter to override the host in the URL.
    && !url.searchParams.has("host")
    && !url.searchParams.has("hostaddr");
}

async function prepareLoopbackPostgres(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString || !isLoopbackPostgres(connectionString)) return;

  try {
    const { PrismaClient } = await import("../src/generated/prisma/client");
    const { PrismaPg } = await import("@prisma/adapter-pg");
    const adapter = new PrismaPg({ connectionString, connectionTimeoutMillis: 5_000 });
    await bootstrapDevDatabase(new PrismaClient({ adapter }));
  } catch {
    console.warn("[db] Local development database setup failed. Check your PostgreSQL connection, run npm run db:deploy, and verify your bootstrap settings.");
  }
}

async function runPostgres(): Promise<void> {
  if (mode !== "deploy") {
    console.log(
      "[db] DB_PROVIDER=postgresql — skipping auto-migrate. Run `npm run db:deploy` against your database.",
    );
    if (isDevStartup) await prepareLoopbackPostgres();
    return;
  }
  const { execSync } = await import("node:child_process");
  execSync("prisma migrate deploy", { stdio: "inherit" });
}

async function main(): Promise<void> {
  const provider = getDbProvider();
  if (provider === "pglite") {
    await runPglite();
  } else {
    await runPostgres();
  }
  await installBuiltInTraits({ strict: mode === "deploy" });
}

main().catch((error) => {
  console.error("[db] failed:", error);
  process.exit(1);
});
