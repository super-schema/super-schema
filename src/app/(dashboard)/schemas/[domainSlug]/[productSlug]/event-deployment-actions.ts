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
import { recordEventDeployment, removeEventDeploymentRecord } from "@/services/events/event-deployment-records.service";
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
export async function executeEventDeploymentAction(eventId: string, productId: string, input: unknown) {
  return call(productId, "deploy.run", async (ctx) => {
    const result = await workflows.queueDeployment({ kind: "event", id: eventId, productId }, input, ctx);
    if (result.status === "QUEUED") after(async () => { await workflows.processDeploymentRun(result.id); });
    revalidatePath("/schemas", "layout");
    return result;
  });
}
export async function refreshEventDeploymentReceiptAction(eventId: string, productId: string, runId: string) {
  return call(productId, "deploy.read", (ctx) => workflows.refreshDeploymentReceipt({ kind: "event", id: eventId, productId }, runId, ctx));
}
export async function recordEventDeploymentAction(eventId: string, productId: string, input: unknown) {
  return call(productId, "deploy.run", (ctx) => recordEventDeployment(eventId, productId, input, ctx));
}
export async function removeEventDeploymentRecordAction(eventId: string, productId: string, environment: string) {
  return call(productId, "deploy.run", (ctx) => removeEventDeploymentRecord(eventId, productId, environment, ctx));
}
/** Packages each schema of one event version gets in generated code (own override or tenant pattern). */
export async function getEventCodegenPackagesAction(eventId: string, productId: string, version: number) {
  return call(productId, "deploy.read", (ctx) => getEventCodegenPackages(eventId, productId, z.number().int().positive().parse(version), ctx));
}
const OverrideInput = z.object({ subject: z.object({ kind: z.enum(["event", "entity"]), id: z.string().min(1).max(100) }).strict(), language: z.string().min(1).max(20), packageName: z.string().max(250).nullable() }).strict();
export async function saveCodegenPackageOverrideAction(eventId: string, productId: string, input: unknown) {
  return call(productId, "deploy.read", (ctx) => saveCodegenPackageOverride({ eventId, productId, ...OverrideInput.parse(input) }, ctx));
}
