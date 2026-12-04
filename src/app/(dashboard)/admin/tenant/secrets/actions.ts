"use server";

import { revalidatePath } from "next/cache";
import { contextOf, guardActiveTenant } from "@/lib/action-context";
import { deleteTenantSecret, setTenantSecret } from "@/services/tenant-secret.service";

/** Runs a secret change as the tenant administrator; the answer never carries a secret value. */
async function change(run: (tenantId: string, ctx: ReturnType<typeof contextOf>) => Promise<void>) {
  const access = await guardActiveTenant("tenant.admin", { label: "Tenant" });
  if (!access.allowed) return { error: access.refusal.error };
  try {
    await run(access.resource.tenantId!, contextOf(access.principal));
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not change the secret. Try again." };
  }
  revalidatePath("/admin/tenant/secrets");
  return { success: true as const };
}

export async function setTenantSecretAction(name: string, value: string) {
  return change((tenantId, ctx) => setTenantSecret(tenantId, name, value, ctx));
}

export async function deleteTenantSecretAction(name: string) {
  return change((tenantId, ctx) => deleteTenantSecret(tenantId, name, ctx));
}
