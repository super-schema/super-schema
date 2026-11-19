"use server";

import { revalidatePath } from "next/cache";
import { contextOf, guardActiveTenant } from "@/lib/action-context";
import { updateTenantDetails } from "@/services/tenant-details.service";

export async function saveTenantDetailsAction(input: unknown) {
  const access = await guardActiveTenant("tenant.admin", { label: "Tenant" });
  if (!access.allowed) return { error: access.refusal.error };
  const result = await updateTenantDetails(access.resource.tenantId!, input, contextOf(access.principal));
  if (!result.success) return { error: result.error.message };
  // The tenant name appears in the top bar and tenant switcher on every page.
  revalidatePath("/", "layout");
  return { success: true as const, data: result.data };
}
