"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { setActiveTenantAction } from "@/app/(dashboard)/schemas/tenant-actions";
import { useInvalidateDomainsTree } from "@/hooks/useDomainsTree";
import { announceTenantsChanged } from "@/lib/tenant-events";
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
  { href: "/admin/tenant/events", label: "Authoring" },
  { href: WORKFLOWS, label: "Workflows" },
] as const;

const sectionActive = (href: string, pathname: string) => pathname === href || (href === WORKFLOWS && pathname.startsWith(WORKFLOWS + "/"));

const TAB = "rounded-md px-space-3 py-space-2 text-body-small transition-colors focus-visible:outline-2 focus-visible:outline-ring";

/**
 * Admin › Tenant: one tab per tenant the viewer administers (and ＋ New tenant for a platform administrator), the active tenant's name, slug and
 * description, and its configuration sections. A tenant tab switches the ACTIVE tenant — the same choice as the top-bar switcher — so every
 * section, and every page outside Admin, shows that tenant.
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
    <div className="flex min-w-0 flex-col gap-space-4">
      <nav aria-label="Tenants" className="flex min-w-0 items-center gap-space-1 overflow-x-auto border-b border-border pb-space-2">
        {tenants.map((tenant) => {
          const current = tenant.id === active.id;
          return (
            <button key={tenant.id} type="button" data-testid="tenant-tab" data-tenant-id={tenant.id}
              aria-current={current ? "true" : undefined} aria-busy={pendingId === tenant.id || undefined}
              disabled={switching && !current} onClick={() => select(tenant.id)} title={tenant.description || tenant.name}
              className={cn(TAB, "shrink-0 whitespace-nowrap disabled:opacity-60", current ? "bg-primary/10 font-medium text-foreground ring-1 ring-primary/30" : "text-muted-foreground hover:bg-accent/50 hover:text-foreground")}>
              {tenant.name}
            </button>
          );
        })}
        {newTenant && (
          <button type="button" data-testid="tenant-tab-new" onClick={() => setCreating(true)}
            className={cn(TAB, "ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-primary hover:bg-accent/50")}>
            <Plus className="size-4" aria-hidden="true" />
            New tenant
          </button>
        )}
      </nav>
      <header className="flex flex-col gap-space-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 flex-wrap items-baseline gap-space-2">
            <h2 className="truncate text-heading-3 text-foreground">{active.name}</h2>
            <code className="rounded bg-muted px-1.5 py-0.5 text-caption text-muted-foreground" title="Tenant slug">{active.slug}</code>
          </div>
          <p className="text-body-small text-muted-foreground">{active.description || "No description yet. Add one in Details."}</p>
        </div>
        <nav aria-label="Tenant configuration" className="flex flex-wrap gap-space-1 border-b border-border pb-space-2">
          {SECTIONS.map(({ href, label }) => {
            const current = sectionActive(href, pathname);
            return (
              <Link key={href} href={href} aria-current={current ? "page" : undefined}
                className={cn(TAB, current ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent/50 hover:text-foreground")}>
                {label}
              </Link>
            );
          })}
        </nav>
      </header>
      {/* Keyed by the tenant: a section that loads its data on mount (Workflows, Storage, Domains) starts over for the tenant switched to. */}
      <div key={active.id} className="min-w-0">{children}</div>
      {newTenant && (
        <NewTenantDialog key={creating ? "open" : "closed"} options={newTenant} open={creating} onOpenChange={setCreating} onCreated={created} />
      )}
    </div>
  );
}
