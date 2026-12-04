import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const tenantRow = vi.hoisted(() => ({ value: { name: "Acme", description: null, contentStorage: "database" as string | null } }));
vi.mock("@/lib/db", () => ({
  prisma: {
    tenant: { findUniqueOrThrow: vi.fn(async () => tenantRow.value) },
    domain: { findUniqueOrThrow: vi.fn(async () => ({ name: "Payments", description: null, policyTemplate: null })) },
    product: {
      findUniqueOrThrow: vi.fn(async () => ({
        name: "Cards", description: null, ownerTeam: null, engineeringLead: null, manager: null, requiredRoles: [], tier: null,
      })),
    },
    codegenPackageOverride: { findMany: vi.fn(async () => []) },
  },
}));

import { loadLevelConfigs } from "@/services/deployment-layout.service";

const subject = { tenantId: "t", domainId: "d", productId: "p", kind: "Entity" as const, entityId: "e" };

describe("loadLevelConfigs required roles", () => {
  beforeEach(() => {
    tenantRow.value = { name: "Acme", description: null, contentStorage: "database" };
  });

  it("carries the stored roles for a database-mode tenant", async () => {
    expect((await loadLevelConfigs(subject)).product.requiredRoles).toEqual([]);
  });

  it("leaves the roles unknown for a Git-mode tenant, so the access file is never written or deleted", async () => {
    tenantRow.value = { name: "Acme", description: null, contentStorage: "git" };
    expect((await loadLevelConfigs(subject)).product.requiredRoles).toBeUndefined();
  });
});
