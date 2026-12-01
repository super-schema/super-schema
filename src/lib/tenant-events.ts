/**
 * The browser-wide signal that the tenants a user sees changed: the active tenant was switched from the Tenant admin tabs, a tenant was
 * created, or one was renamed. Client components that cache the tenant list (the top-bar switcher) listen and reload.
 */
export const TENANTS_CHANGED_EVENT = "superschema:tenants-changed";

export function announceTenantsChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(TENANTS_CHANGED_EVENT));
}
