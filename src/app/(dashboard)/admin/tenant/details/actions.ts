"use server";

import { revalidatePath } from "next/cache";
import { contextOf, guardActiveTenant } from "@/lib/action-context";
import { updateTenantDetails, updateTenantSchemaPolicy } from "@/services/tenant-details.service";

export async function saveTenantDetailsAction(input: unknown) {
  const access = await guardActiveTenant("tenant.admin", { label: "Tenant" });
  if (!access.allowed) return { error: access.refusal.error };
  const result = await updateTenantDetails(access.resource.tenantId!, input, contextOf(access.principal));
  if (!result.success) return { error: result.error.message };
  // The tenant name appears in the top bar and tenant switcher on every page.
  revalidatePath("/", "layout");
  return { success: true as const, data: result.data };
}

export async function saveTenantSchemaPolicyAction(input: unknown) {
  const access = await guardActiveTenant("tenant.admin", { label: "Tenant" });
  if (!access.allowed) return { error: access.refusal.error };
  const result = await updateTenantSchemaPolicy(access.resource.tenantId!, input, contextOf(access.principal));
  if (!result.success) return { error: result.error.message };
  // The tenant default is the last level of every entity's, product's and event's effective mode: the schema pages show it.
  revalidatePath("/schemas", "layout");
  revalidatePath("/admin/tenant/details");
  return { success: true as const, data: result.data };
}
