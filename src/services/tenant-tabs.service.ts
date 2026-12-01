/**
 * The tenant tabs of Admin › Tenant: the tenants the viewer administers (`tenant.admin`; a platform administrator: every active tenant), in
 * the switcher's order, and the active tenant — always among the tabs, even when it is not active any more (a platform administrator may view one).
 */
import { prisma } from "@/lib/db";
import { can } from "@/lib/access/policy";
import { accessibleTenants } from "@/lib/active-tenant";
import type { Principal } from "@/lib/access/principal";

export type TenantTab = { id: string; name: string; slug: string; description: string };

const tabOf = (t: TenantTab): TenantTab => ({ id: t.id, name: t.name, slug: t.slug, description: t.description });

export async function loadTenantTabs(principal: Principal, activeTenantId: string): Promise<{ tenants: TenantTab[]; active: TenantTab }> {
  const tenants = (await accessibleTenants(principal))
    .filter((t) => can(principal.assignments, "tenant.admin", { tenantId: t.id }))
    .map(tabOf);
  let active = tenants.find((t) => t.id === activeTenantId);
  if (!active) {
    const row = await prisma.tenant.findUniqueOrThrow({ where: { id: activeTenantId }, select: { id: true, name: true, slug: true, description: true } });
    active = tabOf(row);
    tenants.push(active);
  }
  return { tenants, active };
}
