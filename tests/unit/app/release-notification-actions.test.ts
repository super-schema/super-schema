import { beforeEach, describe, expect, it, vi } from "vitest";

const CTX = { userId: "u1", tenantId: "t1" };
const h = vi.hoisted(() => ({
  guard: vi.fn(), promoteEntity: vi.fn(), promoteEvent: vi.fn(), after: vi.fn(), released: vi.fn(), requested: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: { tag: "prisma" } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ unstable_rethrow: vi.fn() }));
// The guard lets the caller through and hands back a fixed context; runMutation runs the action's callback with it.
vi.mock("@/lib/action-context", () => ({
  guardSubject: h.guard,
  contextOf: () => CTX,
  failureOf: (error: { message: string; code: string }) => ({ error: error.message, code: error.code }),
  unexpectedFailure: () => ({ error: "unexpected" }),
  authorizeSubject: vi.fn(),
  toActionResult: (result: unknown) => result,
  runMutation: async (_access: unknown, run: (ctx: typeof CTX) => Promise<unknown>) => run(CTX),
}));
vi.mock("@/lib/after-response", () => ({
  runAfterResponse: (label: string, task: () => unknown) => { h.after(label); return task(); },
}));
vi.mock("@/services/notification.triggers", () => ({ notifyVersionReleased: h.released, notifyReleaseApprovalRequested: h.requested }));
vi.mock("@/services/entity-version.service", () => ({ promoteEntityVersion: h.promoteEntity }));
vi.mock("@/services/events/event-publish.service", () => ({ promoteEvent: h.promoteEvent }));

import { promoteEntityVersionAction } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/version-actions";
import { promoteEventAction } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions";

const VERSION = { id: "ver-1", label: "1.0" };
const governance = (details: unknown) => ({
  success: false as const,
  error: { code: "GOVERNANCE_REQUIRED", message: "Approval required", details },
});

beforeEach(() => {
  vi.clearAllMocks();
  h.guard.mockResolvedValue({ allowed: true, principal: {} });
});

const CASES = [
  { name: "entity", kind: "ENTITY", service: () => h.promoteEntity, run: () => promoteEntityVersionAction("e1") },
  { name: "event", kind: "EVENT", service: () => h.promoteEvent, run: () => promoteEventAction("ev1", "p1") },
] as const;

describe.each(CASES)("release notifications: $name promote action", ({ kind, service, run }) => {
  it("schedules the version-released notification on success", async () => {
    service().mockResolvedValue({ success: true, data: VERSION });
    await run();
    expect(h.released).toHaveBeenCalledWith(kind, "ver-1", CTX);
    expect(h.requested).not.toHaveBeenCalled();
  });

  it("schedules the approval-requested notification when the request was just created", async () => {
    service().mockResolvedValue(governance({ requestId: "req-1", created: true }));
    await run();
    expect(h.requested).toHaveBeenCalledWith("req-1", CTX);
    expect(h.released).not.toHaveBeenCalled();
  });

  it("schedules nothing when the request already existed", async () => {
    service().mockResolvedValue(governance({ requestId: "req-1", created: false }));
    await run();
    expect(h.after).not.toHaveBeenCalled();
    expect(h.requested).not.toHaveBeenCalled();
    expect(h.released).not.toHaveBeenCalled();
  });

  it("schedules nothing when the failure carries no request", async () => {
    service().mockResolvedValue(governance(undefined));
    await run();
    expect(h.after).not.toHaveBeenCalled();
  });
});
