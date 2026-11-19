import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { APP_ERRORS, withApiAuth } from "@/lib/access/api";
import { applyEnterpriseImport, previewEnterpriseImport } from "@/services/standard-library.service";
import { GENERIC_ACTION_ERROR, actionErrorText, isOpaqueErrorCode } from "@/types/action-result";
import { readImportForm } from "./form";
import { blankAttributesCsv, blankTemplateWorkbook } from "./template";

export const runtime = "nodejs";

/**
 * The enterprise model import (spec §8). `POST` reads the multipart form and either previews the import (writes nothing) or applies it in
 * one transaction. `GET ?format=xlsx|csv` returns the blank template. Tenant administrators only (`tenant.admin`, the tenant the session
 * has active); the service checks the same right again.
 */
export const POST = withApiAuth(
  "tenant.admin",
  async (request, api) => {
    const parsed = await readImportForm(request);
    if (!parsed.ok) return NextResponse.json({ success: false, error: parsed.error }, { status: parsed.status });
    const { files, options, mode } = parsed.request;
    try {
      const result = mode === "apply" ? await applyEnterpriseImport(api.ctx, files, options) : await previewEnterpriseImport(api.ctx, files, options);
      if (!result.success) {
        // Database and internal failures keep their text out of the response (`actionErrorText` gives the generic line for them).
        const { code, message, suggestedFix } = result.error;
        return NextResponse.json({ success: false, error: actionErrorText({ error: message, code, suggestedFix }), code }, { status: statusOfCode(code) });
      }
      // An apply can create domains: the schemas pages (and the layout's explorer) must not keep serving the old domain list.
      if (mode === "apply") revalidatePath("/schemas", "layout");
      return NextResponse.json({ success: true, data: result.data });
    } catch (e: unknown) {
      console.error("[enterprise-import] the import failed", e);
      return NextResponse.json({ success: false, error: GENERIC_ACTION_ERROR, code: "INTERNAL_ERROR" }, { status: 500 });
    }
  },
  { respond: APP_ERRORS, allowApiKey: false }
);

export const GET = withApiAuth(
  "tenant.admin",
  async (request) => {
    const format = new URL(request.url).searchParams.get("format");
    if (format === "xlsx") {
      return new Response(await blankTemplateWorkbook(), {
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": 'attachment; filename="enterprise-import-template.xlsx"',
          "Cache-Control": "no-store",
        },
      });
    }
    if (format === "csv") {
      return new Response(blankAttributesCsv(), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="enterprise-import-attributes.csv"',
          "Cache-Control": "no-store",
        },
      });
    }
    return NextResponse.json({ success: false, error: "Choose a template format: xlsx or csv" }, { status: 400 });
  },
  { respond: APP_ERRORS, allowApiKey: false }
);

/** The HTTP status of a refusal, by its code: a permission or a missing library is 403/404, a change made meanwhile 409, a database failure 500, the rest the caller's to fix. */
function statusOfCode(code: string): 400 | 403 | 404 | 409 | 500 {
  if (code === "FORBIDDEN") return 403;
  if (code === "NOT_FOUND" || code === "LIBRARY_NOT_FOUND") return 404;
  if (code === "USER_MISSING" || code === "CONFLICT") return 409;
  if (isOpaqueErrorCode(code)) return 500;
  return 400;
}
