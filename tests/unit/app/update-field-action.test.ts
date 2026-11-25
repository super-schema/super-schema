import { beforeEach, describe, expect, it, vi } from "vitest";

// updateFieldAction (mass-assignment whitelist, active-tenant ownership) and the atomicity of the entity field actions.

const { mockPrisma, mockGetActiveTenantId } = vi.hoisted(() => ({
  mockGetActiveTenantId: vi.fn(),
  mockPrisma: {
    entity: { findUnique: vi.fn(), update: vi.fn() },
    field: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    entityVersion: { findMany: vi.fn() },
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
vi.mock("@/lib/active-tenant", () => ({ getActiveTenantId: mockGetActiveTenantId }));
vi.mock("@/lib/compiler/typespec-compiler", () => ({ compileTypeSpecWithGovernance: vi.fn() }));

import { MARK_DRAFT_CHANGED_SQL } from "@/lib/entity-versioning/draft-state";
import { GENERIC_ACTION_ERROR } from "@/types/action-result";
import {
  addFieldAction,
  deleteFieldAction,
  updateFieldAction,
} from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/actions";

const asAny = (v: unknown) => v as never;
const update = (id: unknown, data: unknown) => updateFieldAction(asAny(id), asAny(data));

// The write itself refuses a field whose entity was retired meanwhile (the read above only sees it at one moment).
const WHERE_NOT_RETIRED = { id: "fld-1", entity: { status: { not: "RETIRED" } } };

const OWN_FIELD = { id: "fld-1", entityId: "ent-1", name: "email", slug: "email", type: "string", entity: { tenantId: "tenant-1" } };

beforeEach(() => {
  vi.clearAllMocks();
  mockGetActiveTenantId.mockResolvedValue("tenant-1");
  mockPrisma.auditLog.create.mockResolvedValue({ id: "audit-1" });
  // The guard looks the field up with its entity (to place it); the action then reads the plain row.
  const OWN_FIELD_ROW = Object.fromEntries(Object.entries(OWN_FIELD).filter(([key]) => key !== "entity"));
  mockPrisma.field.findUnique.mockImplementation(async (args: { select?: { entity?: unknown } }) => (args.select?.entity ? OWN_FIELD : OWN_FIELD_ROW));
  mockPrisma.field.findFirst.mockResolvedValue(null);
  // An explicit field number is checked against the numbers frozen versions gave to other fields: none here.
  mockPrisma.entityVersion.findMany.mockResolvedValue([]);
  mockPrisma.field.update.mockResolvedValue({ id: "fld-1" });
  mockPrisma.$transaction.mockImplementation(async (ops: unknown[]) => Promise.all(ops));
});

describe("updateFieldAction whitelist", () => {
  const LEGIT = {
    name: "email_address", type: "string", nullable: false, isKey: true, description: "Primary", classification: "PII",
    precision: null, scale: null, fieldNumber: 7, aliases: ["mail"], decorators: { typespec: {} }, sortOrder: 3,
  };

  it("writes exactly the editable columns (every key the UI sends, incl. sortOrder for reorder) plus the server-derived slug", async () => {
    expect(await update("fld-1", LEGIT)).toEqual({ success: true });
    expect(mockPrisma.field.update).toHaveBeenCalledTimes(1);
    expect(mockPrisma.field.update).toHaveBeenCalledWith({ where: WHERE_NOT_RETIRED, data: { ...LEGIT, slug: "email-address" } });
  });

  it("a rename with keepOldNameAsAlias appends the old name to the aliases in the same write; the flag is not a column", async () => {
    mockPrisma.field.findUnique.mockImplementation(async () => ({ ...OWN_FIELD, aliases: ["mail"] }));
    expect(await update("fld-1", { name: "email_address", keepOldNameAsAlias: true })).toEqual({ success: true });
    expect(mockPrisma.field.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ name: "email_address", aliases: ["mail", "email"] }) }));
    expect(mockPrisma.field.update.mock.calls[0][0].data).not.toHaveProperty("keepOldNameAsAlias");
  });

  it("keepOldNameAsAlias on an unchanged name adds nothing, and on an enum field the rename is refused", async () => {
    mockPrisma.field.findUnique.mockImplementation(async () => ({ ...OWN_FIELD, aliases: [] }));
    expect(await update("fld-1", { keepOldNameAsAlias: true, description: "x" })).toEqual({ success: true });
    expect(mockPrisma.field.update.mock.calls[0][0].data).not.toHaveProperty("aliases");
    mockPrisma.field.findUnique.mockImplementation(async () => ({ ...OWN_FIELD, type: "enum", aliases: ["ACTIVE"] }));
    expect(await update("fld-1", { name: "state", keepOldNameAsAlias: true })).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("the drag-reorder payload ({ sortOrder }) alone is accepted", async () => {
    expect(await update("fld-1", { sortOrder: 2 })).toEqual({ success: true });
    expect(mockPrisma.field.update).toHaveBeenCalledWith({ where: WHERE_NOT_RETIRED, data: { sortOrder: 2 } });
  });

  it.each([
    { entityId: "ent2" },
    { tenantId: "other", domainId: null, productId: null, name: "Taken" },
    { id: "someone-elses" },
    { slug: "hijacked" },
    { createdAt: "2020-01-01T00:00:00.000Z" },
    { updatedAt: "2020-01-01T00:00:00.000Z" },
    { description: "ok", entityId: "ent2" },
    JSON.parse('{"__proto__": {"entityId": "ent2"}}'),
  ])("rejects %j with VALIDATION_ERROR before any read or write", async (attack) => {
    const result = await update("fld-1", attack);
    expect(result).toMatchObject({ code: "VALIDATION_ERROR", error: expect.stringMatching(/not editable/) });
    expect(mockPrisma.field.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.field.update).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.$executeRawUnsafe).not.toHaveBeenCalled();
  });

  it("names the rejected keys (so a mixed payload is not silently half-applied)", async () => {
    const result = (await update("fld-1", { description: "ok", entityId: "ent2" })) as { error: string };
    expect(result.error).toContain("entityId");
    expect(mockPrisma.field.update).not.toHaveBeenCalled();
  });

  it.each([{ name: 5 }, { nullable: "yes" }, { fieldNumber: 1.5 }, { fieldNumber: "7" }, { aliases: "a" }, { aliases: [1] }, { decorators: [] }, { decorators: "x" }, { sortOrder: "0" }, { precision: "2" }])(
    "rejects the wrong value type in %j",
    async (data) => {
      expect(await update("fld-1", data)).toMatchObject({ code: "VALIDATION_ERROR" });
      expect(mockPrisma.field.update).not.toHaveBeenCalled();
    }
  );

  it("rejects a non-object payload and a malformed id", async () => {
    for (const data of [null, undefined, "x", 5, []]) expect(await update("fld-1", data)).toMatchObject({ code: "VALIDATION_ERROR" });
    for (const id of [undefined, null, "", 5, {}]) expect(await update(id, { description: "x" })).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(mockPrisma.field.update).not.toHaveBeenCalled();
  });

  it("answers 'Field not found' (NOT_FOUND) for a field of another tenant, exactly like a missing one", async () => {
    mockPrisma.field.findUnique.mockResolvedValue({ ...OWN_FIELD, entity: { tenantId: "tenant-2" } });
    expect(await update("fld-1", { description: "x" })).toEqual({ error: "Field not found", code: "NOT_FOUND" });
    mockPrisma.field.findUnique.mockResolvedValue(null);
    expect(await update("fld-1", { description: "x" })).toEqual({ error: "Field not found", code: "NOT_FOUND" });
    expect(mockPrisma.field.update).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("keeps the audit before-state a plain field row (the ownership join is not audited)", async () => {
    await update("fld-1", { description: "x" });
    const audit = mockPrisma.auditLog.create.mock.calls[0][0] as { data: { beforeState: Record<string, unknown> } };
    expect(audit.data.beforeState).not.toHaveProperty("entity");
    expect(audit.data.beforeState).toMatchObject({ id: "fld-1", entityId: "ent-1" });
  });

  it("returns the generic message (and no driver text) for an unexpected failure; a duplicate name keeps its own message", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mockPrisma.$transaction.mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.5:5432"));
    expect(await update("fld-1", { description: "x" })).toEqual({ error: GENERIC_ACTION_ERROR, code: "INTERNAL_ERROR" });
    mockPrisma.$transaction.mockRejectedValue(new Error("Unique constraint failed on the fields: (`entityId`,`name`)"));
    expect(await update("fld-1", { name: "dup" })).toEqual({ error: "A field with that name already exists" });
    spy.mockRestore();
  });

  it("a rename onto a URL name another field holds names that field, not the typed name (the field being renamed is left out of the lookup)", async () => {
    mockPrisma.field.findFirst.mockImplementation(async (args: { where: { slug?: string } }) => (args.where.slug === "order-id" ? { name: "Order ID" } : null));
    mockPrisma.$transaction.mockRejectedValueOnce(new Error("Unique constraint failed on the fields: (`entityId`,`slug`)"));
    expect(await update("fld-1", { name: "order_id" })).toEqual({ error: 'Field "Order ID" already exists' });
    expect(mockPrisma.field.findFirst).toHaveBeenLastCalledWith({ where: { entityId: "ent-1", slug: "order-id", id: { not: "fld-1" } }, select: { name: true } });
  });

  it("a failing holder lookup keeps the plain duplicate message: the naming is a refinement of the refusal, not a second failure", async () => {
    mockPrisma.field.findFirst.mockRejectedValueOnce(new Error("connection lost"));
    mockPrisma.$transaction.mockRejectedValueOnce(new Error("Unique constraint failed on the fields: (`entityId`,`slug`)"));
    expect(await update("fld-1", { name: "order_id" })).toEqual({ error: "A field with that name already exists" });
  });
});

/**
 * Lazy-operation fake (like Prisma's): a write only takes effect when AWAITED, and `$transaction([...])` rolls every effect
 * back when a later operation rejects. A caller that awaited the field write on its own and marked the draft separately would
 * leave the write committed after the mark failed (a changed field with `hasUnpublishedChanges` still false: publish would
 * answer NO_CHANGES).
 */
describe("entity field actions: the field write and the draft mark are one atomic batch", () => {
  let committed: string[];
  const lazy = (label: string, fail = false) =>
    ({
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve()
          .then(() => {
            if (fail) throw new Error("connection lost");
            committed.push(label);
            return { id: "fld-1", entityId: "ent-1" };
          })
          .then(resolve, reject),
    }) as unknown as Promise<unknown>;

  beforeEach(() => {
    committed = [];
    mockPrisma.$transaction.mockImplementation(async (ops: Promise<unknown>[]) => {
      const snapshot = [...committed];
      try {
        const out: unknown[] = [];
        for (const op of ops) out.push(await op);
        return out;
      } catch (e) {
        committed.length = 0;
        committed.push(...snapshot);
        throw e;
      }
    });
    mockPrisma.$executeRawUnsafe.mockImplementation(() => lazy("mark", true));
    mockPrisma.field.create.mockImplementation(() => lazy("create-field"));
    mockPrisma.field.update.mockImplementation(() => lazy("update-field"));
    mockPrisma.field.delete.mockImplementation(() => lazy("delete-field"));
  });

  it("addFieldAction: a failing mark rolls the new field back and reports an error", async () => {
    expect(await addFieldAction("ent-1", "phone", "string")).toHaveProperty("error");
    expect(committed).toEqual([]);
  });

  it("updateFieldAction: a failing mark rolls the field change back and reports an error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await update("fld-1", { description: "x" })).toHaveProperty("error");
    expect(committed).toEqual([]);
  });

  it("deleteFieldAction: a failing mark rolls the delete back and reports an error", async () => {
    expect(await deleteFieldAction("fld-1")).toHaveProperty("error");
    expect(committed).toEqual([]);
  });

  it("on success the write and the mark commit together, in ONE batch, with the mark's SQL for the field's entity", async () => {
    mockPrisma.$executeRawUnsafe.mockImplementation(() => lazy("mark"));
    expect(await update("fld-1", { description: "x" })).toEqual({ success: true });
    expect(committed).toEqual(["update-field", "mark"]);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockPrisma.$transaction.mock.calls[0][0]).toHaveLength(2);
    expect(mockPrisma.$executeRawUnsafe).toHaveBeenCalledWith(MARK_DRAFT_CHANGED_SQL, "ent-1");
  });
});

