// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPGlite } from "@/lib/pglite-adapter";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";
import { projectionTransaction } from "@/lib/gitops/projection-transaction";
import type { ServiceContext } from "@/types/service-context";

const h = vi.hoisted(() => ({ db: null as unknown as PrismaClient }));
vi.mock("@/lib/db", () => ({
  prisma: new Proxy({}, { get(_t, key) { const v = Reflect.get(h.db, key); return typeof v === "function" ? v.bind(h.db) : v; } }),
}));
import { saveTenantDeploymentConnection } from "@/services/deployment-workflow.service";
import { resolveTenantSecret, setTenantSecret } from "@/services/tenant-secret.service";
import { secretNameFor } from "@/services/deployments/config-in-git";
import { parseConfigFile } from "@/lib/gitops/config-files";

let pg: PGlite;
const ctx = (): ServiceContext => ({ userId: "author", userRole: "VIEWER", tenantId: "tenant", prisma: h.db, assignments: [{ role: "ADMIN", scope: { kind: "TENANT", tenantId: "tenant" } }] });
const save = (name: string, token = "t") => saveTenantDeploymentConnection("tenant", { name, method: "http", config: { url: "https://r.example/s" }, credentials: { authType: "bearer", token } }, ctx());
/** The Connections body of the author's open draft, parsed as the file it will become. */
async function draftBody() {
  const item = await h.db.changeSetItem.findFirstOrThrow({ where: { objectKind: "Config:Connections" } });
  return parseConfigFile("schemas", item.path, item.contentOverride!).body as { connections: Record<string, { credentialRef: string }> };
}

beforeAll(async () => {
  vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 9).toString("base64"));
  pg = new PGlite();
  await applyPgliteMigrations(pg);
  h.db = new PrismaClient({ adapter: new PrismaPGlite(pg) });
}, 120000);
afterAll(async () => { await h.db?.$disconnect(); await pg?.close(); vi.unstubAllEnvs(); });
beforeEach(async () => {
  await projectionTransaction(h.db, async (tx) => {
    for (const remove of [() => tx.changeSetItem.deleteMany(), () => tx.changeSet.deleteMany(), () => tx.webhookEndpoint.deleteMany(), () => tx.tenantSecret.deleteMany(), () => tx.gitConfigDocument.deleteMany(), () => tx.deploymentConnection.deleteMany(), () => tx.tenantGitBinding.deleteMany(), () => tx.tenant.deleteMany()]) await remove();
  });
  await h.db.user.upsert({ where: { id: "author" }, create: { id: "author", email: "author@example.test" }, update: {} });
  await h.db.tenant.create({ data: { id: "tenant", name: "Tenant", slug: "tenant", contentStorage: "git" } });
  await h.db.tenantGitBinding.create({ data: { id: "binding", tenantId: "tenant", repositoryUrl: "https://github.com/owner/repo", installationId: "1", branch: "main", basePath: "schemas", indexedSha: "sha", createdBy: "author", nextSyncAt: new Date(Date.now() + 3600000) } });
});

describe("connection credentials get a valid secret name", () => {
  it("derives a lowercase hyphenated name from 'Production API' and 'acme/repo' that passes the file parser", async () => {
    await save("Production API", "token-1");
    await save("acme/repo", "token-2");
    const body = await draftBody();
    expect(body.connections["Production API"].credentialRef).toBe("production-api");
    expect(body.connections["acme/repo"].credentialRef).toBe("acme-repo");
    expect((await h.db.tenantSecret.findMany({ select: { name: true }, orderBy: { name: "asc" } })).map((s) => s.name)).toEqual(["acme-repo", "production-api"]);
  });

  it("keeps a connection's existing credentialRef and rotates that secret", async () => {
    await save("Receiver", "one");
    const first = (await draftBody()).connections.Receiver.credentialRef;
    const row = await projectionTransaction(h.db, (tx) => tx.deploymentConnection.create({ data: { tenantId: "tenant", name: "Receiver", method: "http", config: { url: "https://r.example/s" }, credentialRef: first, createdBy: "author" } }));
    await saveTenantDeploymentConnection("tenant", { id: row.id, name: "Receiver", method: "http", config: { url: "https://r.example/s" }, credentials: { authType: "bearer", token: "two" } }, ctx());
    expect((await draftBody()).connections.Receiver.credentialRef).toBe(first);
    expect(await h.db.tenantSecret.count()).toBe(1);
  });

  it("suffixes a name another connection already uses", async () => {
    await save("Prod API");
    await save("prod-api");
    const refs = Object.values((await draftBody()).connections).map((c) => c.credentialRef);
    expect(refs.sort()).toEqual(["prod-api", "prod-api-2"]);
  });

  it("never overwrites an unrelated secret that a webhook uses", async () => {
    await setTenantSecret("tenant", "production-api", "webhook-signing-value", ctx());
    await projectionTransaction(h.db, (tx) => tx.webhookEndpoint.create({ data: { tenantId: "tenant", name: "hook", url: "https://h.example", events: [], active: true, secret: null, secretRef: "production-api" } }));
    await save("Production API", "new-token");
    expect((await draftBody()).connections["Production API"].credentialRef).toBe("production-api-2");
    expect(await resolveTenantSecret("tenant", "production-api")).toBe("webhook-signing-value");
  });

  it("falls back to a hash for a name with no usable characters", () => {
    expect(secretNameFor("???")).toMatch(/^connection-[0-9a-f]{8}$/);
    expect(secretNameFor("a".repeat(150))).toHaveLength(100);
    expect(secretNameFor("x", new Set(["x", "x-2"]))).toBe("x-3");
  });
});
