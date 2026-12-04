import type { PrismaClient } from "@/generated/prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { ctxCan } from "@/lib/access/context";
import { normalizeEventAuthoring, type EventAuthoringConfiguration } from "@/lib/events/authoring";
import { CHANNEL_NAME_CASES, templateProblem } from "@/lib/events/channel-naming";
import { err, ok, type Result } from "@/types/result";
import type { ServiceContext } from "@/types/service-context";

const schemaBasePath = z.string().trim().max(2048).refine((value) => {
  // A leading backslash is read as a slash by browsers, so "/\host" would be a protocol-relative URL: refuse both.
  if (value === "" || /^\/(?![/\\])[^\s?#\\]*$/.test(value)) return true;
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.search && !url.hash && !url.username && !url.password;
  } catch { return false; }
}, "Use an HTTP(S) URL or a path starting with /, without a query or fragment.").transform((value) => value.replace(/\/+$/, ""));
const channelNamingSchema = z.object({
  template: z.string().trim().superRefine((value, ctx) => {
    const problem = templateProblem(value);
    if (problem) ctx.addIssue({ code: "custom", message: `Channel naming template: ${problem}` });
  }),
  eventNameCase: z.enum(CHANNEL_NAME_CASES),
}).strict();
const configurationSchema = z.object({
  servers: z.boolean(), channels: z.boolean(),
  apis: z.boolean().optional(),
  serversTooltip: z.string().trim().max(500).optional(),
  channelsTooltip: z.string().trim().max(500).optional(),
  schemaBasePath: schemaBasePath.optional(),
  channelNaming: channelNamingSchema.optional(),
}).strict();

export async function loadEventAuthoringConfiguration(tenantId: string, db: Pick<PrismaClient, "tenant"> = prisma): Promise<EventAuthoringConfiguration> {
  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { eventAuthoring: true } });
  return normalizeEventAuthoring(tenant?.eventAuthoring);
}

export async function saveEventAuthoringConfiguration(tenantId: string, input: unknown, ctx: ServiceContext): Promise<Result<EventAuthoringConfiguration>> {
  if (!ctxCan(ctx, "tenant.admin", { tenantId })) return err({ code: "FORBIDDEN", message: "Only a tenant administrator can change event settings." });
  const parsed = configurationSchema.safeParse(input);
  if (!parsed.success) return err({ code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid authoring settings." });
  try {
    await ctx.prisma.tenant.update({ where: { id: tenantId }, data: { eventAuthoring: parsed.data } });
    return ok(parsed.data);
  } catch {
    return err({ code: "DB_ERROR", message: "Could not save event settings. Try again." });
  }
}
