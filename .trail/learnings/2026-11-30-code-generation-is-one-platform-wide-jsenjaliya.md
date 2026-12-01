---
title: "Code generation is one platform-wide setting under Emitters, and tenant tabs switch the active tenant"
author: Jsenjaliya
date: 2026-11-30
branch: feat/exact-event-names
cost: { minutes: 1, tokens: 2393 }
id: l-f394b1af
scope: repo
status: active
src: agent
touches:
  - src/components/custom/admin/TenantShell.tsx
---

## Decided
- Code generation settings (enabled generators, default/enforced options, package pattern) are platform-wide, not per tenant. The user sees them as runtime config ("what modules this server offers"), so they live under Admin › Emitters › Code generation and need emitter.manage (platform admin). Tenant admins no longer edit them.
- Admin › Tenant shows one tab per tenant the viewer administers plus "＋ New tenant" (platform admin). A tenant tab switches the ACTIVE tenant cookie (same as the top-bar switcher) instead of putting the tenant in the URL: every tenant page and server action already reads the active tenant, so URL-scoping would mean rewiring dozens of actions.
- Workflows (environments, connections, default workflow, target routing, GitOps) live under Tenant; there is no top-level Workflows admin tab and no redirect from /admin/workflows (beta, no shims).

## Tried and ruled out
- Split model (platform availability + per-tenant choice) and "move the screen only" were rejected: more moving parts, and Emitters is not tenant-scoped.

## Watch out
- Anything under the Tenant shell that loads data once on mount must restart on a tenant switch; TenantShell keys its section by the active tenant id for this. Sibling components keyed by the same value (both Details forms used key={tenantId}) made the form keep the old tenant's values after a switch.
- Other client caches of the tenant list (top-bar switcher) listen for the "superschema:tenants-changed" window event; announce it after a switch, create or rename.
- A saved-but-empty codegen form is {"enabled":{},"defaults":{},"locked":{}}, not {}; rank "configured" by an enabled generator, not by != '{}'.

In the code: src/services/codegen-settings.service.ts (loadCodegenSettings), prisma/migrations/20261130100000_platform_code_generators, src/components/custom/admin/TenantShell.tsx, src/services/tenant-tabs.service.ts, src/lib/tenant-events.ts, src/app/(dashboard)/admin/tenant/workflows/, src/app/(dashboard)/admin/emitters/codegen/.
