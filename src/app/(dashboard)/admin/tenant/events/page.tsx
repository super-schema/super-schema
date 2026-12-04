import { requirePageAccess } from "@/lib/access/page-access";
import { contextOf } from "@/lib/action-context";
import { ctxCan } from "@/lib/access";
import { OpenConfigDraftNotice } from "@/components/gitops/OpenConfigDraftNotice";
import { AdminNoPermission } from "@/components/custom/admin/AdminShell";
import { TenantEventSettings } from "@/components/custom/admin/TenantEventSettings";
import { loadEventAuthoringConfiguration } from "@/services/events/event-authoring.service";

export default async function TenantEventsPage() {
  const { principal, tenantId } = await requirePageAccess();
  if (!ctxCan(contextOf(principal), "tenant.admin", { tenantId })) return <AdminNoPermission settingsHref="/admin/settings" />;
  const configuration = await loadEventAuthoringConfiguration(tenantId, undefined, { ...contextOf(principal), tenantId });
  return (
    <div className="flex flex-col gap-space-4">
      <OpenConfigDraftNotice />
      <TenantEventSettings key={tenantId} initial={configuration} />
    </div>
  );
}
