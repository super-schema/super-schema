"use server";

import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { contextOf, guardActiveTenant } from "@/lib/action-context";
import { DeliveryError } from "@/lib/deployments/contracts";
import type { ServiceContext } from "@/types/service-context";
import * as service from "@/services/codegen-settings.service";

/** Platform-wide code generation (Admin › Code Generation › Code generators): a platform administrator's (`emitter.manage`). */
async function call<T>(run: (ctx: ServiceContext) => Promise<T>) {
  try {
    const access = await guardActiveTenant("emitter.manage", { label: "Tenant" });
    if (!access.allowed) return { error: access.refusal.error };
    const data = await run(contextOf(access.principal));
    // Delivery and workflow pickers on the schema pages list the enabled generators.
    revalidatePath("/schemas");
    return { success: true as const, data };
  } catch (e) {
    if (e instanceof ZodError) return { error: e.issues[0]?.message ?? "Invalid code generation settings" };
    if (e instanceof DeliveryError) return { error: e.message };
    return { error: "Could not save or load code generation settings. Check for an unapplied database migration." };
  }
}

export async function getCodeGeneratorSettingsAction() { return call((ctx) => service.getCodeGeneratorSettings(ctx)); }
export async function installCodeGeneratorsAction(parts: unknown) { return call((ctx) => service.installCodeGenerators(parts, ctx)); }
export async function saveCodeGeneratorSettingsAction(input: unknown) { return call((ctx) => service.saveCodeGeneratorSettings(input, ctx)); }
