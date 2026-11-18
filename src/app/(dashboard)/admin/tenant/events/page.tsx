import { requirePageAccess } from "@/lib/access/page-access";
import { contextOf } from "@/lib/action-context";
import { ctxCan } from "@/lib/access";
import { AdminNoPermission } from "@/components/custom/admin/AdminShell";
import { TenantEventSettings } from "@/components/custom/admin/TenantEventSettings";
import { loadEventAuthoringConfiguration } from "@/services/events/event-authoring.service";

export default async function TenantEventsPage() {
  const { principal, tenantId } = await requirePageAccess();
  if (!ctxCan(contextOf(principal), "tenant.admin", { tenantId })) return <AdminNoPermission settingsHref="/admin/settings" />;
  const configuration = await loadEventAuthoringConfiguration(tenantId);
  return <TenantEventSettings key={tenantId} initial={configuration} />;
}
