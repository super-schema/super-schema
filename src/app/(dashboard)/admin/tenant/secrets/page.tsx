import { requirePageAccess } from "@/lib/access/page-access";
import { contextOf } from "@/lib/action-context";
import { ctxCan } from "@/lib/access";
import { AdminNoPermission } from "@/components/custom/admin/AdminShell";
import { TenantSecretsAdmin } from "@/components/custom/admin/TenantSecretsAdmin";
import { listTenantSecrets } from "@/services/tenant-secret.service";

/** Tenant secrets: the values that connections and webhooks in Git configuration refer to by name. Names only; a value is never sent to the page. */
export default async function TenantSecretsPage() {
  const { principal, tenantId } = await requirePageAccess();
  const ctx = { ...contextOf(principal), tenantId };
  if (!ctxCan(ctx, "tenant.admin", { tenantId })) return <AdminNoPermission settingsHref="/admin/settings" />;
  const secrets = await listTenantSecrets(tenantId, ctx);
  return <TenantSecretsAdmin key={tenantId} secrets={secrets.map((s) => ({ ...s, updatedAt: s.updatedAt.toISOString() }))} />;
}
