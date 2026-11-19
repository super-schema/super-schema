import { NextResponse } from "next/server";
import { APP_ERRORS, withApiAuth } from "@/lib/access/api";
import { getTenantLibraryTemplates } from "@/services/standard-library.service";

/**
 * One page of the tenant's library templates, for the entity creation wizard. Query: `library` (a library's slug; absent: every library),
 * `category`, `q` (name or description), `page` (1-based), `pageSize` (1 to 100). Answers `{ items, total, page, pageSize }`; `page` is the
 * page served. Any tenant member may read them (`tenant.access`); a session only, as the library list.
 */
export const GET = withApiAuth(
  "tenant.access",
  async (request, api) => {
    const query = Object.fromEntries(new URL(request.url).searchParams);
    const page = await getTenantLibraryTemplates(api.ctx, query);
    if (!page.success) {
      const status = page.error.code === "FORBIDDEN" ? 403 : page.error.code === "VALIDATION_ERROR" ? 400 : 500;
      return NextResponse.json({ error: page.error.message }, { status });
    }
    return NextResponse.json(page.data);
  },
  { respond: APP_ERRORS, allowApiKey: false },
);
