import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceContext } from "@/types/service-context";

const h = vi.hoisted(() => ({
  can: vi.fn(),
  tenant: { findUnique: vi.fn(), update: vi.fn() },
  withAudit: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ prisma: { tenant: h.tenant } }));
vi.mock("@/lib/access/context", () => ({ ctxCan: h.can }));
vi.mock("@/lib/audit", () => ({
  withAudit: h.withAudit,
  AuditUserMissingError: class AuditUserMissingError extends Error {},
}));

import { loadTenantSchemaPolicy, updateTenantSchemaPolicy } from "@/services/tenant-details.service";

const ctx = { userId: "u1" } as unknown as ServiceContext;
const GITOPS = "This tenant stores content in Git. Open GitOps authoring to save a private draft and submit a pull request.";

beforeEach(() => {
  vi.resetAllMocks();
  h.can.mockImplementation((_ctx: unknown, action: string) => action === "tenant.admin");
  h.tenant.findUnique.mockResolvedValue({ schemaPolicy: { compatibility: "BACKWARD" } });
  h.tenant.update.mockImplementation(async ({ data }) => ({ schemaPolicy: data.schemaPolicy }));
  // withAudit runs the write it wraps; the audit row itself is not under test here.
  h.withAudit.mockImplementation(async (params: { fn: () => Promise<unknown> }) => params.fn());
});

describe("loadTenantSchemaPolicy", () => {
  it("returns the stored tenant default to a tenant administrator", async () => {
    expect(await loadTenantSchemaPolicy("tenant_default", ctx)).toEqual({ success: true, data: { compatibility: "BACKWARD" } });
  });

  it("refuses anyone who is not a tenant administrator", async () => {
    h.can.mockReturnValue(false);
    const result = await loadTenantSchemaPolicy("tenant_default", ctx);
    expect(result).toMatchObject({ success: false, error: { code: "FORBIDDEN" } });
    expect(h.tenant.findUnique).not.toHaveBeenCalled();
  });

  it("reads a malformed stored value as nothing set, not as an error", async () => {
    h.tenant.findUnique.mockResolvedValue({ schemaPolicy: { compatibility: "SIDEWAYS" } });
    expect(await loadTenantSchemaPolicy("tenant_default", ctx)).toEqual({ success: true, data: {} });
  });
});

describe("updateTenantSchemaPolicy", () => {
  it("stores a validated policy and audits the change against the tenant", async () => {
    const result = await updateTenantSchemaPolicy("tenant_default", { compatibility: "FULL", requireMajorApproval: true }, ctx);
    expect(result).toEqual({ success: true, data: { compatibility: "FULL", requireMajorApproval: true } });
    expect(h.tenant.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "tenant_default" }, data: { schemaPolicy: { compatibility: "FULL", requireMajorApproval: true } } }),
    );
    expect(h.withAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "UPDATE", entityType: "Tenant", entityId: "tenant_default", tenantId: "tenant_default", userId: "u1" }),
    );
  });

  it("stores an empty policy when nothing is set", async () => {
    expect(await updateTenantSchemaPolicy("tenant_default", {}, ctx)).toEqual({ success: true, data: {} });
  });

  it("refuses a mode outside the list and writes nothing", async () => {
    const result = await updateTenantSchemaPolicy("tenant_default", { compatibility: "SIDEWAYS" }, ctx);
    expect(result).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
    expect(h.tenant.update).not.toHaveBeenCalled();
    expect(h.withAudit).not.toHaveBeenCalled();
  });

  it("refuses an unknown key (the policy is strict) and writes nothing", async () => {
    const result = await updateTenantSchemaPolicy("tenant_default", { compatibility: "FULL", owner: "x" }, ctx);
    expect(result).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
    expect(h.tenant.update).not.toHaveBeenCalled();
  });

  it("refuses a caller who is not a tenant administrator before reading or writing", async () => {
    h.can.mockReturnValue(false);
    const result = await updateTenantSchemaPolicy("tenant_default", { compatibility: "FULL" }, ctx);
    expect(result).toMatchObject({ success: false, error: { code: "FORBIDDEN" } });
    expect(h.tenant.findUnique).not.toHaveBeenCalled();
    expect(h.tenant.update).not.toHaveBeenCalled();
  });

  it("tells a Git-stored tenant to use GitOps authoring instead of failing generically", async () => {
    const refusal = Object.assign(new Error("Git is the content source of truth."), { code: "GITOPS_AUTHORING_REQUIRED" });
    h.withAudit.mockRejectedValue(refusal);
    const result = await updateTenantSchemaPolicy("tenant_default", { compatibility: "FULL" }, ctx);
    expect(result).toEqual({ success: false, error: { code: "GITOPS_AUTHORING_REQUIRED", message: GITOPS } });
  });
});
