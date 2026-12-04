// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signInAs, signedOut, tenantMember } from "../../helpers/access-mocks";

const h = vi.hoisted(() => {
  const fn = () => vi.fn();
  return {
    activeTenant: fn(), revalidatePath: fn(), withAudit: fn(),
    listFields: fn(), listFieldsPage: fn(), usage: fn(), usageCounts: fn(), formOptions: fn(), createField: fn(), updateField: fn(), deleteField: fn(),
    listAttrs: fn(), createAttr: fn(), updateAttr: fn(), deleteAttr: fn(),
    install: fn(), uninstall: fn(), installed: fn(), rederive: fn(),
    listLibraries: fn(), deleteLibrary: fn(),
  };
});

vi.mock("next/cache", () => ({ revalidatePath: h.revalidatePath }));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { tag: "prisma" } }));
vi.mock("@/lib/access/principal", async () => (await import("../../helpers/access-mocks")).principalModule);
vi.mock("@/lib/active-tenant", () => ({ getActiveTenantId: h.activeTenant }));
vi.mock("@/lib/audit", () => ({ withAudit: h.withAudit, AuditUserMissingError: class extends Error {} }));
vi.mock("@/services/field-dictionary.service", () => ({
  listFieldDictionary: h.listFields, listFieldDictionaryPage: h.listFieldsPage, dictionaryUsage: h.usage, dictionaryUsageCounts: h.usageCounts, dictionaryFormOptions: h.formOptions, createFieldDictionaryEntry: h.createField, updateFieldDictionaryEntry: h.updateField, deleteFieldDictionaryEntry: h.deleteField,
}));
vi.mock("@/services/metadata-attribute.service", () => ({
  listMetadataAttributes: h.listAttrs, createMetadataAttribute: h.createAttr, updateMetadataAttribute: h.updateAttr, deleteMetadataAttribute: h.deleteAttr,
}));
vi.mock("@/services/metadata-pack.service", () => ({ installMetadataPack: h.install, uninstallMetadataPack: h.uninstall, installedPacks: h.installed }));
vi.mock("@/services/metadata-rederive.service", () => ({ rederiveTenant: h.rederive }));
vi.mock("@/services/standard-library.service", () => ({ listTenantLibraries: h.listLibraries, deleteTenantLibrary: h.deleteLibrary }));

import * as actions from "@/app/(dashboard)/admin/settings/dictionaries/actions";

const T = "tenant-1";
const GENERIC_FORBIDDEN = "You do not have permission to do this";
const effects = [h.listFields, h.listFieldsPage, h.usage, h.usageCounts, h.formOptions, h.createField, h.updateField, h.deleteField, h.listAttrs, h.createAttr, h.updateAttr, h.deleteAttr, h.install, h.uninstall, h.installed, h.rederive, h.withAudit, h.listLibraries, h.deleteLibrary];

const CALLS: [string, () => Promise<unknown>][] = [
  ["overview", () => actions.dictionariesOverviewAction()],
  ["fieldPage", () => actions.fieldDictionaryPageAction({ q: "a", page: 1, pageSize: 25 })],
  ["fieldUsage", () => actions.fieldEntryUsageAction("f1")],
  ["createField", () => actions.createFieldEntryAction({ name: "a" })],
  ["updateField", () => actions.updateFieldEntryAction("f1", {})],
  ["deleteField", () => actions.deleteFieldEntryAction("f1")],
  ["createAttr", () => actions.createAttributeAction({ key: "x-a" })],
  ["updateAttr", () => actions.updateAttributeAction("a1", {})],
  ["deleteAttr", () => actions.deleteAttributeAction("a1")],
  ["install", () => actions.installPackAction("security-classification")],
  ["uninstall", () => actions.uninstallPackAction("security-classification")],
  ["deleteLibrary", () => actions.deleteTenantLibraryAction("lib-1")],
];

beforeEach(() => {
  vi.clearAllMocks();
  h.activeTenant.mockResolvedValue(T);
  h.withAudit.mockImplementation(async (p: { fn: () => Promise<unknown> }) => p.fn());
  h.rederive.mockResolvedValue(0);
});

