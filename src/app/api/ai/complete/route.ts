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

/** One on-device-pipeline model step answered by the configured server provider. Called only when the taxonomy pack reports a server engine. */
export const POST = withApiAuth(
  "ai.generate",
  async (req, api) => {
    const client = createAiClient(await resolveAiConfig());
    if (!client) return NextResponse.json({ error: "No server AI provider is configured." }, { status: 503 });

    const parsed = BodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 });

    const access = await authorizeAiDomain(api, parsed.data.domainId);
    if ("response" in access) return access.response;

    const { system, examples, input, schema } = parsed.data;
    const prompt = [
      system,
      ...examples.map((e) => `Input: ${e.input}\nOutput: ${e.output}`),
      `Respond with JSON matching: ${JSON.stringify(schema)}`,
      `Input: ${input}\nOutput:`,
    ].join("\n\n");

    const result = await client.complete(prompt, { temperature: 0 });
    if (!result.success) return NextResponse.json({ error: result.error.message }, { status: 502 });
    return NextResponse.json({ text: result.data });
  },
  {
    respond: APP_ERRORS,
    allowApiKey: false,
    rateLimit: true,
    respondLimited: ({ retryAfterSeconds }) =>
      NextResponse.json(
        { error: `Too many suggestions in a short time. Try again in ${retryAfterSeconds} seconds.` },
        { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } }
      ),
  }
);
