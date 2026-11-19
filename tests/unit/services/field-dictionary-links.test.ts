import { describe, expect, it, vi } from "vitest";
import {
  dictionaryEntryIdsByName,
  dictionaryLinkedFieldCreates,
  requestedDictionaryNames,
} from "@/services/field-dictionary-links";
import type { CreateFieldInput } from "@/app/(dashboard)/schemas/[domainSlug]/actions";

// Field-to-enterprise-attribute links by name (tenant library templates): resolved inside the caller's tenant, unknown names ignored, a
// client id never read. The database is a stub that answers the tenant's entries.
const field = (overrides: Partial<CreateFieldInput> = {}): CreateFieldInput => ({
  name: "amount",
  type: "decimal",
  nullable: true,
  isKey: false,
  description: "",
  classification: null,
  precision: 10,
  scale: 2,
  ...overrides,
});

function dbWith(entries: { id: string; name: string }[]) {
  const findMany = vi.fn(async ({ where }: { where: { tenantId: string; name: { in: string[] } } }) =>
    entries.filter((e) => where.name.in.includes(e.name)),
  );
  return { db: { fieldDictionaryEntry: { findMany } } as never, findMany };
}

describe("requestedDictionaryNames", () => {
  it("returns the distinct, trimmed names and ignores blanks and non-strings", () => {
    expect(
      requestedDictionaryNames([
        { dictionaryEntryName: " Amount " },
        { dictionaryEntryName: "Amount" },
        { dictionaryEntryName: "" },
        { dictionaryEntryName: null },
        { dictionaryEntryName: 42 },
        {},
      ]),
    ).toEqual(["Amount"]);
  });
});

describe("dictionaryEntryIdsByName", () => {
  it("looks names up inside the tenant only, and answers nothing without a name", async () => {
    const { db, findMany } = dbWith([{ id: "d-1", name: "Amount" }]);
    const ids = await dictionaryEntryIdsByName(db, "tenant-1", ["Amount", "Unknown"]);
    expect(ids).toEqual(new Map([["Amount", "d-1"]]));
    expect(findMany).toHaveBeenCalledWith({ where: { tenantId: "tenant-1", name: { in: ["Amount", "Unknown"] } }, select: { id: true, name: true } });

    findMany.mockClear();
    expect(await dictionaryEntryIdsByName(db, "tenant-1", [])).toEqual(new Map());
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe("dictionaryLinkedFieldCreates", () => {
  it("links a field whose name the tenant holds through a nested connect, and creates the rest unlinked", async () => {
    const { db } = dbWith([{ id: "d-amount", name: "Amount" }]);
    const creates = await dictionaryLinkedFieldCreates(db, "tenant-1", [
      field({ dictionaryEntryName: "Amount" }),
      field({ name: "note", type: "string", precision: null, scale: null, dictionaryEntryName: "Not In Tenant" }),
    ]);
    expect(creates[0]).toMatchObject({ name: "amount", type: "decimal", precision: 10, scale: 2, dictionaryEntry: { connect: { id: "d-amount" } } });
    expect(creates[1]).not.toHaveProperty("dictionaryEntry");
    expect(creates[1]).toMatchObject({ name: "note", sortOrder: 1 });
  });

  it("never reads a client-sent dictionary id: only the name is resolved", async () => {
    const { db, findMany } = dbWith([{ id: "d-real", name: "Amount" }]);
    const creates = await dictionaryLinkedFieldCreates(db, "tenant-1", [
      field({ dictionaryEntryId: "d-other-tenant" } as Partial<CreateFieldInput>),
    ]);
    expect(findMany).not.toHaveBeenCalled();
    expect(creates[0]).not.toHaveProperty("dictionaryEntry");
    expect(JSON.stringify(creates)).not.toContain("d-other-tenant");
  });
});
