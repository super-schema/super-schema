/**
 * Classification scale service — the tenant's admin-defined levels as a name -> class map,
 * for `classNumberOf(level, custom)` in `@/lib/classification-scale`.
 */

import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { builtinsAnd, tenantFirst } from "@/lib/taxonomy-scope";

/** Custom (non-system) levels of the built-ins and `tenantId`'s own (its level wins by name), keyed by UPPERCASED name, valued by their 1-5 class. */
export async function loadCustomClassMap(tenantId: string | null | undefined, db: Pick<Prisma.TransactionClient, "classificationLevel"> = prisma): Promise<Map<string, number>> {
  const rows = await db.classificationLevel.findMany({
    where: { isSystem: false, ...builtinsAnd(tenantId) },
    select: { name: true, classNumber: true, tenantId: true },
  });
  return new Map(tenantFirst(rows).map((r) => [r.name.toUpperCase(), r.classNumber]));
}
