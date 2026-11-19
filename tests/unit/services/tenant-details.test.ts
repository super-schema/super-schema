import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceContext } from "@/types/service-context";

const h = vi.hoisted(() => {
  const h = {
    can: vi.fn(),
    tenant: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    lockRow: vi.fn(),
    documents: vi.fn(),
    changes: vi.fn(),
    runs: vi.fn(),
  };
  const db = {
    tenant: h.tenant,
    $queryRaw: (...args: unknown[]) => h.lockRow(...args),
    gitCanonicalDocument: { count: h.documents },
    changeSet: { count: h.changes },
    deploymentRun: { count: h.runs },
  };
  return { ...h, db: { ...db, $transaction: (run: (tx: typeof db) => unknown) => run(db) } };
});
vi.mock("@/lib/db", () => ({ prisma: h.db }));
vi.mock("@/lib/access/context", () => ({ ctxCan: h.can }));
import { loadTenantDetails, updateTenantDetails } from "@/services/tenant-details.service";

const ctx = { userId: "u1" } as unknown as ServiceContext;
const current = { id: "tenant_default", name: "Default Tenant", slug: "default", description: "", isSystem: true };
const grant = (...actions: string[]) => h.can.mockImplementation((_ctx: unknown, action: string) => actions.includes(action));
const rename = (extra: Record<string, unknown> = {}) => updateTenantDetails("tenant_default", { name: "Acme", expectedSlug: "default", slug: "acme", ...extra }, ctx);

beforeEach(() => {
  vi.resetAllMocks();
  grant("tenant.admin", "platform.admin");
  h.tenant.findUnique.mockResolvedValue(current);
  h.tenant.findFirst.mockResolvedValue(null);
  h.lockRow.mockResolvedValue([{ slug: "default" }]);
  h.tenant.update.mockImplementation(async ({ data, select }) => {
    const row: Record<string, unknown> = { ...current, ...data };
    return Object.fromEntries(Object.keys(select).map((k) => [k, row[k]]));
  });
  h.documents.mockResolvedValue(0);
  h.changes.mockResolvedValue(0);
  h.runs.mockResolvedValue(0);
});

describe("loadTenantDetails", () => {
  it("requires tenant administration", async () => {
    grant();
    expect(await loadTenantDetails("tenant_default", ctx)).toMatchObject({ success: false, error: { code: "FORBIDDEN" } });
    expect(h.can).toHaveBeenCalledWith(ctx, "tenant.admin", { tenantId: "tenant_default" });
  });
  it("lets a platform administrator change the slug of a tenant without Git content", async () => {
    expect(await loadTenantDetails("tenant_default", ctx)).toEqual({ success: true, data: { ...current, canChangeSlug: true, slugLock: null } });
  });
  it("checks only this tenant's Git documents, change sets and pending Git runs", async () => {
    await loadTenantDetails("tenant_default", ctx);
    expect(h.documents).toHaveBeenCalledWith({ where: { tenantId: "tenant_default" } });
    expect(h.changes).toHaveBeenCalledWith({ where: expect.objectContaining({ tenantId: "tenant_default" }) });
    const where = h.runs.mock.calls[0][0].where;
    expect(where).toMatchObject({ tenantId: "tenant_default", method: "git" });
    expect(where.OR).toEqual([
      { status: { in: ["QUEUED", "RUNNING", "UNKNOWN"] } },
      { status: "PREVIEWED", expiresAt: { gt: expect.any(Date) } },
    ]);
  });
  it("does not offer slug changes to tenant administrators", async () => {
    grant("tenant.admin");
    expect(await loadTenantDetails("tenant_default", ctx)).toMatchObject({ success: true, data: { canChangeSlug: false, slugLock: null } });
    expect(h.documents).not.toHaveBeenCalled();
  });
  it("explains why the slug is locked when the tenant stores content in Git", async () => {
    h.documents.mockResolvedValue(3);
    const result = await loadTenantDetails("tenant_default", ctx);
    expect(result).toMatchObject({ success: true, data: { canChangeSlug: true } });
    expect(result.success && result.data.slugLock).toMatch(/stores content in Git/);
  });
  it("reports a missing tenant", async () => {
    h.tenant.findUnique.mockResolvedValue(null);
    expect(await loadTenantDetails("gone", ctx)).toMatchObject({ success: false, error: { code: "NOT_FOUND" } });
  });
});

