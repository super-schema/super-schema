import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceContext } from "@/types/service-context";

const h = vi.hoisted(() => ({
  product: { findUnique: vi.fn(), update: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ prisma: { product: h.product } }));
vi.mock("@/lib/audit", () => ({
  withAudit: async (params: { fn: () => Promise<unknown> }) => params.fn(),
  AuditUserMissingError: class AuditUserMissingError extends Error {},
}));

import { updateProduct } from "@/services/product.service";

// updateProduct reads through the context's client (the request-scoped one), so the mock client is passed in it.
const ctx = { userId: "u1", prisma: { product: h.product } } as unknown as ServiceContext;
const GITOPS = "This tenant stores content in Git. Open GitOps authoring to save a private draft and submit a pull request.";

beforeEach(() => {
  vi.resetAllMocks();
  h.product.findUnique.mockResolvedValue({ id: "prd-1", name: "Checkout", slug: "checkout", compatibilityMode: null });
  h.product.update.mockImplementation(async ({ data }) => ({ id: "prd-1", slug: "checkout", ...data }));
});

describe("updateProduct: compatibilityMode", () => {
  it("stores a chosen mode on the product", async () => {
    const result = await updateProduct("prd-1", { compatibilityMode: "FULL" }, ctx);
    expect(result.success).toBe(true);
    expect(h.product.update).toHaveBeenCalledWith({ where: { id: "prd-1" }, data: { compatibilityMode: "FULL" } });
  });

  it("stores null when the product inherits the domain's mode", async () => {
    await updateProduct("prd-1", { compatibilityMode: null }, ctx);
    expect(h.product.update).toHaveBeenCalledWith({ where: { id: "prd-1" }, data: { compatibilityMode: null } });
  });

  it("leaves the stored mode alone when the input does not name it", async () => {
    await updateProduct("prd-1", { engineeringLead: null, manager: null, teamEmails: [] }, ctx);
    const written = h.product.update.mock.calls[0][0].data as Record<string, unknown>;
    expect(written).not.toHaveProperty("compatibilityMode");
  });

  it("refuses a mode outside the list and writes nothing", async () => {
    const result = await updateProduct("prd-1", { compatibilityMode: "SIDEWAYS" as never }, ctx);
    expect(result).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
    expect(h.product.update).not.toHaveBeenCalled();
  });

  it("answers a Git-stored tenant's refused write with the GitOps code and message", async () => {
    h.product.update.mockRejectedValue(Object.assign(new Error("refused"), { code: "GITOPS_AUTHORING_REQUIRED" }));
    const result = await updateProduct("prd-1", { compatibilityMode: "FULL" }, ctx);
    expect(result).toEqual({ success: false, error: { code: "GITOPS_AUTHORING_REQUIRED", message: GITOPS } });
  });
});
