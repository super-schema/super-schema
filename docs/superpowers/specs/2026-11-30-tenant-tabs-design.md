# Tenant tabs, Workflows under Tenant, platform-wide code generation

Date: 2026-11-30 · Status: approved

## Intent

Admins could not find how to add a tenant: the only "New tenant" button sat on Tenant › Storage & onboarding, and no page listed tenants.
Everything tenant-scoped should live under one Tenant area, with one tab per tenant, and platform-wide runtime configuration should live
under Emitters.

## Goals

- Admin › Tenant shows one horizontal tab per tenant the viewer administers (platform admin: every active tenant) and a "＋ New tenant"
  tab for platform administrators.
- The Tenant header shows the active tenant's real name, slug and description.
- Section tabs under the tenant: Details · Domains · Storage & onboarding · Dictionaries · Custom attributes · Authoring · Workflows.
- Workflows (Environments, Connections, Default workflow, Target routing, GitOps) moves under Tenant; the top-level Workflows tab goes.
- Code generation becomes one platform-wide setting edited under Admin › Emitters › Code generation (platform administrators).

## Non-goals

- Tenant deactivation / deletion UI.
- URL-scoped tenants (`/admin/tenant/<slug>/…`).
- Redirects from old URLs (beta: fix forward, no shims).

## Approaches considered

1. Top-level "Tenants" admin tab listing all tenants — rejected by the user in favour of tabs inside Tenant.
2. **Tenant tabs inside the Tenant area (picked).** Matches how the user thinks of tenant configuration: pick a tenant, see all its
   settings.
3. Only move the New tenant button to Details — too small; tenants stay undiscoverable.

Code generation:
- **A. Fully platform-wide (picked).** One setting for all tenants under Emitters; tenant admins no longer edit it.
- B. Split platform availability / tenant choice — more moving parts than the user wants.
- C. Move the screen only — Emitters is not tenant-scoped, and tenant admins would lose access.

## Design

### Tenant tabs (my call: switch = active tenant)
- Clicking a tenant tab calls `setActiveTenantAction` (the same action as the top-bar switcher), then reloads the current section
  without its query string. Every tenant page and action already reads the active tenant, so nothing else needs rewiring.
- Tabs = tenants where the viewer holds `tenant.admin` (platform admin: all active), plus the active tenant if it is not in that list.
  The row scrolls horizontally when it overflows.
- "＋ New tenant" (capability `tenants` = `tenant.create`) opens the existing New tenant dialog, extracted from
  `TenantStorageSettings` into its own component. On success: the new tenant becomes active, the user lands on its Details.
- The New tenant button and dialog are removed from the Storage page.
- The top-bar switcher refreshes its list and label when tabs switch or a tenant is created/renamed (a window event).

### Workflows under Tenant
- Routes move from `/admin/workflows/*` to `/admin/tenant/workflows/*`; the Workflows section card nav stays inside, minus Code generation.
- `AdminCapabilities.workflows` is removed: `deploy.configure` and `tenant.admin` are both ADMIN at tenant level, so the Tenant tab's
  check covers it.

### Code generation under Emitters
- New singleton table `codegen_config` (`id = 'global'`, `settings JSONB`). Migration copies one tenant's settings (non-empty first,
  system tenant preferred) and drops `tenants.deploymentCodeGenerators`.
- Reading/saving/installing requires `emitter.manage` (platform admin). Delivery, workflow pickers, package naming and plan validation
  read the global settings.
- Emitters gets sub-tabs: Emitters · Code generation (`/admin/emitters/codegen`).
- User-facing hints that pointed at "Admin › Code generators" / `/admin/workflows/codegen` point at Admin › Emitters › Code generation.

## Left to the builder

Exact copy for headers and empty descriptions; test placement; docs wording.
