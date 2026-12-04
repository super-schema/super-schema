import { expect, it, vi } from "vitest";
import type { ReactElement } from "react";

vi.mock("@/lib/access/page-access", () => ({ requirePageAccess: async () => ({ principal: { userId: "u", email: "u@example.test", isGlobalAdmin: true, assignments: [] }, tenantId: "acme" }) }));
vi.mock("@/lib/action-context", () => ({ contextOf: () => ({ userId: "u", assignments: [] }) }));
vi.mock("@/services/tenant-details.service", () => ({
  loadTenantDetails: async () => ({ success: true, data: { id: "acme", name: "Acme", slug: "acme", description: "", isSystem: false, canChangeSlug: true, slugLock: null } }),
  loadTenantSchemaPolicy: async () => ({ success: true, data: {} }),
}));
vi.mock("@/components/custom/admin/TenantDetailsSettings", () => ({ TenantDetailsSettings: () => null }));
vi.mock("@/components/custom/admin/TenantSchemaPolicySettings", () => ({ TenantSchemaPolicySettings: () => null }));
vi.mock("@/components/custom/admin/AdminShell", () => ({ AdminNoPermission: () => null }));
vi.mock("@/components/gitops/OpenConfigDraftNotice", () => ({ OpenConfigDraftNotice: () => null }));
import TenantDetailsPage from "@/app/(dashboard)/admin/tenant/details/page";

it("keys each tenant form by its own name and the tenant, so switching tenants remounts both (sibling keys must differ)", async () => {
  const page = (await TenantDetailsPage()) as ReactElement<{ children: ReactElement[] }>;
  const keys = page.props.children.filter(Boolean).map((child) => child.key).filter((key) => key !== null); // the draft notice has no key
  expect(keys).toHaveLength(2);
  expect(new Set(keys).size).toBe(2);
  expect(keys.every((key) => key?.includes("acme"))).toBe(true);
});
