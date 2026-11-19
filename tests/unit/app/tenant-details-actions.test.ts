import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ guard: vi.fn(), save: vi.fn(), revalidate: vi.fn(), ctx: { userId: "user-1" } }));
vi.mock("@/lib/action-context", () => ({ guardActiveTenant: h.guard, contextOf: () => h.ctx }));
vi.mock("next/cache", () => ({ revalidatePath: h.revalidate }));
vi.mock("@/services/tenant-details.service", () => ({ updateTenantDetails: h.save }));
import { saveTenantDetailsAction } from "@/app/(dashboard)/admin/tenant/details/actions";
beforeEach(() => vi.resetAllMocks());
const input = { name: "Acme", description: "", expectedSlug: "default", slug: "acme" };

describe("tenant details action", () => {
  it("saves the guarded active tenant, never a client-supplied one, and refreshes tenant names everywhere", async () => {
    h.guard.mockResolvedValue({ allowed: true, principal: {}, resource: { tenantId: "active-tenant" } });
    h.save.mockResolvedValue({ success: true, data: { name: "Acme", slug: "acme", description: "" } });
    expect(await saveTenantDetailsAction({ ...input, tenantId: "other" })).toEqual({ success: true, data: { name: "Acme", slug: "acme", description: "" } });
    expect(h.guard).toHaveBeenCalledWith("tenant.admin", { label: "Tenant" });
    expect(h.save).toHaveBeenCalledWith("active-tenant", { ...input, tenantId: "other" }, h.ctx);
    expect(h.revalidate).toHaveBeenCalledWith("/", "layout");
  });
  it("does not write when permission is refused", async () => {
    h.guard.mockResolvedValue({ allowed: false, refusal: { error: "Forbidden" } });
    expect(await saveTenantDetailsAction(input)).toEqual({ error: "Forbidden" });
    expect(h.save).not.toHaveBeenCalled();
    expect(h.revalidate).not.toHaveBeenCalled();
  });
  it("returns the service message and leaves pages alone after a refused save", async () => {
    h.guard.mockResolvedValue({ allowed: true, principal: {}, resource: { tenantId: "active-tenant" } });
    h.save.mockResolvedValue({ success: false, error: { code: "MIGRATION_REQUIRED", message: "Migrate first" } });
    expect(await saveTenantDetailsAction(input)).toEqual({ error: "Migrate first" });
    expect(h.revalidate).not.toHaveBeenCalled();
  });
});
