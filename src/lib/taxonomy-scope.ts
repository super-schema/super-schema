// Tiers and classification levels come from two places: the app's built-ins (`tenantId: null`) and a Git tenant's own governance.yaml
// (`tenantId` set). A tenant sees both, and its own row replaces the built-in of the same name.

/** Prisma filter: the built-ins plus `tenantId`'s own rows (built-ins only without a tenant). */
export const builtinsAnd = (tenantId: string | null | undefined): { OR: ({ tenantId: null } | { tenantId: string })[] } => ({
  OR: tenantId ? [{ tenantId: null }, { tenantId }] : [{ tenantId: null }],
});

/** One row per name: the tenant's row when it has one, else the built-in. Keeps the input order of the rows that win. */
export function tenantFirst<T extends { name: string; tenantId: string | null }>(rows: readonly T[]): T[] {
  const own = new Set(rows.filter((r) => r.tenantId !== null).map((r) => r.name));
  return rows.filter((r) => r.tenantId !== null || !own.has(r.name));
}
