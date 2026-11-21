/** Deprecating a released entity version (or withdrawing that), recorded in the entity's metadata: released rows are immutable. */
import type { Prisma } from "@/generated/prisma/client";
import { withAudit } from "@/lib/audit";
import { parseVersionLabel, storedVersionWhere, formatVersionLabel } from "@/lib/entity-versioning/version-math";
import { readVersionDeprecations } from "@/lib/entity-versioning/version-lifecycle";
import { ok, err, type Result } from "@/types/result";
import type { ServiceContext } from "@/types/service-context";

const SUNSET = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Marks the released version `label` deprecated (with an optional sunset date and reason), or, with `input` null, withdraws the
 * deprecation. Only released versions: a snapshot is replaced by its next save, not deprecated.
 */
export async function setVersionDeprecation(
  entityId: string,
  label: string,
  input: { sunset?: string; reason?: string } | null,
  ctx: ServiceContext
): Promise<Result<Record<string, unknown>>> {
  const parsed = parseVersionLabel(label);
  if (!parsed.success || parsed.data.stage !== "RELEASED") return err({ code: "VALIDATION_ERROR", message: `"${label}" is not a released version label` });
  if (input?.sunset !== undefined && input.sunset !== "" && !SUNSET.test(input.sunset)) return err({ code: "VALIDATION_ERROR", message: "The sunset date must be YYYY-MM-DD" });
  if (input?.reason !== undefined && input.reason.length > 500) return err({ code: "VALIDATION_ERROR", message: "The reason must be at most 500 characters" });
  const db = ctx.prisma;
  const { stage, ...number } = storedVersionWhere(parsed.data);
  const version = await db.entityVersion.findUnique({ where: { entityId_major_minor_patch: { entityId, ...number } }, select: { stage: true, major: true, minor: true, patch: true } });
  if (!version || version.stage !== stage) return err({ code: "NOT_FOUND", message: `Version ${label} of this entity was not found` });
  const key = formatVersionLabel(version);

  const tenant = await db.entity.findUnique({ where: { id: entityId }, select: { tenantId: true } });
  if (!tenant) return err({ code: "NOT_FOUND", message: "Entity not found" });
  // The audit entry is written after the transaction (on PGlite's single connection it could not be written inside it).
  const deprecations = await withAudit({
    action: "UPDATE",
    entityType: "Entity",
    entityId,
    userId: ctx.userId,
    tenantId: tenant.tenantId,
    beforeState: { versionDeprecation: { label: key } },
    fn: () =>
      db.$transaction(async (tx) => {
        // The row lock keeps a concurrent metadata write from being lost under this read-modify-write.
        await tx.$queryRaw`SELECT "id" FROM "entities" WHERE "id" = ${entityId} FOR UPDATE`;
        const entity = await tx.entity.findUniqueOrThrow({ where: { id: entityId }, select: { metadata: true } });
        const metadata = (entity.metadata as Record<string, unknown> | null) ?? {};
        const next: Record<string, unknown> = { ...readVersionDeprecations(metadata) };
        if (input === null) delete next[key];
        else next[key] = { deprecatedAt: new Date().toISOString(), ...(input.sunset ? { sunset: input.sunset } : {}), ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}) };
        await tx.entity.update({ where: { id: entityId }, data: { metadata: { ...metadata, versionDeprecations: next } as Prisma.InputJsonValue }, select: { id: true } });
        return { versionDeprecations: next };
      }),
  });
  return ok(deprecations.versionDeprecations);
}
