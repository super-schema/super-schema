// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient, type DeploymentConnection } from "@/generated/prisma/client";
import { PrismaPGlite } from "@/lib/pglite-adapter";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";
import { sealSecret } from "@/lib/crypto/secret-box";
import type { ServiceContext } from "@/types/service-context";
import { assign } from "../../helpers/access-mocks";

const h = vi.hoisted(() => ({ db: null as unknown as PrismaClient }));
vi.mock("@/lib/db", () => ({
  prisma: new Proxy(
    {},
    {
      get(_t, key) {
        const v = Reflect.get(h.db, key);
        return typeof v === "function" ? v.bind(h.db) : v;
      },
    },
  ),
}));

import { deleteTenantSecret, listTenantSecrets, resolveTenantSecret, setTenantSecret } from "@/services/tenant-secret.service";
import { credentialsOf } from "@/services/deployments/connection-credentials";

const T = "tenant-a";
const admin = { userId: "u1", userRole: "ADMIN", assignments: [assign.tenant("ADMIN", T)] } as unknown as ServiceContext;
const author = { userId: "u2", userRole: "AUTHOR", assignments: [assign.tenant("AUTHOR", T)] } as unknown as ServiceContext;
const TOKEN = JSON.stringify({ authType: "bearer", token: "ghp_super_secret_token" });

let pg: PGlite;
beforeAll(async () => {
  vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64"));
  pg = new PGlite();
  await applyPgliteMigrations(pg);
  h.db = new PrismaClient({ adapter: new PrismaPGlite(pg) });
  await h.db.tenant.create({ data: { id: T, name: "A", slug: "a" } });
}, 120000);
afterAll(async () => {
  await h.db?.$disconnect();
  await pg?.close();
  vi.unstubAllEnvs();
});
beforeEach(async () => {
  await h.db.tenantSecret.deleteMany();
  await h.db.deploymentConnection.deleteMany();
  await h.db.webhookEndpoint.deleteMany();
});

describe("tenant secret store", () => {
  it("set then resolve returns the value", async () => {
    await setTenantSecret(T, "github-token", TOKEN, admin);
    expect(await resolveTenantSecret(T, "github-token")).toBe(TOKEN);
    const stored = await h.db.tenantSecret.findUniqueOrThrow({ where: { tenantId_name: { tenantId: T, name: "github-token" } } });
    expect(stored.value).not.toContain("ghp_super_secret_token");
    await setTenantSecret(T, "github-token", "second", admin);
    expect(await resolveTenantSecret(T, "github-token")).toBe("second");
  });

  it("list never includes values and shows what uses each secret", async () => {
    await setTenantSecret(T, "github-token", TOKEN, admin);
    await setTenantSecret(T, "unused", "x", admin);
    await h.db.deploymentConnection.create({ data: { tenantId: T, name: "prod-git", method: "git", config: {}, credentialRef: "github-token", createdBy: "u1" } });
    await h.db.webhookEndpoint.create({ data: { tenantId: T, url: "https://example.com/hook", events: [], secretRef: "github-token" } });
    const list = await listTenantSecrets(T, admin);
    expect(list.map((s) => s.name)).toEqual(["github-token", "unused"]);
    expect(list[0].usedBy).toEqual(["https://example.com/hook", "prod-git"]);
    expect(list[1].usedBy).toEqual([]);
    expect(JSON.stringify(list)).not.toContain("ghp_super_secret_token");
    expect(Object.keys(list[0]).sort()).toEqual(["name", "updatedAt", "usedBy"]);
  });

  it("resolve of an unknown name throws SECRET_MISSING with the exact message", async () => {
    await expect(resolveTenantSecret(T, "nope")).rejects.toMatchObject({
      message: 'Secret "nope" is not set for this tenant',
      code: "SECRET_MISSING",
    });
  });

  it("non-admin cannot set, list or delete", async () => {
    await expect(setTenantSecret(T, "a", "v", author)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(listTenantSecrets(T, author)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(deleteTenantSecret(T, "a", author)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await h.db.tenantSecret.count()).toBe(0);
  });

  it("rejects invalid names and empty values", async () => {
    for (const name of ["", "Upper", "-lead", "has space", "a".repeat(101)])
      await expect(setTenantSecret(T, name, "v", admin)).rejects.toMatchObject({ code: "SECRET_NAME_INVALID" });
    await expect(setTenantSecret(T, "ok", "", admin)).rejects.toMatchObject({ code: "SECRET_VALUE_EMPTY" });
  });

  it("deleting a secret that a connection uses succeeds, and the connection then fails with SECRET_MISSING", async () => {
    await setTenantSecret(T, "in-use", TOKEN, admin);
    const connection = await h.db.deploymentConnection.create({ data: { tenantId: T, name: "prod-git", method: "git", config: {}, credentialRef: "in-use", createdBy: "u1" } });
    await deleteTenantSecret(T, "in-use", admin);
    await expect(credentialsOf(connection, "u1")).rejects.toMatchObject({ message: 'Secret "in-use" is not set for this tenant', code: "SECRET_MISSING" });
    expect((await h.db.deploymentConnection.findUniqueOrThrow({ where: { id: connection.id } })).credentialRef).toBe("in-use");
  });

  it("delete removes the secret", async () => {
    await setTenantSecret(T, "gone", "v", admin);
    await deleteTenantSecret(T, "gone", admin);
    await expect(resolveTenantSecret(T, "gone")).rejects.toMatchObject({ code: "SECRET_MISSING" });
  });
});

describe("credentialsOf with a secret reference", () => {
  const row = (over: Partial<DeploymentConnection>) =>
    ({ id: "c1", tenantId: T, name: "prod-git", method: "git", config: {}, credentials: null, credentialRef: null, ...over }) as DeploymentConnection;

  it("credentialsOf uses credentialRef when present", async () => {
    await setTenantSecret(T, "github-token", TOKEN, admin);
    expect(await credentialsOf(row({ credentialRef: "github-token" }), "u1")).toEqual({ authType: "bearer", token: "ghp_super_secret_token" });
  });

  it("a missing referenced secret fails with SECRET_MISSING", async () => {
    await expect(credentialsOf(row({ credentialRef: "absent" }), "u1")).rejects.toMatchObject({ code: "SECRET_MISSING" });
  });

  it("falls back to the sealed column, then to the no-credentials error", async () => {
    const sealed = sealSecret(TOKEN, "DeploymentConnection.credentials");
    expect(await credentialsOf(row({ credentials: sealed }), "u1")).toEqual({ authType: "bearer", token: "ghp_super_secret_token" });
    await expect(credentialsOf(row({}), "u1")).rejects.toThrow("Connection prod-git has no stored credentials");
  });
});
