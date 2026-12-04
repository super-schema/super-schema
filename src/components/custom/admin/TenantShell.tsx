"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { setActiveTenantAction } from "@/app/(dashboard)/schemas/tenant-actions";
import { useInvalidateDomainsTree } from "@/hooks/useDomainsTree";
import { announceTenantsChanged } from "@/lib/tenant-events";
import { Tabs, TabsFolderPanel, TabsList, TabsNav, TabsNavLink, TabsTrigger } from "@/components/ui/tabs";
import { NewTenantDialog } from "@/components/custom/admin/NewTenantDialog";
import type { TenantTab } from "@/services/tenant-tabs.service";
import type { NewTenantOptions } from "@/services/tenant-storage.service";

const WORKFLOWS = "/admin/tenant/workflows";

const SECTIONS = [
  { href: "/admin/tenant/details", label: "Details" },
  { href: "/admin/tenant", label: "Domains" },
  { href: "/admin/tenant/storage", label: "Storage & onboarding" },
  { href: "/admin/tenant/dictionaries", label: "Dictionaries" },
  { href: "/admin/tenant/attributes", label: "Custom attributes" },
  { href: "/admin/tenant/secrets", label: "Secrets" },
  { href: "/admin/tenant/events", label: "Authoring" },
  { href: WORKFLOWS, label: "Workflows" },
] as const;

const sectionActive = (href: string, pathname: string) => pathname === href || (href === WORKFLOWS && pathname.startsWith(WORKFLOWS + "/"));

/**
 * Admin › Tenant: one folder tab per tenant (the shared Tabs, `variant="folder"`) the viewer administers (and ＋ New tenant for a platform administrator) and the active
 * tenant's configuration sections. The tab names the tenant and its tooltip carries the description, so there is no separate header. A
 * tenant tab switches the ACTIVE tenant — the same choice as the top-bar switcher — so every section, and every page outside Admin, shows
 * that tenant.
 */
export function TenantShell({ tenants, active, newTenant, children }: {
  tenants: TenantTab[];
  active: TenantTab;
  /** The New tenant dialog's options; null when the viewer may not create a tenant. */
  newTenant: NewTenantOptions | null;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const invalidateDomainsTree = useInvalidateDomainsTree();
  const [switching, startSwitch] = useTransition();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const tabsRef = useRef<HTMLDivElement>(null);

  // The tab row scrolls sideways when it holds more tenants than fit; keep the active tenant's tab in view.
  useEffect(() => {
    tabsRef.current?.querySelector<HTMLElement>("[data-active]")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active.id]);

  function select(tenantId: string) {
    if (tenantId === active.id || switching) return;
    setPendingId(tenantId);
    startSwitch(async () => {
      const result = await setActiveTenantAction(tenantId);
      setPendingId(null);
      if (result?.error) {
        toast.error(result.error);
        return;
      }
      invalidateDomainsTree();
      announceTenantsChanged();
      // The same section of the other tenant; a query (a product picked on the GitOps page) belongs to the tenant left behind.
      router.replace(pathname);
      router.refresh();
    });
  }

  function created() {
    invalidateDomainsTree();
    announceTenantsChanged();
    router.push("/admin/tenant/details");
    router.refresh();
  }

  return (
    <div className="flex min-w-0 flex-col">
      <nav aria-label="Tenants" className="flex min-w-0 items-end gap-space-2">
        <Tabs value={active.id} onValueChange={(value) => select(String(value))} className="min-w-0 flex-1">
          <TabsList variant="folder" ref={tabsRef}>
            {tenants.map((tenant) => {
              const current = tenant.id === active.id;
              return (
                <TabsTrigger key={tenant.id} value={tenant.id} data-testid="tenant-tab" data-tenant-id={tenant.id}
                  aria-busy={pendingId === tenant.id || undefined} disabled={switching && !current}
                  title={tenant.description ? `${tenant.name} — ${tenant.description}` : tenant.name}>
                  <span className="max-w-60 truncate">{tenant.name}</span>
                </TabsTrigger>
              );
            })}
          </TabsList>
        </Tabs>
        {newTenant && (
          <button type="button" data-testid="tenant-tab-new" onClick={() => setCreating(true)}
            className="mb-1 inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-space-2 py-1 text-body-small text-primary transition-colors hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring">
            <Plus className="size-4" aria-hidden="true" />
            New tenant
          </button>
        )}
      </nav>
      <TabsFolderPanel attachedStart={tenants[0]?.id === active.id} className="flex flex-col gap-space-4 px-space-4 pb-space-6 pt-0">
        <TabsNav variant="line" aria-label="Tenant configuration">
          {SECTIONS.map(({ href, label }) => (
            <TabsNavLink key={href} href={href} active={sectionActive(href, pathname)}>{label}</TabsNavLink>
          ))}
        </TabsNav>
        {/* Keyed by the tenant: a section that loads its data on mount (Workflows, Storage, Domains) starts over for the tenant switched to. */}
        <div key={active.id} className="min-w-0">{children}</div>
      </TabsFolderPanel>
      {newTenant && (
        <NewTenantDialog key={creating ? "open" : "closed"} options={newTenant} open={creating} onOpenChange={setCreating} onCreated={created} />
      )}
    </div>
  );
}
