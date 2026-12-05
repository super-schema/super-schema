import { NextResponse } from "next/server";
import { z } from "zod";
import { APP_ERRORS, withApiAuth } from "@/lib/access/api";
import { createAiClient } from "@/services/ai.service";
import { resolveAiConfig } from "@/services/ai-config.service";
import { authorizeAiDomain } from "../domain-access";

const BodySchema = z.object({
  domainId: z.string().min(1),
  system: z.string().min(1).max(8000),
  examples: z.array(z.object({ input: z.string().max(4000), output: z.string().max(4000) })).max(12),
  input: z.string().min(1).max(4000),
  schema: z.record(z.string(), z.unknown()),
});

const MAX_SCHEMA_CHARS = 20_000;
const MAX_BODY_CHARS = 64_000;

/** One on-device-pipeline model step answered by the configured server provider. Called only when the taxonomy pack reports a server engine. */
export const POST = withApiAuth(
  "ai.generate",
  async (req, api) => {
    const body: unknown = await req.json().catch(() => null);
    const parsed = BodySchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 });
    if (JSON.stringify(parsed.data.schema).length > MAX_SCHEMA_CHARS) {
      return NextResponse.json({ error: `The schema is too large (over ${MAX_SCHEMA_CHARS} characters).` }, { status: 400 });
    }
    if (JSON.stringify(body).length > MAX_BODY_CHARS) {
      return NextResponse.json({ error: `The request is too large (over ${MAX_BODY_CHARS} characters).` }, { status: 400 });
    }

    const access = await authorizeAiDomain(api, parsed.data.domainId);
    if ("response" in access) return access.response;

    const config = await resolveAiConfig();
    const client = createAiClient(config);
    if (!client) return NextResponse.json({ error: "No server AI provider is configured." }, { status: 503 });

    const { system, examples, input, schema } = parsed.data;
    const prompt = [
      system,
      ...examples.map((e) => `Input: ${e.input}\nOutput: ${e.output}`),
      `Respond with JSON matching: ${JSON.stringify(schema)}`,
      `Input: ${input}\nOutput:`,
    ].join("\n\n");

    // A custom endpoint keeps its own default: some gateways reject `temperature` for newer models (HTTP 400 on every call).
    const result = await client.complete(prompt, config?.provider === "custom" ? {} : { temperature: 0 });
    if (!result.success) return NextResponse.json({ error: result.error.message }, { status: 502 });
    return NextResponse.json({ text: result.data });
  },
  {
    respond: APP_ERRORS,
    allowApiKey: false,
    rateLimit: true,
    respondLimited: ({ retryAfterSeconds }) =>
      NextResponse.json(
        { error: `Too many AI requests in a short time. Try again in ${retryAfterSeconds} seconds.` },
        { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } }
      ),
  }
);
