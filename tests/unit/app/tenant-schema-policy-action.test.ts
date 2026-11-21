import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ guard: vi.fn(), save: vi.fn(), revalidate: vi.fn(), ctx: { userId: "user-1" } }));
vi.mock("@/lib/action-context", () => ({ guardActiveTenant: h.guard, contextOf: () => h.ctx }));
vi.mock("next/cache", () => ({ revalidatePath: h.revalidate }));
vi.mock("@/services/tenant-details.service", () => ({ updateTenantDetails: vi.fn(), updateTenantSchemaPolicy: h.save }));
import { saveTenantSchemaPolicyAction } from "@/app/(dashboard)/admin/tenant/details/actions";

beforeEach(() => vi.resetAllMocks());

describe("saveTenantSchemaPolicyAction", () => {
  it("writes the policy of the guarded active tenant, never a client-supplied one", async () => {
    h.guard.mockResolvedValue({ allowed: true, principal: {}, resource: { tenantId: "active-tenant" } });
    h.save.mockResolvedValue({ success: true, data: { compatibility: "FULL" } });
    expect(await saveTenantSchemaPolicyAction({ compatibility: "FULL", tenantId: "other" })).toEqual({ success: true, data: { compatibility: "FULL" } });
    expect(h.guard).toHaveBeenCalledWith("tenant.admin", { label: "Tenant" });
    expect(h.save).toHaveBeenCalledWith("active-tenant", { compatibility: "FULL", tenantId: "other" }, h.ctx);
    expect(h.revalidate).toHaveBeenCalledWith("/schemas", "layout");
    expect(h.revalidate).toHaveBeenCalledWith("/admin/tenant/details");
  });

  it("does not write, and does not revalidate, when permission is refused", async () => {
    h.guard.mockResolvedValue({ allowed: false, refusal: { error: "Forbidden" } });
    expect(await saveTenantSchemaPolicyAction({ compatibility: "FULL" })).toEqual({ error: "Forbidden" });
    expect(h.save).not.toHaveBeenCalled();
    expect(h.revalidate).not.toHaveBeenCalled();
  });

  it("returns the service's message and leaves the pages alone after a refused save", async () => {
    h.guard.mockResolvedValue({ allowed: true, principal: {}, resource: { tenantId: "active-tenant" } });
    h.save.mockResolvedValue({ success: false, error: { code: "VALIDATION_ERROR", message: "Choose a compatibility mode" } });
    expect(await saveTenantSchemaPolicyAction({ compatibility: "SIDEWAYS" })).toEqual({ error: "Choose a compatibility mode" });
    expect(h.revalidate).not.toHaveBeenCalled();
  });
});