describe("updateTenantDetails", () => {
  it("requires tenant administration before any write", async () => {
    grant();
    expect(await rename()).toMatchObject({ success: false, error: { code: "FORBIDDEN" } });
    expect(h.tenant.update).not.toHaveBeenCalled();
  });
  it("renames a tenant and updates its description without touching the slug", async () => {
    grant("tenant.admin");
    const result = await updateTenantDetails("tenant_default", { name: " Acme ", description: " Payments ", expectedSlug: "default", slug: "default" }, ctx);
    expect(result).toEqual({ success: true, data: { name: "Acme", slug: "default", description: "Payments" } });
    expect(h.tenant.update).toHaveBeenCalledWith({ where: { id: "tenant_default" }, data: { name: "Acme", description: "Payments" }, select: expect.any(Object) });
    expect(h.documents).not.toHaveBeenCalled();
  });
  it("locks the tenant row before checking and writing", async () => {
    await rename();
    expect(String(h.lockRow.mock.calls[0][0].join("?"))).toMatch(/FOR UPDATE/);
    expect(h.lockRow.mock.invocationCallOrder[0]).toBeLessThan(h.runs.mock.invocationCallOrder[0]);
  });
  it("lets a platform administrator change the slug, including on the system tenant, and says what changes", async () => {
    const result = await rename();
    expect(result).toMatchObject({ success: true, data: { name: "Acme", slug: "acme" } });
    expect(h.tenant.update).toHaveBeenCalledWith(expect.objectContaining({ data: { name: "Acme", description: "", slug: "acme" } }));
    expect(result.success && result.data.notice).toMatch(/event namespaces use "acme"/);
  });
  it("refuses a slug change from a tenant administrator", async () => {
    grant("tenant.admin");
    expect(await rename()).toMatchObject({ success: false, error: { code: "FORBIDDEN" } });
    expect(h.tenant.update).not.toHaveBeenCalled();
  });
  it("refuses a save made from an outdated page instead of reverting a newer slug", async () => {
    h.lockRow.mockResolvedValue([{ slug: "acme-corp" }]);
    const result = await updateTenantDetails("tenant_default", { name: "Acme", description: "new", expectedSlug: "default", slug: "default" }, ctx);
    expect(result).toMatchObject({ success: false, error: { code: "CONFLICT" } });
    expect(result.success === false && result.error.message).toMatch(/Reload/);
    expect(h.tenant.update).not.toHaveBeenCalled();
  });
  it("lets a tenant administrator rename from a page that loaded the current slug", async () => {
    grant("tenant.admin");
    expect(await updateTenantDetails("tenant_default", { name: "Acme", expectedSlug: "default" }, ctx)).toMatchObject({ success: true });
  });
  it.each(["Acme", "ac_me", "-acme", "a".repeat(101), "", "con", "nul", "lpt1"])("refuses an invalid slug %j", async (slug) => {
    expect(await rename({ slug })).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
    expect(h.tenant.update).not.toHaveBeenCalled();
  });
  it.each([{ name: "" }, { name: "x".repeat(101) }, { name: "Acme", tenantId: "other" }, { name: "Acme", expectedSlug: undefined }])("refuses invalid details %j", async (extra) => {
    expect(await rename(extra)).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
  });
  it("refuses a slug change while the tenant stores content in Git", async () => {
    h.changes.mockResolvedValue(1);
    expect(await rename()).toMatchObject({ success: false, error: { code: "MIGRATION_REQUIRED" } });
    expect(h.tenant.update).not.toHaveBeenCalled();
  });
  it("refuses a slug change while Git deployments are previewed or running", async () => {
    h.runs.mockResolvedValue(2);
    const result = await rename();
    expect(result).toMatchObject({ success: false, error: { code: "MIGRATION_REQUIRED" } });
    expect(result.success === false && result.error.message).toMatch(/Git deployments/);
  });
  it("names the field another tenant already uses", async () => {
    h.tenant.findFirst.mockResolvedValue({ name: "Other", slug: "acme" });
    const result = await rename();
    expect(result).toMatchObject({ success: false, error: { code: "CONFLICT" } });
    expect(result.success === false && result.error.message).toMatch(/slug "acme"/);
    expect(h.tenant.update).not.toHaveBeenCalled();
  });
  it("counts only Git deployments that may have written under the old slug", async () => {
    h.runs.mockImplementation(async ({ where }) => (where.OR ? 0 : 4));
    const result = await rename();
    expect(h.runs).toHaveBeenLastCalledWith({ where: { tenantId: "tenant_default", method: "git", status: { in: ["SUCCEEDED", "UNKNOWN"] } } });
    expect(result.success && result.data.notice).toMatch(/4 earlier Git deployments wrote under "default\/"/);
  });
  it("maps a unique-constraint race to a conflict", async () => {
    h.tenant.update.mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }));
    expect(await rename()).toMatchObject({ success: false, error: { code: "CONFLICT" } });
  });
  it("hides database details on other failures", async () => {
    h.tenant.update.mockRejectedValue(new Error("secret connection string"));
    expect(await rename()).toMatchObject({ success: false, error: { code: "DB_ERROR", message: "Could not save the tenant details. Try again." } });
  });
});
