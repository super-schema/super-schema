import { requirePageAccess } from "@/lib/access/page-access";
import { contextOf } from "@/lib/action-context";
import { OpenConfigDraftNotice } from "@/components/gitops/OpenConfigDraftNotice";
import { AdminNoPermission } from "@/components/custom/admin/AdminShell";
import { TenantDetailsSettings } from "@/components/custom/admin/TenantDetailsSettings";
import { TenantSchemaPolicySettings } from "@/components/custom/admin/TenantSchemaPolicySettings";
import { loadTenantDetails, loadTenantSchemaPolicy } from "@/services/tenant-details.service";

export default async function TenantDetailsPage() {
  const { principal, tenantId } = await requirePageAccess();
  const serviceContext = { ...contextOf(principal), tenantId };
  const result = await loadTenantDetails(tenantId, serviceContext);
  if (!result.success) return <AdminNoPermission settingsHref="/admin/settings" />;
  const schemaPolicy = await loadTenantSchemaPolicy(tenantId, serviceContext);
  return (
    <div className="space-y-space-10">
      <OpenConfigDraftNotice />
      <TenantDetailsSettings key={`details-${tenantId}`} initial={result.data} />
      {schemaPolicy.success && <TenantSchemaPolicySettings key={`policy-${tenantId}`} initial={schemaPolicy.data} />}
    </div>
  );
}
