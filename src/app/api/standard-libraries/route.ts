import { NextResponse } from "next/server";
import { APP_ERRORS, withApiAuth } from "@/lib/access/api";
import { listTenantLibraries } from "@/services/standard-library.service";

/**
 * The tenant's standard libraries, for the entity creation wizard's Standards Library: each library with its entity count and the subject
 * areas (with counts). The templates themselves are paged by `GET /api/standard-libraries/templates`. Any tenant member may read them
 * (`tenant.access`); the service judges the same again. A session only: an API key does not reach the wizard.
 */
export const GET = withApiAuth(
  "tenant.access",
  async (_request, api) => {
    const libraries = await listTenantLibraries(api.ctx);
    if (!libraries.success) {
      return NextResponse.json({ error: libraries.error.message }, { status: libraries.error.code === "FORBIDDEN" ? 403 : 500 });
    }
    return NextResponse.json({ libraries: libraries.data });
  },
  { respond: APP_ERRORS, allowApiKey: false },
);
