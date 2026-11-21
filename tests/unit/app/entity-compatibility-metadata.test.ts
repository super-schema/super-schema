import { describe, it, expect, vi, beforeEach } from "vitest";

// The entity's own compatibility mode, saved through updateEntityMetadataAction: the key is gated by entity.write, validated against the
// mode list, removed (not stored as null) when the entity inherits, and a Git-stored tenant's refusal says so.

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    entity: { findUnique: vi.fn(), update: vi.fn() },
    auditLog: { create: vi.fn() },
    $executeRawUnsafe: vi.fn(),
    $queryRaw: vi.fn(async () => [{ id: "ent-1" }]),
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/db", () => ({ prisma: mockPrisma }));
vi.mock("@/services/metadata-rederive.service", async () => (await import("../../helpers/no-derivation")).noDerivationModule);
vi.mock("@/lib/access/principal", async () => (await import("../../helpers/access-mocks")).sessionPrincipalModule);
vi.mock("@/lib/auth", () => ({ auth: vi.fn().mockResolvedValue({ user: { id: "user-1" } }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/active-tenant", () => ({ getActiveTenantId: vi.fn().mockResolvedValue("tenant-1") }));

import { updateEntityMetadataAction } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/actions";

const GITOPS = "This tenant stores content in Git. Open GitOps authoring to save a private draft and submit a pull request.";

/** The metadata the last write stored. */
const storedMetadata = () => mockPrisma.entity.update.mock.calls[0][0].data.metadata as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.auditLog.create.mockResolvedValue({ id: "audit-1" });
  mockPrisma.entity.update.mockResolvedValue({ id: "ent-1" });
  mockPrisma.entity.findUnique.mockResolvedValue({ id: "ent-1", tenantId: "tenant-1", metadata: { tags: ["x"] } });
  mockPrisma.$transaction.mockImplementation(async (ops: unknown) =>
    typeof ops === "function" ? (ops as (tx: unknown) => unknown)(mockPrisma) : Promise.all(ops as unknown[])
  );
});

describe("updateEntityMetadataAction: compatibility", () => {
  it("stores the entity's own mode and keeps the other metadata", async () => {
    expect(await updateEntityMetadataAction("ent-1", { compatibility: "FULL" })).toEqual({ success: true });
    // A compatibility change is a draft edit (like tags), so the stored source is marked stale too.
    expect(storedMetadata()).toMatchObject({ tags: ["x"], compatibility: "FULL" });
    expect(mockPrisma.entity.update.mock.calls[0][0].data).toHaveProperty("hasUnpublishedChanges", true);
  });

  it("removes the key when the entity inherits (null is not stored)", async () => {
    mockPrisma.entity.findUnique.mockResolvedValue({ id: "ent-1", tenantId: "tenant-1", metadata: { tags: ["x"], compatibility: "FULL" } });
    expect(await updateEntityMetadataAction("ent-1", { compatibility: null })).toEqual({ success: true });
    expect(storedMetadata()).toMatchObject({ tags: ["x"] });
    expect(storedMetadata()).not.toHaveProperty("compatibility");
  });

  it("refuses a mode outside the list and writes nothing", async () => {
    const result = await updateEntityMetadataAction("ent-1", { compatibility: "SIDEWAYS" });
    expect(result).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(mockPrisma.entity.update).not.toHaveBeenCalled();
  });

  it("tells a Git-stored tenant to use GitOps authoring instead of a generic failure", async () => {
    mockPrisma.entity.update.mockRejectedValue(Object.assign(new Error("refused"), { code: "GITOPS_AUTHORING_REQUIRED" }));
    expect(await updateEntityMetadataAction("ent-1", { compatibility: "FULL" })).toEqual({ error: GITOPS, code: "GITOPS_AUTHORING_REQUIRED" });
  });
});