describe("updateFieldAction clears the dangling-reference marker when the field is resolved", () => {
  const DANGLING = { ...OWN_FIELD, type: "reference", decorators: { referencedEntityName: "date_time", danglingRef: { ref: "common/date_time.json" }, semantics: { description: "when" } } };
  const written = () => mockPrisma.field.update.mock.calls[0][0].data as { decorators?: Record<string, unknown> };

  it("a type change away from reference removes the marker and the reference, and keeps every other decorator", async () => {
    mockPrisma.field.findUnique.mockResolvedValue(DANGLING);
    expect(await update("fld-1", { type: "string" })).toEqual({ success: true });
    expect(written().decorators).toEqual({ semantics: { description: "when" } });
  });

  it("a changed reference target removes the marker", async () => {
    mockPrisma.field.findUnique.mockResolvedValue(DANGLING);
    await update("fld-1", { decorators: { ...DANGLING.decorators, referencedEntityName: "Customer" } });
    expect(written().decorators).not.toHaveProperty("danglingRef");
  });

  it("an edit that keeps the field the same reference (description only) writes no decorators", async () => {
    mockPrisma.field.findUnique.mockResolvedValue(DANGLING);
    await update("fld-1", { description: "new" });
    expect(written()).not.toHaveProperty("decorators");
  });
});

