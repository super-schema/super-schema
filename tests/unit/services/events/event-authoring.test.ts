import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceContext } from "@/types/service-context";
const h = vi.hoisted(() => ({ findUnique: vi.fn(), update: vi.fn(), can: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { tenant: { findUnique: h.findUnique } } }));
vi.mock("@/lib/access/context", () => ({ ctxCan: h.can }));
import { loadEventAuthoringConfiguration, saveEventAuthoringConfiguration } from "@/services/events/event-authoring.service";
const ctx = { prisma: { tenant: { update: h.update } } } as unknown as ServiceContext;
beforeEach(() => { vi.resetAllMocks(); h.can.mockReturnValue(true); });

describe("tenant event authoring settings", () => {
  it("reads only the requested tenant and defaults existing tenants to disabled", async () => {
    h.findUnique.mockResolvedValue({ eventAuthoring: {} });
    expect(await loadEventAuthoringConfiguration("tenant-a")).toEqual({ servers: false, channels: false });
    expect(h.findUnique).toHaveBeenCalledWith({ where: { id: "tenant-a" }, select: { eventAuthoring: true, contentStorage: true } });
  });
  it("does not share settings between tenants", async () => {
    h.findUnique.mockImplementation(async ({ where }) => ({ eventAuthoring: { servers: where.id === "tenant-a", channels: false } }));
    expect((await loadEventAuthoringConfiguration("tenant-a")).servers).toBe(true);
    expect((await loadEventAuthoringConfiguration("tenant-b")).servers).toBe(false);
  });
  it("requires tenant administration before accepting a write", async () => {
    h.can.mockReturnValue(false);
    expect(await saveEventAuthoringConfiguration("tenant-a", { servers: true, channels: true }, ctx)).toMatchObject({ success: false, error: { code: "FORBIDDEN" } });
    expect(h.can).toHaveBeenCalledWith(ctx, "tenant.admin", { tenantId: "tenant-a" });
    expect(h.update).not.toHaveBeenCalled();
  });
  it.each([{ servers: "true", channels: false }, { servers: true }, { servers: true, channels: false, tenantId: "other" }])("rejects invalid configuration %j", async (input) => {
    expect(await saveEventAuthoringConfiguration("tenant-a", input, ctx)).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
    expect(h.update).not.toHaveBeenCalled();
  });
  it("saves both switches on the authorized tenant only", async () => {
    const configuration = { servers: true, channels: false };
    expect(await saveEventAuthoringConfiguration("tenant-a", configuration, ctx)).toEqual({ success: true, data: configuration });
    expect(h.update).toHaveBeenCalledWith({ where: { id: "tenant-a" }, data: { eventAuthoring: configuration } });
  });
  it("reports storage failures without exposing database details", async () => {
    h.update.mockRejectedValue(new Error("secret connection details"));
    expect(await saveEventAuthoringConfiguration("tenant-a", { servers: false, channels: false }, ctx)).toMatchObject({ success: false, error: { code: "DB_ERROR", message: "Could not save event settings. Try again." } });
  });
  it("persists tooltips and the normalized tenant schema base path", async () => {
    const input = { servers: false, channels: false, serversTooltip: " Managed at deployment ", channelsTooltip: "Platform topics", schemaBasePath: "https://registry.example.com/base/" };
    const result = await saveEventAuthoringConfiguration("tenant-a", input, ctx);
    expect(result).toMatchObject({ success: true, data: { serversTooltip: "Managed at deployment", channelsTooltip: "Platform topics", schemaBasePath: "https://registry.example.com/base" } });
    expect(h.update).toHaveBeenCalledWith({ where: { id: "tenant-a" }, data: { eventAuthoring: { ...input, serversTooltip: "Managed at deployment", schemaBasePath: "https://registry.example.com/base" } } });
  });
  it.each(["javascript:alert(1)", "https://example.com?token=x", "//other.example.com", "relative/no-leading-slash"])("rejects an invalid base path %s", async (schemaBasePath) => {
    expect(await saveEventAuthoringConfiguration("tenant-a", { servers: false, channels: false, schemaBasePath }, ctx)).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
    expect(h.update).not.toHaveBeenCalled();
  });
  it("persists the channel naming convention and reads it back", async () => {
    const channelNaming = { template: " {domain}/{product}/{event_name} ", eventNameCase: "snake" };
    const result = await saveEventAuthoringConfiguration("tenant-a", { servers: false, channels: true, channelNaming }, ctx);
    expect(result).toMatchObject({ success: true, data: { channelNaming: { template: "{domain}/{product}/{event_name}", eventNameCase: "snake" } } });
    h.findUnique.mockResolvedValue({ eventAuthoring: { servers: false, channels: true, channelNaming: { template: "{domain}/{event_name}", eventNameCase: "bogus" } } });
    expect((await loadEventAuthoringConfiguration("tenant-a")).channelNaming).toEqual({ template: "{domain}/{event_name}", eventNameCase: "kebab" });
  });
  it.each([
    { template: "{domain}/{product}", eventNameCase: "kebab" },
    { template: "{domain}/{team}/{event_name}", eventNameCase: "kebab" },
    { template: "{domain}/{event_name}", eventNameCase: "SCREAMING" },
  ])("rejects an unusable channel naming convention %j", async (channelNaming) => {
    expect(await saveEventAuthoringConfiguration("tenant-a", { servers: false, channels: false, channelNaming }, ctx)).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
    expect(h.update).not.toHaveBeenCalled();
  });
});
