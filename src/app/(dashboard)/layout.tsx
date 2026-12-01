import { prisma } from "@/lib/db";
import { tenantContentStorage } from "@/lib/gitops/tenant-mode";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { adminCapabilities } from "@/lib/access/capabilities";
import { getPrincipal } from "@/lib/access/principal";
import { NO_ACCESS_PATH, getActiveTenantId, isNoTenantAccess } from "@/lib/active-tenant";
import { DashboardClientShell } from "@/components/layout/DashboardClientShell";

/**
 * A convenience for a HARD load of a dashboard page, NOT a boundary. Next renders a layout again only when the navigation needs it: for a request
 * whose layout segment the client router already holds, this code does not run at all, so no page and no loader may count on it. What it does is send
 * a hard load (a first visit, a refresh, a pasted address) the right way:
 *
 * - a request without a session goes to /login (the middleware, `src/middleware.ts`, is the door that runs for every request and does the same first);
 * - a signed-in user who may access no tenant (no role assigned yet, a disabled account, a session whose user is gone: `getActiveTenantId` throws
 *   `NoTenantAccess`) is sent to the "no access yet" screen (`/no-access`) instead of an empty app. A user with a role in a tenant passes whatever the role.
 *
 * What a user may SEE and DO is decided where the data is read: every page and loader that reads the database asks the principal's assignments itself
 * (`requirePageAccess`, `can`, `canListDomain`, `canListProduct`, `readableWhere`: `src/lib/access`), every server action asks `authorize`, every API route
 * `withApiAuth`; a repository scan fails for an action or a route that has none (`tests/unit/access/deny-by-default.test.ts`). A page the layout let through is
 * not thereby readable: it answers 404 for what the caller's roles do not cover.
 */
export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await auth();
  if (!session?.user) redirect("/login");

  let tenantId: string;
  try {
    tenantId = await getActiveTenantId();
  } catch (e: unknown) {
    if (isNoTenantAccess(e)) redirect(NO_ACCESS_PATH);
    throw e;
  }

  // Whether to SHOW the Admin link: the person administers the tenant in view or the platform (the policy's reading, `adminCapabilities`: never a role
  // name). A convenience for the navigation only; the Admin pages and every admin action decide for themselves.
  const [principal,storage] = await Promise.all([getPrincipal(),tenantContentStorage(prisma,tenantId)]);
  const adminArea = principal ? adminCapabilities(principal.assignments, tenantId).area : false;

  return <DashboardClientShell adminArea={adminArea}>{storage === "git" && <a href="/admin/tenant/workflows/gitops" className="mb-4 block rounded-md border border-border px-3 py-2 text-sm text-primary">GitOps storage · browse repository entries and author changes through GitHub PRs</a>}{children}</DashboardClientShell>;
}
