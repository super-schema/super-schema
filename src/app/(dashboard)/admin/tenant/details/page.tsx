import { requirePageAccess } from "@/lib/access/page-access";
import { contextOf } from "@/lib/action-context";
import { AdminNoPermission } from "@/components/custom/admin/AdminShell";
import { TenantDetailsSettings } from "@/components/custom/admin/TenantDetailsSettings";
import { loadTenantDetails } from "@/services/tenant-details.service";

export default async function TenantDetailsPage() {
  const { principal, tenantId } = await requirePageAccess();
  const result = await loadTenantDetails(tenantId, { ...contextOf(principal), tenantId });
  if (!result.success) return <AdminNoPermission settingsHref="/admin/settings" />;
  return <TenantDetailsSettings key={tenantId} initial={result.data} />;
}
