// src/services/events/event-lifecycle.service.ts
// Deprecate, retire or reactivate an event (gap report G11). The status is the event's own row, not a version: a deployment reads it when
// it is previewed, and the publish dialog does not change. The change runs under the event's row lock (like a save or a promote) and is
// audited. Rules: src/lib/events/lifecycle.ts (what may move where, the sunset date, the record that is kept).
import { Prisma } from "@/generated/prisma/client";
import { EventLifecycleInputSchema, nextLifecycle, parseDeprecation, type EventDeprecation, type EventLifecycleStatus } from "@/lib/events/lifecycle";
import { err, ok, type Result } from "@/types/result";
import type { ServiceContext } from "@/types/service-context";
import { auditedWrite } from "./audited";
import { assertOwnedEvent, guardRead } from "./service-guards";

export interface EventLifecycleView {
  status: EventLifecycleStatus;
  deprecation: EventDeprecation | null;
}

/** Today as a calendar date (UTC), the day a deprecation is recorded as starting. */
const today = (): string => new Date().toISOString().slice(0, 10);

/**
 * Sets the event's lifecycle to the status in `raw` (validated here: `status`, and for DEPRECATED a `sunset` date, plus an optional
 * replacement event of the same tenant and a reason). A transition the rules do not allow is INVALID_TRANSITION with the reason.
 */
export async function setEventLifecycle(eventId: string, productId: string, raw: unknown, ctx: ServiceContext): Promise<Result<EventLifecycleView>> {
  const parsed = EventLifecycleInputSchema.safeParse(raw);
  if (!parsed.success) return err({ code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid lifecycle change" });
  const input = parsed.data;

  return guardRead(async () => {
    const owned = await assertOwnedEvent(ctx.prisma, eventId, productId);
    if (!owned.success) return owned;
    return auditedWrite({
      action: "SET_EVENT_LIFECYCLE", entityType: "EventSpec", entityId: eventId, userId: ctx.userId,
      run: async () => ctx.prisma.$transaction(
        async (tx): Promise<Result<EventLifecycleView>> => {
          const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "event_specs" WHERE "id" = ${eventId} FOR UPDATE`;
          if (locked.length === 0) return err({ code: "NOT_FOUND", message: `Event "${eventId}" not found` });
          const row = await tx.eventSpec.findUnique({ where: { id: eventId }, select: { tenantId: true, status: true, deprecation: true } });
          if (!row) return err({ code: "NOT_FOUND", message: `Event "${eventId}" not found` });

          if (input.replacementEventId) {
            if (input.replacementEventId === eventId) return err({ code: "VALIDATION_ERROR", message: "An event cannot be its own replacement" });
            // Only an event of this tenant: another tenant's event reads exactly like a missing one.
            const replacement = await tx.eventSpec.findFirst({ where: { id: input.replacementEventId, tenantId: row.tenantId }, select: { id: true } });
            if (!replacement) return err({ code: "VALIDATION_ERROR", message: "The replacement event was not found in this tenant" });
          }

          const next = nextLifecycle({ status: row.status, deprecation: parseDeprecation(row.deprecation) }, input, today());
          if (!next.ok) return err({ code: "INVALID_TRANSITION", message: next.reason });
          await tx.eventSpec.update({
            where: { id: eventId },
            data: {
              status: next.status,
              deprecation: next.deprecation === null ? Prisma.DbNull : (next.deprecation as unknown as Prisma.InputJsonValue),
            },
            select: { id: true },
          });
          return ok({ status: next.status, deprecation: next.deprecation });
        },
        { timeout: 15_000 }
      ),
    });
  });
}
