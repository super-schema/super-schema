import { NextResponse } from "next/server";
import { APP_ERRORS, withApiAuth } from "@/lib/access/api";
import { authorizeAiDomain } from "../domain-access";
import { generateEntityFromDescription, isAiConfigured } from "@/services/ai.service";
import { getEnterpriseIndex } from "@/services/enterprise-taxonomy.service";
import { GenerateEntityInputSchema } from "@/types/schemas/ai";

/**
 * Suggest an entity for a domain from a description. The domain must be one of the tenant in view AND one the caller may write to with `ai.generate`
 * (an author of that domain or above): its name and its entity names go to the AI provider. A domain of another tenant, one no role of the caller
 * covers and one that does not exist are the same 404; a role that covers it but is too low is a 403. A user with no role at all is told 404 before
 * anything else. Answers to a session only.
 */
export const POST = withApiAuth(
  "ai.generate",
  async (req, api) => {
    if (!(await isAiConfigured())) {
      return NextResponse.json(
        {
          error:
            "AI generation is not configured on this server. Set a provider in Admin > AI, or set AI_PROVIDER and AI_BASE_URL, or create the entity manually.",
        },
        { status: 503 }
      );
    }

    const body = await req.json().catch(() => null);
    const parsed = GenerateEntityInputSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid request" },
        { status: 400 }
      );
    }

    // The domain must be one of the tenant being viewed and one the caller may use: another tenant's, an uncovered and a missing domain are the same 404.
    const access = await authorizeAiDomain(api, parsed.data.domainId);
    if ("response" in access) return access.response;
    const { domain } = access;

    // The tenant's enterprise model grounds the suggestion (null without one: the prompt is then as before).
    const enterprise = await getEnterpriseIndex(api.tenantId as string);
    const result = await generateEntityFromDescription(
      parsed.data.description,
      { domainName: domain.name, existingEntityNames: domain.entities.map((e) => e.name) },
      enterprise
    );

    if (!result.success) {
      const status = result.error.code === "AI_NOT_CONFIGURED" ? 503 : 502;
      return NextResponse.json({ error: result.error.message }, { status });
    }

    return NextResponse.json({ suggestion: result.data });
  },
  {
    respond: APP_ERRORS,
    allowApiKey: false,
    // Every suggestion is a paid provider call: a signed-in user gets the same allowance as the REST API's principal, and the refusal is the app's
    // own shape (`error` as a string, which the client reads), not the REST envelope.
    rateLimit: true,
    respondLimited: ({ retryAfterSeconds }) =>
      NextResponse.json(
        { error: `Too many suggestions in a short time. Try again in ${retryAfterSeconds} seconds.` },
        { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } }
      ),
  }
);
