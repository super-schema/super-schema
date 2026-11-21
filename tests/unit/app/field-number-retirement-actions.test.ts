import { beforeEach, describe, expect, it, vi } from "vitest";

// A Protobuf field number a version gave to a field belongs to that field for good: the add and the update of one field refuse an explicit
// number a version gave to another field, and leave numbering a new field to the database (no number in the write).

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    entity: { findUnique: vi.fn(), update: vi.fn() },
    entityVersion: { findMany: vi.fn() },
    field: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    auditLog: { create: vi.fn() },
    $executeRawUnsafe: vi.fn(),
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/db", () => ({ prisma: mockPrisma }));
vi.mock("@/services/metadata-rederive.service", async () => (await import("../../helpers/no-derivation")).noDerivationModule);
vi.mock("@/lib/access/principal", async () => (await import("../../helpers/access-mocks")).sessionPrincipalModule);
vi.mock("@/lib/auth", () => ({ auth: vi.fn().mockResolvedValue({ user: { id: "user-1" } }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/active-tenant", () => ({ getActiveTenantId: vi.fn().mockResolvedValue("tenant-1") }));

import { addFieldAction, updateFieldAction } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/actions";

const V1 = {
  major: 1, minor: 0, patch: 0, stage: "RELEASED",
  fieldSnapshot: [{ id: "fld-id", name: "id", fieldNumber: 1 }, { id: "fld-email", name: "email", fieldNumber: 2 }, { id: "fld-phone", name: "phone", fieldNumber: 3 }],
};
const EMAIL = { id: "fld-email", entityId: "ent-1", name: "email", slug: "email", type: "string", fieldNumber: 2, decorators: {}, entity: { tenantId: "tenant-1" } };

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.auditLog.create.mockResolvedValue({ id: "audit-1" });
  mockPrisma.entity.findUnique.mockResolvedValue({ id: "ent-1", name: "Customer", tenantId: "tenant-1", metadata: {}, typespecSource: null });
  mockPrisma.entityVersion.findMany.mockResolvedValue([V1]);
  mockPrisma.field.findUnique.mockResolvedValue(EMAIL);
  mockPrisma.field.findFirst.mockResolvedValue(null);
  mockPrisma.field.findMany.mockResolvedValue([]);
  mockPrisma.field.create.mockResolvedValue({ id: "fld-new", entityId: "ent-1", fieldNumber: 4 });
  mockPrisma.field.update.mockResolvedValue({ id: "fld-email" });
  mockPrisma.$transaction.mockImplementation(async (ops: unknown[]) => Promise.all(ops));
});

describe("addFieldAction", () => {
  it("leaves the number of a new field to the database", async () => {
    expect(await addFieldAction("ent-1", "mobile", "string")).toMatchObject({ success: true });
    expect(mockPrisma.field.create.mock.calls[0][0].data.fieldNumber).toBeNull();
  });

  it("refuses a number a version gave to a deleted field, naming it", async () => {
    const result = await addFieldAction("ent-1", "mobile", "string", { fieldNumber: 3 });
    expect(result).toEqual({ code: "VALIDATION_ERROR", error: expect.stringMatching(/Field number 3 belonged to field 'phone' in version 1\.0\.0/) });
    expect(mockPrisma.field.create).not.toHaveBeenCalled();
  });

  it("lets a deleted field come back under its own name and number", async () => {
    expect(await addFieldAction("ent-1", "phone", "string", { fieldNumber: 3 })).toMatchObject({ success: true });
  });
});

describe("updateFieldAction", () => {
  it("refuses moving a field onto a number a version gave to another field", async () => {
    const result = await updateFieldAction("fld-email", { fieldNumber: 3 });
    expect(result).toEqual({ code: "VALIDATION_ERROR", error: expect.stringMatching(/belonged to field 'phone'/) });
    expect(mockPrisma.field.update).not.toHaveBeenCalled();
  });

  it("lets a renamed field keep its own number", async () => {
    expect(await updateFieldAction("fld-email", { name: "mail", fieldNumber: 2 })).toEqual({ success: true });
  });
});

describe("updateFieldAction: a rename of a released entity's field keeps the old name by default", () => {
  const updatedData = () => (mockPrisma.field.update.mock.calls[0]?.[0] as { data: Record<string, unknown> } | undefined)?.data;
  it("adds the old name as an alias when the caller does not choose and the entity has a released version", async () => {
    mockPrisma.field.findUnique.mockResolvedValue({ ...EMAIL, aliases: [], entity: { ...EMAIL.entity, versions: [{ id: "v1" }] } });
    expect(await updateFieldAction("fld-email", { name: "mail" })).toEqual({ success: true });
    expect(updatedData()?.aliases).toEqual(["email"]);
  });
  it("respects an explicit no, and adds nothing for an entity never released", async () => {
    mockPrisma.field.findUnique.mockResolvedValue({ ...EMAIL, aliases: [], entity: { ...EMAIL.entity, versions: [{ id: "v1" }] } });
    await updateFieldAction("fld-email", { name: "mail", keepOldNameAsAlias: false });
    expect(updatedData()?.aliases).toBeUndefined();
    mockPrisma.field.update.mockClear();
    mockPrisma.field.findUnique.mockResolvedValue({ ...EMAIL, aliases: [], entity: { ...EMAIL.entity, versions: [] } });
    await updateFieldAction("fld-email", { name: "mail" });
    expect(updatedData()?.aliases).toBeUndefined();
  });
});
