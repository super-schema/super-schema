import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ guard: vi.fn(), save: vi.fn(), revalidate: vi.fn(), ctx: { userId: "user-1" } }));
vi.mock("@/lib/action-context", () => ({ guardActiveTenant: h.guard, contextOf: () => h.ctx }));
vi.mock("next/cache", () => ({ revalidatePath: h.revalidate }));
vi.mock("@/services/events/event-authoring.service", () => ({ saveEventAuthoringConfiguration: h.save }));
import { saveEventAuthoringAction } from "@/app/(dashboard)/admin/tenant/events/actions";
beforeEach(() => vi.resetAllMocks());
const configuration = { servers: false, channels: true };

describe("tenant event settings action", () => {
  it("uses the guarded active tenant instead of a client-supplied tenant", async () => {
    h.guard.mockResolvedValue({ allowed: true, principal: {}, resource: { tenantId: "active-tenant" } });
    h.save.mockResolvedValue({ success: true, data: configuration });
    expect(await saveEventAuthoringAction(configuration)).toEqual({ success: true, data: configuration });
    expect(h.guard).toHaveBeenCalledWith("tenant.admin", { label: "Tenant" });
    expect(h.save).toHaveBeenCalledWith("active-tenant", configuration, h.ctx);
    expect(h.revalidate).toHaveBeenCalledWith("/schemas", "layout");
  });
  it("does not write or invalidate pages when permission is refused", async () => {
    h.guard.mockResolvedValue({ allowed: false, refusal: { error: "Forbidden" } });
    expect(await saveEventAuthoringAction(configuration)).toEqual({ error: "Forbidden" });
    expect(h.save).not.toHaveBeenCalled();
    expect(h.revalidate).not.toHaveBeenCalled();
  });
  it("does not invalidate event pages after a rejected save", async () => {
    h.guard.mockResolvedValue({ allowed: true, principal: {}, resource: { tenantId: "active-tenant" } });
    h.save.mockResolvedValue({ success: false, error: { message: "Invalid configuration" } });
    expect(await saveEventAuthoringAction(configuration)).toEqual({ error: "Invalid configuration" });
    expect(h.revalidate).not.toHaveBeenCalled();
  });
});
