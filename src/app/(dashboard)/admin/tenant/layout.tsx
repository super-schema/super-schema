import { requirePageAccess } from "@/lib/access/page-access";
import { contextOf } from "@/lib/action-context";
import { ctxCan } from "@/lib/access";
import { AdminNoPermission } from "@/components/custom/admin/AdminShell";
import { TenantShell } from "@/components/custom/admin/TenantShell";
import { loadTenantTabs } from "@/services/tenant-tabs.service";
import { newTenantOptions } from "@/services/tenant-storage.service";

/** Admin › Tenant: the tenant tabs, the active tenant's header and its configuration sections (details, domains, storage, …, workflows). */
export default async function TenantLayout({ children }: { children: React.ReactNode }) {
  const { principal, tenantId } = await requirePageAccess();
  const ctx = contextOf(principal);
  if (!ctxCan(ctx, "tenant.admin", { tenantId }))
    return <AdminNoPermission settingsHref="/admin/settings" />;
  const [{ tenants, active }, newTenant] = await Promise.all([
    loadTenantTabs(principal, tenantId),
    ctxCan(ctx, "tenant.create") ? newTenantOptions(ctx) : Promise.resolve(null),
  ]);
  return <TenantShell tenants={tenants} active={active} newTenant={newTenant}>{children}</TenantShell>;
}