describe("updateFieldAction drops the reference (target, id, pin) of a field that is no longer one", () => {
  const PINNED = {
    ...OWN_FIELD,
    type: "reference",
    decorators: {
      referencedEntityId: "e-addr", referencedEntityName: "Address", referencedQualifiedName: "Billing/Core/Address",
      referencedEntityVersion: "1.2", semantics: { description: "where" },
    },
  };
  const written = () => mockPrisma.field.update.mock.calls[0][0].data as { type?: string; decorators?: Record<string, unknown> };

  it("the quick editor's save (the whole decorators object, type changed to string): no target, no id, no pin on the stored field", async () => {
    mockPrisma.field.findUnique.mockResolvedValue(PINNED);
    expect(await update("fld-1", { type: "string", decorators: { ...PINNED.decorators, typespec: {} } })).toEqual({ success: true });
    expect(written().type).toBe("string");
    expect(written().decorators).toEqual({ semantics: { description: "where" }, typespec: {} });
  });

  it("an array of references whose elements become strings loses it, while one that stays an array of references keeps it", async () => {
    const list = { ...OWN_FIELD, type: "array", decorators: { arrayElementType: "reference", referencedEntityId: "e-addr", referencedEntityVersion: "1.2" } };
    mockPrisma.field.findUnique.mockResolvedValue(list);
    await update("fld-1", { decorators: { arrayElementType: "string", referencedEntityId: "e-addr", referencedEntityVersion: "1.2" } });
    expect(written().decorators).toEqual({ arrayElementType: "string" });

    vi.clearAllMocks();
    mockPrisma.auditLog.create.mockResolvedValue({ id: "audit-1" });
    mockPrisma.field.update.mockResolvedValue({ id: "fld-1" });
    mockPrisma.$transaction.mockImplementation(async (ops: unknown[]) => Promise.all(ops));
    mockPrisma.field.findUnique.mockResolvedValue(list);
    await update("fld-1", { description: "still a list of references" });
    expect(written()).not.toHaveProperty("decorators");
  });

  // The new target must be an entity of the active tenant (store-time check, forged-reference-field-actions.test.ts): "e-money" is one.
  beforeEach(() => mockPrisma.entity.findUnique.mockResolvedValue({ tenantId: "tenant-1" }));

  it("re-pointing a pinned reference at another entity drops the old pin that the client carried along", async () => {
    mockPrisma.field.findUnique.mockResolvedValue(PINNED);
    await update("fld-1", {
      decorators: { ...PINNED.decorators, referencedEntityId: "e-money", referencedEntityName: "Money", referencedQualifiedName: "Billing/Core/Money" },
    });
    expect(written().decorators).not.toHaveProperty("referencedEntityVersion");
    expect(written().decorators).toMatchObject({ referencedEntityId: "e-money" });
  });

  it("re-pointing a pinned ARRAY of references (or a map) drops the carried pin at the action level too", async () => {
    const list = {
      ...OWN_FIELD,
      type: "array",
      decorators: { arrayElementType: "reference", referencedEntityId: "e-addr", referencedEntityName: "Address", referencedQualifiedName: "Billing/Core/Address", referencedEntityVersion: "1.2" },
    };
    mockPrisma.field.findUnique.mockResolvedValue(list);
    await update("fld-1", {
      decorators: { ...list.decorators, referencedEntityId: "e-money", referencedEntityName: "Money", referencedQualifiedName: "Billing/Core/Money" },
    });
    expect(written().decorators).not.toHaveProperty("referencedEntityVersion");
    expect(written().decorators).toMatchObject({ arrayElementType: "reference", referencedEntityId: "e-money" });
  });

  it("an edit that leaves a pinned reference alone keeps its pin", async () => {
    mockPrisma.field.findUnique.mockResolvedValue(PINNED);
    await update("fld-1", { decorators: { ...PINNED.decorators, semantics: { description: "new" } } });
    expect(written().decorators).toMatchObject({ referencedEntityVersion: "1.2", referencedEntityId: "e-addr" });
  });
});

