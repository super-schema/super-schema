"use server";

import { revalidatePath } from "next/cache";
import { contextOf, guardActiveTenant } from "@/lib/action-context";
import { saveEventAuthoringConfiguration } from "@/services/events/event-authoring.service";

export async function saveEventAuthoringAction(input: unknown) {
  const access = await guardActiveTenant("tenant.admin", { label: "Tenant" });
  if (!access.allowed) return { error: access.refusal.error };
  const result = await saveEventAuthoringConfiguration(access.resource.tenantId!, input, contextOf(access.principal));
  if (!result.success) return { error: result.error.message };
  revalidatePath("/admin/tenant/events");
  revalidatePath("/schemas", "layout");
  return { success: true as const, data: result.data };
}
