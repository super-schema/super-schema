import { NextResponse } from "next/server";
import { APP_ERRORS, withApiAuth } from "@/lib/access/api";
import { loadEnterpriseTaxonomy } from "@/services/enterprise-taxonomy.service";

/**
 * The tenant's enterprise model as matching concepts (`{ enterprise: EnterpriseTaxonomy | null }`) for the AI bench and playground.
 * Standard libraries and the dictionary are readable by any tenant member, so this route asks for the same (`tenant.access`). A session only.
 */
export const GET = withApiAuth(
  "tenant.access",
  async (_req, api) => {
    const taxonomy = await loadEnterpriseTaxonomy(api.tenantId as string);
    if (!taxonomy.success) return NextResponse.json({ error: taxonomy.error.message }, { status: 500 });
    return NextResponse.json({ enterprise: taxonomy.data });
  },
  { respond: APP_ERRORS, allowApiKey: false }
);
