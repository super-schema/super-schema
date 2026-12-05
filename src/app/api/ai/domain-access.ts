import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import type { ApiAuth } from "@/lib/access/api";
import { authorizePrincipal } from "@/lib/action-context";

/**
 * The domain an AI route works on: it must be one of the tenant in view AND one the caller may use `ai.generate` on. A domain of another tenant,
 * one no role of the caller covers and one that does not exist are the same 404; a role that covers it but is too low is a 403.
 */
export async function authorizeAiDomain(
  api: ApiAuth,
  domainId: string
): Promise<{ domain: { id: string; name: string; entities: { name: string }[] } } | { response: NextResponse }> {
  const tenantId = api.tenantId as string; // content action: `withApiAuth` always resolves it
  const domain = await prisma.domain.findFirst({
    where: { id: domainId, tenantId },
    include: { entities: { select: { name: true } } },
  });
  const decided = authorizePrincipal(api.principal, "ai.generate", { tenantId, domainId: domain?.id ?? domainId, productId: null }, { code: "NOT_FOUND", message: "Domain not found" });
  if (!domain || (!decided.success && decided.error.code === "NOT_FOUND")) {
    return { response: NextResponse.json({ error: "Domain not found" }, { status: 404 }) };
  }
  if (!decided.success) {
    return { response: NextResponse.json({ error: decided.error.message }, { status: 403 }) };
  }
  return { domain };
}