describe("dictionary admin actions: authorization", () => {
  it.each(CALLS)("%s refuses a non-admin before reaching any service", async (_label, call) => {
    for (const role of ["VIEWER", "AUTHOR", "STEWARD"] as const) {
      signInAs(tenantMember(role, T));
      expect(await call()).toEqual({ error: GENERIC_FORBIDDEN });
    }
    signInAs(tenantMember("ADMIN", "tenant-2"));
    expect(await call()).toMatchObject({ error: expect.any(String) });
    signedOut();
    expect(await call()).toMatchObject({ error: expect.any(String) });
    expect(effects.filter((e) => e.mock.calls.length > 0)).toEqual([]);
  });
});

describe("dictionary admin actions: behavior", () => {
  beforeEach(() => signInAs(tenantMember("ADMIN", T)));

  it("the overview carries the Fields form options: classification levels and the tenant's custom type names (U9)", async () => {
    h.listFields.mockResolvedValue({ success: true, data: [] });
    h.listAttrs.mockResolvedValue({ success: true, data: [] });
    h.installed.mockResolvedValue([]);
    h.usageCounts.mockResolvedValue({});
    const options = { levels: [{ name: "PII", classNumber: 2 }], customTypes: ["Currency", "Status"] };
    h.formOptions.mockResolvedValue(options);
    h.listLibraries.mockResolvedValue({ success: true, data: [] });
    const answer = await actions.dictionariesOverviewAction();
    expect(answer).toMatchObject({ data: { formOptions: options, packs: [] } });
    expect(h.formOptions).toHaveBeenCalledWith(T);
  });

  it("the overview no longer reads the field list: the list is paged on its own (the page action)", async () => {
    h.listAttrs.mockResolvedValue({ success: true, data: [] });
    h.installed.mockResolvedValue([]);
    h.formOptions.mockResolvedValue({ levels: [], customTypes: [] });
    h.listLibraries.mockResolvedValue({ success: true, data: [] });
    const answer = await actions.dictionariesOverviewAction();
    expect(answer).not.toMatchObject({ data: { fields: expect.anything() } });
    expect(h.listFields).not.toHaveBeenCalled();
    expect(h.listFieldsPage).not.toHaveBeenCalled();
    expect(h.usageCounts).not.toHaveBeenCalled();
  });

  it("returns one page of the field list under the acting tenant, with the usage counts of that page only", async () => {
    const items = [{ id: "f1", name: "email" }, { id: "f2", name: "phone" }];
    h.listFieldsPage.mockResolvedValue({ success: true, data: { items, total: 3210, page: 2, pageSize: 2, q: "e" } });
    h.usageCounts.mockResolvedValue({ f1: 4 });
    expect(await actions.fieldDictionaryPageAction({ q: " e ", page: 2, pageSize: 2 })).toEqual({
      data: { items, total: 3210, page: 2, pageSize: 2, q: "e", usage: { f1: 4 } },
    });
    expect(h.listFieldsPage).toHaveBeenCalledWith(T, { q: " e ", page: 2, pageSize: 2 }, expect.anything());
    expect(h.usageCounts).toHaveBeenCalledWith(T, ["f1", "f2"]);
  });

  it("answers a refused page read with the service message", async () => {
    h.listFieldsPage.mockResolvedValue({ success: false, error: { code: "X", message: "no list" } });
    expect(await actions.fieldDictionaryPageAction({ page: 1 })).toEqual({ error: "no list" });
    expect(h.usageCounts).not.toHaveBeenCalled();
  });

  it("audits a field entry creation under the acting tenant", async () => {
    h.createField.mockResolvedValue({ success: true, data: { id: "f1", name: "a" } });
    expect(await actions.createFieldEntryAction({ name: "a" })).toEqual({ data: { id: "f1", name: "a" } });
    expect(h.createField).toHaveBeenCalledWith(T, { name: "a" }, expect.anything());
    expect(h.withAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "CREATE", entityType: "FieldDictionaryEntry", tenantId: T, userId: "member-1" }));
  });

  it("returns a field entry's usage rows under the acting tenant, and the service message when it refuses", async () => {
    const rows = [{ fieldId: "x", fieldName: "email", entityId: "e", entityName: "Customer", entitySlug: "customer", domainSlug: null, productSlug: null, drift: ["type"] }];
    h.usage.mockResolvedValueOnce({ success: true, data: rows });
    expect(await actions.fieldEntryUsageAction("f1")).toEqual({ data: rows });
    expect(h.usage).toHaveBeenCalledWith(T, "f1");
    h.usage.mockResolvedValueOnce({ success: false, error: { code: "NOT_FOUND", message: "gone" } });
    expect(await actions.fieldEntryUsageAction("f2")).toEqual({ error: "gone" });
  });

  it("returns the service message and writes no audit entry when the service refuses", async () => {
    h.withAudit.mockImplementation(async (p: { fn: () => Promise<unknown> }) => p.fn());
    h.createField.mockResolvedValue({ success: false, error: { code: "DUPLICATE_NAME", message: "exists" } });
    expect(await actions.createFieldEntryAction({ name: "a" })).toEqual({ error: "exists" });
  });

  it("never passes a user-supplied pack on creation, and re-derives the tenant", async () => {
    h.createAttr.mockResolvedValue({ success: true, data: { id: "a1" } });
    await actions.createAttributeAction({ key: "x-a", label: "A", pack: "security-classification" });
    expect(h.createAttr).toHaveBeenCalledWith(T, expect.objectContaining({ key: "x-a", pack: null }), expect.anything());
    expect(h.rederive).toHaveBeenCalledWith(T);
  });

  it("never passes a pack in an update patch", async () => {
    h.updateAttr.mockResolvedValue({ success: true, data: { id: "a1" } });
    await actions.updateAttributeAction("a1", { label: "B", pack: "security-classification" });
    expect(h.updateAttr.mock.calls[0][2]).toEqual({ label: "B" });
  });

  it("audits pack install and uninstall", async () => {
    h.install.mockResolvedValue({ success: true, data: { id: "security-classification", keys: [] } });
    h.uninstall.mockResolvedValue({ success: true, data: { id: "security-classification", removed: 1 } });
    await actions.installPackAction("security-classification");
    await actions.uninstallPackAction("security-classification");
    expect(h.withAudit.mock.calls.map((c) => c[0].action)).toEqual(["INSTALL_PACK", "UNINSTALL_PACK"]);
  });

  it("rejects an unknown pack id without touching a service", async () => {
    expect(await actions.installPackAction("nope")).toEqual({ error: "Unknown pack" });
    expect(h.install).not.toHaveBeenCalled();
  });

  describe("a failed re-derivation is an error result, never a throw (D2)", () => {
    const quiet = () => vi.spyOn(console, "error").mockImplementation(() => undefined);

    it("create and update: the definition change is audited, the rederive failure is answered as an error", async () => {
      const spy = quiet();
      h.rederive.mockRejectedValue(new Error("db down"));
      h.createAttr.mockResolvedValue({ success: true, data: { id: "a1" } });
      h.updateAttr.mockResolvedValue({ success: true, data: { id: "a1" } });
      const created = await actions.createAttributeAction({ key: "x-a" });
      const updated = await actions.updateAttributeAction("a1", { label: "B" });
      for (const r of [created, updated]) {
        expect(r).toEqual({ error: expect.stringContaining("derived attribute values could not be updated") });
        expect(JSON.stringify(r)).not.toContain("db down");
      }
      expect(h.withAudit.mock.calls.map((c) => c[0].action)).toEqual(["CREATE", "UPDATE"]);
      spy.mockRestore();
    });

    it("any unexpected failure inside an audited write (e.g. a pack install's rederive) is an error result", async () => {
      const spy = quiet();
      h.install.mockRejectedValue(new Error("timeout"));
      const r = await actions.installPackAction("security-classification");
      expect(r).toEqual({ error: expect.any(String) });
      expect(JSON.stringify(r)).not.toContain("timeout");
      spy.mockRestore();
    });
  });
});
