// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  libFindMany: vi.fn(), libAggregate: vi.fn(), entityCount: vi.fn(), dictAggregate: vi.fn(), listFieldDictionary: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    standardLibrary: { findMany: m.libFindMany, aggregate: m.libAggregate },
    standardLibraryEntity: { count: m.entityCount },
    fieldDictionaryEntry: { aggregate: m.dictAggregate },
  },
}));
vi.mock("@/services/field-dictionary.service", () => ({ listFieldDictionary: m.listFieldDictionary }));

import { getEnterpriseIndex, loadEnterpriseTaxonomy } from "@/services/enterprise-taxonomy.service";

const field = (name: string, type: string) => ({ name, type, nullable: true, isKey: false, isForeignKey: false, description: "", dictionaryEntryName: name });
const LIBS = [
  { name: "A", entities: [{ name: "Party", fields: [field("Email Address", "string"), field("Time Created MS", "numeric")] }, { name: "Broken", fields: [{ nope: 1 }] }] },
  { name: "B", entities: [{ name: "Device", fields: [field("Device Kind Code", "string")] }] },
];
const stamp = (t: number) => ({ _count: { _all: 1 }, _max: { updatedAt: new Date(t) } });

beforeEach(() => {
  vi.clearAllMocks();
  m.libFindMany.mockResolvedValue(LIBS);
  m.listFieldDictionary.mockResolvedValue({ success: true, data: [{ name: "Email Address", type: "string", classification: "PII" }] });
  m.libAggregate.mockResolvedValue(stamp(1));
  m.entityCount.mockResolvedValue(3);
  m.dictAggregate.mockResolvedValue(stamp(1));
});

describe("loadEnterpriseTaxonomy", () => {
  it("merges every library with the dictionary and leaves out entities whose fields do not parse", async () => {
    const res = await loadEnterpriseTaxonomy("t1");
    expect(res.success).toBe(true);
    const tax = res.success ? res.data! : null;
    expect(tax!.entities.map((e) => e.name)).toEqual(["Party", "Device"]);
    expect(tax!.concepts.find((c) => c.name === "Email Address")).toMatchObject({ classification: "PII", type: "string" });
    expect(tax!.concepts.find((c) => c.name === "Time Created MS")?.type).toBe("timestamp");
  });
  it("is null for a tenant without libraries or dictionary", async () => {
    m.libFindMany.mockResolvedValue([]);
    m.listFieldDictionary.mockResolvedValue({ success: true, data: [] });
    expect(await loadEnterpriseTaxonomy("t1")).toEqual({ success: true, data: null });
  });
});

describe("getEnterpriseIndex", () => {
  it("builds once per tenant and rebuilds when a library changes", async () => {
    const first = await getEnterpriseIndex("t-cache");
    expect(first?.taxonomy.concepts.length).toBeGreaterThan(0);
    expect(await getEnterpriseIndex("t-cache")).toBe(first);
    expect(m.libFindMany).toHaveBeenCalledTimes(1);
    m.libAggregate.mockResolvedValue(stamp(2));
    const second = await getEnterpriseIndex("t-cache");
    expect(second).not.toBe(first);
    expect(m.libFindMany).toHaveBeenCalledTimes(2);
  });
  it("does not cache a read error as no model: the next call retries", async () => {
    m.listFieldDictionary.mockResolvedValueOnce({ success: false, error: { code: "DB_ERROR", message: "down" } });
    expect(await getEnterpriseIndex("t-retry")).toBeNull();
    expect((await getEnterpriseIndex("t-retry"))?.taxonomy.concepts.length).toBeGreaterThan(0);
  });

  it("is null when the tenant has no enterprise model", async () => {
    m.libFindMany.mockResolvedValue([]);
    m.listFieldDictionary.mockResolvedValue({ success: true, data: [] });
    expect(await getEnterpriseIndex("t-empty")).toBeNull();
  });
});
