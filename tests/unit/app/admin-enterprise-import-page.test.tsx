// @vitest-environment jsdom
/**
 * The Dictionaries page (`/admin/tenant/dictionaries`) carries the enterprise model import: an Import button in its header, the tenant's
 * standard libraries listed with a delete that asks first. The Custom attributes page has neither.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { signInAs, tenantMember } from "../../helpers/access-mocks";

const h = vi.hoisted(() => ({
  activeTenant: vi.fn(),
  overview: vi.fn(),
  fieldsPage: vi.fn(),
  deleteLibrary: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/components/gitops/OpenConfigDraftNotice", () => ({ OpenConfigDraftNotice: () => null }));
vi.mock("@/lib/access/principal", async () => (await import("../../helpers/access-mocks")).principalModule);
vi.mock("next/navigation", () => ({ redirect: vi.fn(), usePathname: () => "/admin/tenant/dictionaries", useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/active-tenant", async () => {
  const { NO_ACCESS_PATH, isNoTenantAccess } = await import("@/lib/access/no-tenant-access");
  return { requireActiveTenantId: h.activeTenant, NO_ACCESS_PATH, isNoTenantAccess };
});
vi.mock("@/app/(dashboard)/admin/settings/dictionaries/actions", () => ({
  dictionariesOverviewAction: h.overview,
  fieldDictionaryPageAction: h.fieldsPage,
  installPackAction: vi.fn(),
  uninstallPackAction: vi.fn(),
  createAttributeAction: vi.fn(),
  updateAttributeAction: vi.fn(),
  deleteAttributeAction: vi.fn(),
  createFieldEntryAction: vi.fn(),
  updateFieldEntryAction: vi.fn(),
  deleteFieldEntryAction: vi.fn(),
  fieldEntryUsageAction: vi.fn(),
  deleteTenantLibraryAction: h.deleteLibrary,
}));

import DictionariesPage from "@/app/(dashboard)/admin/tenant/dictionaries/page";
import AttributesPage from "@/app/(dashboard)/admin/tenant/attributes/page";

const LIBRARY = {
  id: "lib-1", name: "Operations", slug: "operations", description: "", version: "2", sourceName: "model.xlsx",
  entityCount: 3, categories: ["Customers", "Orders"], createdAt: new Date(), updatedAt: new Date(),
};
const overview = (libraries?: unknown[]) => ({ data: { attributes: [], packs: [], ...(libraries ? { libraries } : {}) } });

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => {};
});
beforeEach(() => {
  vi.clearAllMocks();
  h.activeTenant.mockResolvedValue("tenant-1");
  h.overview.mockResolvedValue(overview([LIBRARY]));
  h.fieldsPage.mockResolvedValue({ data: { items: [], total: 0, page: 1, pageSize: 25, q: "", usage: {} } });
  h.deleteLibrary.mockResolvedValue({ data: { id: "lib-1", name: "Operations" } });
});
afterEach(cleanup);

describe("the Dictionaries page: the enterprise model import", () => {
  it("shows an Import button in its header that opens the import dialog", async () => {
    signInAs(tenantMember("ADMIN", "tenant-1"));
    render(await DictionariesPage({}));
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    expect(await screen.findByText("Import enterprise model")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Download template (.xlsx)" })).toBeInTheDocument();
  });

  it("lists the tenant's standard libraries with their entity count, subject areas and source", async () => {
    signInAs(tenantMember("ADMIN", "tenant-1"));
    render(await DictionariesPage({}));
    const libraries = screen.getByRole("region", { name: "Standard libraries" });
    expect(within(libraries).getByText("Operations")).toBeInTheDocument();
    expect(within(libraries).getByText(/3 entities · version 2/)).toBeInTheDocument();
    expect(within(libraries).getByText("Customers, Orders")).toBeInTheDocument();
    expect(within(libraries).getByText("From model.xlsx")).toBeInTheDocument();
  });

  it("says when there are no libraries yet", async () => {
    signInAs(tenantMember("ADMIN", "tenant-1"));
    h.overview.mockResolvedValue(overview([]));
    render(await DictionariesPage({}));
    expect(screen.getByText(/No libraries yet/)).toBeInTheDocument();
  });

  it("asks before deleting a library, then deletes it and reloads the list", async () => {
    signInAs(tenantMember("ADMIN", "tenant-1"));
    render(await DictionariesPage({}));
    fireEvent.click(screen.getByRole("button", { name: "Delete library Operations" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText('Delete the "Operations" library?')).toBeInTheDocument();
    expect(h.deleteLibrary).not.toHaveBeenCalled();

    h.overview.mockResolvedValue(overview([]));
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(h.deleteLibrary).toHaveBeenCalledWith("lib-1"));
    expect(await screen.findByText(/No libraries yet/)).toBeInTheDocument();
  });

  it("keeps the library when the deletion is cancelled", async () => {
    signInAs(tenantMember("ADMIN", "tenant-1"));
    render(await DictionariesPage({}));
    fireEvent.click(screen.getByRole("button", { name: "Delete library Operations" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(h.deleteLibrary).not.toHaveBeenCalled();
    expect(screen.getByText("Operations")).toBeInTheDocument();
  });
});

describe("the Custom attributes page", () => {
  it("has no import button and no libraries list", async () => {
    signInAs(tenantMember("ADMIN", "tenant-1"));
    render(await AttributesPage());
    expect(screen.getByRole("heading", { name: "Custom attributes" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Import" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Standard libraries" })).toBeNull();
  });
});
