"use server";

import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { ZodError } from "zod";
import { guardSubject, contextOf } from "@/lib/action-context";
import { DeliveryError } from "@/lib/deployments/contracts";
import { SecretBoxError } from "@/lib/crypto/secret-box";
import type { ServiceContext } from "@/types/service-context";
import * as workflows from "@/services/deployment-workflow.service";
import * as promotions from "@/services/deployments/promotion.service";
import { z } from "zod";
import { getEventCodegenPackages, saveCodegenPackageOverride } from "@/services/codegen-packages.service";

async function call<T>(productId: string, action: "deploy.read" | "deploy.run", run: (ctx: ServiceContext) => Promise<T>): Promise<{ success: true; data: T } | { error: string }> {
  try {
    const access = await guardSubject(action, { kind: "product", id: productId }, { label: "Product" });
    if (!access.allowed) return { error: access.refusal.error };
    return { success: true, data: await run(contextOf(access.principal)) };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ZodError) return { error: error.issues[0]?.message ?? "Invalid deployment settings" };
    if (error instanceof DeliveryError || error instanceof SecretBoxError) return { error: error.message };
    console.error("[eventDeployment] request failed", error);
    return { error: "The event deployment request failed. Check the connection and workflow settings." };
  }
}

export async function getEventDeploymentWorkspaceAction(eventId: string, productId: string) {
  return call(productId, "deploy.read", (ctx) => workflows.getDeploymentWorkspace({ kind: "event", id: eventId, productId }, ctx));
}
export async function previewEventDeploymentAction(eventId: string, productId: string, input: unknown) {
  return call(productId, "deploy.run", (ctx) => workflows.previewDeployment({ kind: "event", id: eventId, productId }, input, ctx));
}
/** Discards the caller's stored Git preview (and identical ones) so the next preview regenerates; nothing was written to the repository. */
export async function discardEventDeploymentPreviewAction(eventId: string, productId: string, runId: string) {
  return call(productId, "deploy.run", (ctx) => workflows.discardDeploymentPreview({ kind: "event", id: eventId, productId }, runId, ctx));
}
export async function executeEventDeploymentAction(eventId: string, productId: string, input: unknown) {
  return call(productId, "deploy.run", async (ctx) => {
    const result = await workflows.queueDeployment({ kind: "event", id: eventId, productId }, input, ctx);
    if (result.status === "QUEUED") after(async () => { await workflows.processDeploymentRun(result.id); });
    revalidatePath("/schemas", "layout");
    return result;
  });
}
const PromotionTarget = z.object({ workflowId: z.string().min(1).max(100), version: z.number().int().positive(), environment: z.string().min(1).max(100) });
const PromotionPreview = PromotionTarget.extend({ selectedCommits: z.array(z.string().min(1).max(100)).max(250), idempotencyKey: z.string().uuid() }).strict();
/** The commits that make up a version on the environment below `target.environment`, which a promotion lets the promoter choose from. */
export async function listEventPromotionSourcesAction(eventId: string, productId: string, target: unknown) {
  return call(productId, "deploy.read", (ctx) => promotions.listPromotionSources({ kind: "event", id: eventId, productId }, PromotionTarget.strict().parse(target), ctx));
}
export async function previewEventPromotionAction(eventId: string, productId: string, input: unknown) {
  return call(productId, "deploy.run", (ctx) => promotions.previewPromotion({ kind: "event", id: eventId, productId }, PromotionPreview.parse(input), ctx));
}
export async function confirmEventPromotionAction(eventId: string, productId: string, input: unknown) {
  return call(productId, "deploy.run", async (ctx) => {
    const result = await promotions.confirmPromotion({ kind: "event", id: eventId, productId }, input, ctx);
    if (result.status === "QUEUED") after(async () => { await workflows.processDeploymentRun(result.id); });
    revalidatePath("/schemas", "layout");
    return result;
  });
}
/** The promotion a run carries (its selected commits), or null when the run is not a promotion. */
export async function getEventRunPromotionAction(eventId: string, productId: string, runId: string) {
  return call(productId, "deploy.read", (ctx) => promotions.getRunPromotion({ kind: "event", id: eventId, productId }, z.string().min(1).max(100).parse(runId), ctx));
}
const CompareInput = z.object({ workflowId: z.string().min(1).max(100), a: z.string().min(1).max(100), b: z.string().min(1).max(100) }).strict();
/** The files that differ between the newest versions recorded on two environments. */
export async function compareEventEnvironmentsAction(eventId: string, productId: string, input: unknown) {
  return call(productId, "deploy.read", (ctx) => promotions.compareEnvironments({ kind: "event", id: eventId, productId }, CompareInput.parse(input), ctx));
}
export async function refreshEventDeploymentReceiptAction(eventId: string, productId: string, runId: string) {
  return call(productId, "deploy.read", (ctx) => workflows.refreshDeploymentReceipt({ kind: "event", id: eventId, productId }, runId, ctx));
}
/** Packages each schema of one event version gets in generated code (own override or tenant pattern). */
export async function getEventCodegenPackagesAction(eventId: string, productId: string, version: number) {
  return call(productId, "deploy.read", (ctx) => getEventCodegenPackages(eventId, productId, z.number().int().positive().parse(version), ctx));
}
const OverrideInput = z.object({ subject: z.object({ kind: z.enum(["event", "entity"]), id: z.string().min(1).max(100) }).strict(), language: z.string().min(1).max(20), packageName: z.string().max(250).nullable() }).strict();
export async function saveCodegenPackageOverrideAction(eventId: string, productId: string, input: unknown) {
  return call(productId, "deploy.run", (ctx) => saveCodegenPackageOverride({ eventId, productId, ...OverrideInput.parse(input) }, ctx));
}
