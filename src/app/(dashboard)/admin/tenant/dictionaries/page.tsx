import { requirePageAccess } from "@/lib/access/page-access";
import { contextOf } from "@/lib/action-context";
import { ctxCan } from "@/lib/access";
import { parseFieldListQuery } from "@/lib/field-dictionary/list-query";
import { OpenConfigDraftNotice } from "@/components/gitops/OpenConfigDraftNotice";
import { AdminNoPermission } from "@/components/custom/admin/AdminShell";
import { DictionariesAdmin } from "@/components/custom/admin/DictionariesAdmin";
import { dictionariesOverviewAction, fieldDictionaryPageAction } from "../../settings/dictionaries/actions";

/**
 * Tenant dictionaries: the Field Dictionary and the Metadata Attribute Dictionary (with packs). A tenant administrator's page (`tenant.admin`).
 * The field list reads its page from the URL (`?q=&page=&pageSize=`), so a shared link opens the same view.
 */
export default async function DictionariesPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const { principal, tenantId } = await requirePageAccess(),
    ctx = { ...contextOf(principal), tenantId };
  if (!ctxCan(ctx, "tenant.admin", { tenantId })) return <AdminNoPermission settingsHref="/admin/settings" />;
  const query = parseFieldListQuery(searchParams ? await searchParams : {});
  const [overview, fields] = await Promise.all([dictionariesOverviewAction(), fieldDictionaryPageAction(query)]);
  if ("error" in overview) return <AdminNoPermission settingsHref="/admin/settings" />;
  return (
    <div className="flex flex-col gap-space-4">
      <OpenConfigDraftNotice />
      <DictionariesAdmin
        key={tenantId}
        initial={overview.data}
        section="fields"
        initialQuery={query}
        initialFields={"data" in fields ? fields.data : undefined}
      />
    </div>
  );
}
