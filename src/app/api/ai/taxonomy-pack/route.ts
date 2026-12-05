import { NextResponse } from "next/server";
import { APP_ERRORS, withApiAuth } from "@/lib/access/api";
import { buildTaxonomyPack } from "@/services/ai-taxonomy.service";
import { authorizeAiDomain } from "../domain-access";

/** The taxonomy pack for a domain (preferred types, standards, dictionary, entity names, engine). Same domain authorization as generate-entity. A cheap read: no rate limit. */
export const GET = withApiAuth(
  "ai.generate",
  async (req, api) => {
    const domainId = new URL(req.url).searchParams.get("domainId")?.trim();
    if (!domainId) return NextResponse.json({ error: "domainId is required" }, { status: 400 });

    const access = await authorizeAiDomain(api, domainId);
    if ("response" in access) return access.response;

    const pack = await buildTaxonomyPack(api.tenantId as string, access.domain.id);
    if (!pack.success) return NextResponse.json({ error: pack.error.message }, { status: 500 });
    return NextResponse.json({ pack: pack.data });
  },
  { respond: APP_ERRORS, allowApiKey: false }
);
