import { z } from "zod";
import { isProductionEnvironment, snapshotInProductionMessage } from "@/lib/deployments/environments";
import { EnvironmentDetailsSchema } from "@/lib/deployments/contracts";
import { formatVersionLabel } from "@/lib/entity-versioning/version-math";
import { ctxCan } from "@/lib/access/context";
import { withAudit } from "@/lib/audit";
import { DeliveryError } from "@/lib/deployments/contracts";
import type { ServiceContext } from "@/types/service-context";
import { resolveDefaultWorkflow } from "../deployments/default-workflow";

async function ownedEvent(eventId: string, productId: string, ctx: ServiceContext) {
  const event = await ctx.prisma.eventSpec.findFirst({ where: { id: eventId, productId }, include: { tenant: { select: { deploymentEnvironments: true, deploymentEnvironmentDetails: true } } } });
  if (!event || !ctxCan(ctx, "deploy.run", event)) throw new DeliveryError("Event not found or deployment access denied");
  return event;
}

export async function recordEventDeployment(eventId: string, productId: string, raw: unknown, ctx: ServiceContext) {
  const input = z.object({ version: z.number().int().positive(), environment: z.string().trim().min(1).max(100) }).strict().parse(raw);
  const event = await ownedEvent(eventId, productId, ctx);
  if (!event.tenant.deploymentEnvironments.includes(input.environment)) throw new DeliveryError("Choose an environment configured in tenant settings");
  // The first environment of the default workflow is written by deliveries only: publishing is what puts a version there.
  const workflow = await resolveDefaultWorkflow(ctx.prisma, { kind: "event", id: eventId, productId });
  if (workflow?.environment === input.environment) throw new DeliveryError(`${input.environment} is recorded by publishing; record later environments only`);
  const version = await ctx.prisma.eventSpecVersion.findFirst({ where: { eventSpecId: eventId, sequence: input.version, stage: { in: ["RELEASED", "SNAPSHOT"] } }, select: { id: true, stage: true, major: true, minor: true, patch: true } });
  if (!version) throw new DeliveryError("Choose a released or snapshot version of this event");
  // Production records released versions only, as deployments to it do.
  if (version.stage === "SNAPSHOT" && isProductionEnvironment(input.environment, EnvironmentDetailsSchema.parse(event.tenant.deploymentEnvironmentDetails))) {
    throw new DeliveryError(snapshotInProductionMessage(formatVersionLabel(version, "SNAPSHOT"), input.environment));
  }
  return withAudit({ action: "UPDATE", entityType: "EventDeploymentRecord", entityId: eventId, tenantId: event.tenantId, userId: ctx.userId, fn: async () => {
    // One row per event and environment (a partial unique index, so no Prisma compound key): replace it.
    await ctx.prisma.$transaction(async (tx) => {
      await tx.environmentDeployment.deleteMany({ where: { eventSpecId: eventId, environment: input.environment } });
      await tx.environmentDeployment.create({
        data: { tenantId: event.tenantId, eventSpecId: eventId, eventSpecVersionId: version.id, environment: input.environment, source: "MANUAL", recordedBy: ctx.userId },
      });
    });
    return { recorded: true };
  } });
}

/** Removes a manual record. A delivery's record (`RUN`) is the proof of that delivery: only another delivery replaces it. */
export async function removeEventDeploymentRecord(eventId: string, productId: string, environment: string, ctx: ServiceContext) {
  const event = await ownedEvent(eventId, productId, ctx);
  const row = await ctx.prisma.environmentDeployment.findFirst({ where: { eventSpecId: eventId, environment }, select: { source: true } });
  if (row && row.source !== "MANUAL") throw new DeliveryError(`${environment} was recorded by a delivery; only another delivery replaces it`);
  return withAudit({ action: "DELETE", entityType: "EventDeploymentRecord", entityId: eventId, tenantId: event.tenantId, userId: ctx.userId, fn: async () => {
    await ctx.prisma.environmentDeployment.deleteMany({ where: { eventSpecId: eventId, environment, source: "MANUAL" } });
    return { removed: true };
  } });
}
