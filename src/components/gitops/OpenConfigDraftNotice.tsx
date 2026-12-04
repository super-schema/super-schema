import { requirePageAccess } from "@/lib/access/page-access";
import { contextOf } from "@/lib/action-context";
import { openConfigDraft } from "@/services/gitops/config-drafts";
import { ConfigDraftNotice } from "./ConfigDraftNotice";

/** The current user's open configuration draft for this tenant (or product), rendered as the notice; nothing for a database-mode tenant or when nothing is pending. */
export async function OpenConfigDraftNotice({ productId }: { productId?: string } = {}) {
  const { principal, tenantId } = await requirePageAccess();
  const draft = await openConfigDraft({ tenantId, productId }, { ...contextOf(principal), tenantId });
  return <ConfigDraftNotice draft={draft} />;
}
