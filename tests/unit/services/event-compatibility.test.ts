import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceContext } from "@/types/service-context";

const h = vi.hoisted(() => ({
  loadOwnedRow: vi.fn(),
  eventSpec: { update: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/audit", () => ({
  withAudit: async (params: { fn: () => Promise<unknown> }) => params.fn(),
  AuditUserMissingError: class AuditUserMissingError extends Error {},
}));
vi.mock("@/services/events/service-guards", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/events/service-guards")>()),
  loadOwnedRow: h.loadOwnedRow,
}));

import { updateEventCompatibility } from "@/services/events/event.service";
import { emptyEventDocument } from "@/lib/events/document/types";

const ctx = { userId: "u1", prisma: { eventSpec: h.eventSpec } } as unknown as ServiceContext;
const owner = { level: "PRODUCT", productId: "prd-1" } as const;
const GITOPS = "This tenant stores content in Git. Open GitOps authoring to save a private draft and submit a pull request.";
const row = {
  id: "evt-1", name: "Order placed", specType: "EVENT", document: emptyEventDocument("Order placed"), hasUnpublishedChanges: false,
  tenantId: "tenant-1", domainId: "dom-1", productId: "prd-1", latestVersion: null,
};

beforeEach(() => {
  vi.resetAllMocks();
  // The ownership read: the event is the product's, in the tenant.
  h.loadOwnedRow.mockResolvedValue({ success: true, data: { row, scope: { level: "PRODUCT", productId: "prd-1" } } });
  h.eventSpec.update.mockResolvedValue(row);
});

describe("updateEventCompatibility", () => {
  it("stores the event's own mode on the event", async () => {
    const result = await updateEventCompatibility("evt-1", "FULL", owner, ctx);
    expect(result.success).toBe(true);
    expect(h.eventSpec.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "evt-1" }, data: { compatibilityMode: "FULL" } }));
  });

  it("stores null when the event inherits", async () => {
    await updateEventCompatibility("evt-1", null, owner, ctx);
    expect(h.eventSpec.update).toHaveBeenCalledWith(expect.objectContaining({ data: { compatibilityMode: null } }));
  });

  it("refuses a mode outside the list before reading the event", async () => {
    const result = await updateEventCompatibility("evt-1", "SIDEWAYS", owner, ctx);
    expect(result).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
    expect(h.loadOwnedRow).not.toHaveBeenCalled();
    expect(h.eventSpec.update).not.toHaveBeenCalled();
  });

  it("passes the ownership refusal through and writes nothing", async () => {
    h.loadOwnedRow.mockResolvedValue({ success: false, error: { code: "NOT_FOUND", message: "Event not found" } });
    const result = await updateEventCompatibility("evt-1", "FULL", owner, ctx);
    expect(result).toEqual({ success: false, error: { code: "NOT_FOUND", message: "Event not found" } });
    expect(h.eventSpec.update).not.toHaveBeenCalled();
  });

  it("answers a Git-stored tenant's refused write with the GitOps code and message", async () => {
    h.eventSpec.update.mockRejectedValue(Object.assign(new Error("refused"), { code: "GITOPS_AUTHORING_REQUIRED" }));
    const result = await updateEventCompatibility("evt-1", "FULL", owner, ctx);
    expect(result).toEqual({ success: false, error: { code: "GITOPS_AUTHORING_REQUIRED", message: GITOPS } });
  });
});