/**
 * A key must identify a row: the rule the primary-key dialog and the generation requirements apply (`primaryKeyIneligibility`). The
 * studio's @key checkbox and the quick editor both write `isKey`, so the save refuses an edit that makes the field a key, or changes the
 * type of a key, into one that cannot be. A key already stored that way is not refused by an unrelated edit.
 */
describe("updateFieldAction: a key must be able to identify a row", () => {
  const written = () => mockPrisma.field.update.mock.calls[0][0].data as Record<string, unknown>;
  const refusal = (name: string, type: string) => ({
    error: `Field "${name}" has type ${type} and cannot be a primary key; choose a scalar field.`,
    code: "VALIDATION_ERROR",
  });
  const DANGLING_ORDER = {
    ...OWN_FIELD,
    name: "order",
    type: "reference",
    decorators: { referencedEntityName: "date_time", danglingRef: { ref: "common/date_time.json" } },
  };

  it("ticking @key on an array field is refused with the reason, and nothing is written", async () => {
    mockPrisma.field.findUnique.mockResolvedValue({ ...OWN_FIELD, name: "tags", type: "array", isKey: false, decorators: {} });
    expect(await update("fld-1", { isKey: true, nullable: false })).toEqual(refusal("tags", "array"));
    expect(mockPrisma.field.update).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("ticking @key on a map, object, json or union field is refused the same way", async () => {
    for (const type of ["map", "object", "json", "union"]) {
      mockPrisma.field.findUnique.mockResolvedValue({ ...OWN_FIELD, name: "x", type, isKey: false, decorators: {} });
      expect(await update("fld-1", { isKey: true })).toEqual(refusal("x", type));
    }
    expect(mockPrisma.field.update).not.toHaveBeenCalled();
  });

  it("ticking @key on an unresolved reference is refused: the reference has to be resolved first", async () => {
    mockPrisma.field.findUnique.mockResolvedValue({ ...DANGLING_ORDER, isKey: false });
    expect(await update("fld-1", { isKey: true })).toEqual({
      error: 'Field "order" is an unresolved reference and cannot be a primary key; resolve the reference first.',
      code: "VALIDATION_ERROR",
    });
    expect(mockPrisma.field.update).not.toHaveBeenCalled();
  });

  it("a key set in the same save that resolves its reference is allowed: the field is judged as it will be saved", async () => {
    mockPrisma.field.findUnique.mockResolvedValue({ ...DANGLING_ORDER, isKey: false });
    expect(
      await update("fld-1", { isKey: true, decorators: { referencedEntityName: "Customer", danglingRef: { ref: "common/date_time.json" } } }),
    ).toEqual({ success: true });
    expect(written()).toMatchObject({ isKey: true });
    expect(written().decorators).not.toHaveProperty("danglingRef");
  });

  it("changing the type of a key to an ineligible type is refused", async () => {
    mockPrisma.field.findUnique.mockResolvedValue({ ...OWN_FIELD, name: "email", type: "string", isKey: true, decorators: {} });
    expect(await update("fld-1", { type: "map", isKey: true })).toEqual(refusal("email", "map"));
    expect(mockPrisma.field.update).not.toHaveBeenCalled();
  });

  it("a key stored as an array before this rule is still renamed: an unrelated edit is not refused", async () => {
    mockPrisma.field.findUnique.mockResolvedValue({ ...OWN_FIELD, name: "tags", type: "array", isKey: true, decorators: {} });
    expect(await update("fld-1", { name: "labels", isKey: true, nullable: false })).toEqual({ success: true });
    expect(written()).toMatchObject({ name: "labels", isKey: true });
  });

  it("unticking @key on an array field is allowed", async () => {
    mockPrisma.field.findUnique.mockResolvedValue({ ...OWN_FIELD, name: "tags", type: "array", isKey: true, decorators: {} });
    expect(await update("fld-1", { isKey: false })).toEqual({ success: true });
    expect(written()).toMatchObject({ isKey: false });
  });

  it("a key of an ineligible type that changes to a scalar type is allowed", async () => {
    mockPrisma.field.findUnique.mockResolvedValue({ ...OWN_FIELD, name: "tags", type: "array", isKey: true, decorators: {} });
    expect(await update("fld-1", { type: "string", isKey: true })).toEqual({ success: true });
    expect(written()).toMatchObject({ type: "string", isKey: true });
  });
});
