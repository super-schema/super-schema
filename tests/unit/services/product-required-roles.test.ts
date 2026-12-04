import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    product: { findUnique: vi.fn(), update: vi.fn() },
    auditLog: { create: vi.fn().mockResolvedValue({ id: "audit-1" }) },
  },
}));

import { updateProduct } from "@/services/product.service";
import { GITOPS_AUTHORING_MESSAGE } from "@/lib/gitops/tenant-mode";
import { prisma } from "@/lib/db";
import type { ServiceContext } from "@/types/service-context";

const ctx: ServiceContext = { userId: "u1", userRole: "AUTHOR", prisma: prisma as unknown as ServiceContext["prisma"] };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.product.findUnique).mockResolvedValue({ id: "p1", name: "P", slug: "p" } as never);
  vi.mocked(prisma.product.update).mockResolvedValue({ id: "p1", slug: "p" } as never);
});

describe("updateProduct requiredRoles", () => {
  it("stores trimmed, sorted roles", async () => {
    const r = await updateProduct("p1", { requiredRoles: [" roles/b", "roles/a"] }, ctx);
    expect(r.success).toBe(true);
    expect(vi.mocked(prisma.product.update).mock.calls[0][0].data).toEqual({ requiredRoles: ["roles/a", "roles/b"] });
  });

  it("leaves roles alone when none are given", async () => {
    await updateProduct("p1", { description: "x" }, ctx);
    expect(vi.mocked(prisma.product.update).mock.calls[0][0].data).not.toHaveProperty("requiredRoles");
  });

  it("rejects an invalid role", async () => {
    const r = await updateProduct("p1", { requiredRoles: [" "] }, ctx);
    expect(r).toEqual({ success: false, error: { code: "VALIDATION_ERROR", message: 'Invalid role "": empty' } });
    expect(prisma.product.update).not.toHaveBeenCalled();
  });

  it("is refused for a Git-mode tenant by the existing write guard", async () => {
    vi.mocked(prisma.product.update).mockRejectedValue(new Error("GITOPS_AUTHORING_REQUIRED"));
    const r = await updateProduct("p1", { requiredRoles: ["roles/a"] }, ctx);
    expect(r).toEqual({ success: false, error: { code: "GITOPS_AUTHORING_REQUIRED", message: GITOPS_AUTHORING_MESSAGE } });
  });
});
