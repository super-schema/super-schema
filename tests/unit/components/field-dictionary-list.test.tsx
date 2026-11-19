/**
 * The tenant field dictionary list: the editor opens from its row and saves through the update action (the Edit regression), rows expand to
 * their details, the search and the pager read one server page at a time, and a deletion from an expanded row is confirmed first.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { DictionaryEntry } from "@/types/schemas/field-dictionary";

const h = vi.hoisted(() => ({
  overview: vi.fn(),
  page: vi.fn(),
  usage: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("@/app/(dashboard)/admin/settings/dictionaries/actions", () => ({
  dictionariesOverviewAction: h.overview,
  fieldDictionaryPageAction: h.page,
  fieldEntryUsageAction: h.usage,
  createFieldEntryAction: h.create,
  updateFieldEntryAction: h.update,
  deleteFieldEntryAction: h.remove,
  createAttributeAction: vi.fn(),
  updateAttributeAction: vi.fn(),
  deleteAttributeAction: vi.fn(),
  installPackAction: vi.fn(),
  uninstallPackAction: vi.fn(),
  deleteTenantLibraryAction: vi.fn(),
}));

import { DictionariesAdmin } from "@/components/custom/admin/DictionariesAdmin";

function entry(over: Partial<DictionaryEntry> & { id: string; name: string }): DictionaryEntry {
  return {
    tenantId: "t1",
    aliases: [],
    type: "string",
    description: "",
    classification: null,
    attributes: {},
    conceptId: null,
    createdAt: new Date("2026-01-02T00:00:00Z"),
    updatedAt: new Date("2026-02-03T00:00:00Z"),
    ...over,
  };
}

const EMAIL = entry({ id: "d1", name: "email", aliases: ["mail"], description: "Contact address", type: "string", maxLength: 200 });
const AMOUNT = entry({ id: "d2", name: "amount", type: "decimal", precision: 19, scale: 4, description: "Order total", classification: "PII" });

/** A stand-in for the server page action: the same search (name, description, exact alias) and paging as the service, over `all`. */
function serverFor(all: DictionaryEntry[]) {
  return async ({ q = "", page = 1, pageSize = 25 }: { q?: string; page?: number; pageSize?: number }) => {
    const term = q.trim();
    const lower = term.toLowerCase();
    const matches = all
      .filter((e) => !term || e.name.toLowerCase().includes(lower) || e.description.toLowerCase().includes(lower) || e.aliases.includes(term))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    return { data: { items: matches.slice((page - 1) * pageSize, page * pageSize), total: matches.length, page, pageSize, q: term, usage: { d1: 2 } } };
  };
}

const OVERVIEW = {
  attributes: [],
  packs: [],
  formOptions: { levels: [{ name: "PII", classNumber: 2 }], customTypes: [] },
  libraries: [],
};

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
  h.overview.mockResolvedValue({ data: OVERVIEW });
  h.page.mockImplementation(serverFor([EMAIL, AMOUNT]));
  h.usage.mockResolvedValue({ data: [] });
  h.update.mockResolvedValue({ data: EMAIL });
  h.create.mockResolvedValue({ data: AMOUNT });
  h.remove.mockResolvedValue({ data: {} });
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("the field list: editing (regression: Edit opened nothing visible)", () => {
  it("Edit opens the editor prefilled with the row's entry, and saving sends the change and closes it", async () => {
    render(<DictionariesAdmin initial={OVERVIEW as never} section="fields" />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit email" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Edit field" })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Name")).toHaveValue("email");
    expect(within(dialog).getByLabelText("Aliases (comma separated)")).toHaveValue("mail");
    expect(within(dialog).getByLabelText("Description")).toHaveValue("Contact address");
    expect(within(dialog).getByLabelText("Max length")).toHaveValue("200");

    fireEvent.change(within(dialog).getByLabelText("Description"), { target: { value: "Primary contact address" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save field" }));

    await waitFor(() =>
      expect(h.update).toHaveBeenCalledWith(
        "d1",
        expect.objectContaining({ name: "email", aliases: ["mail"], type: "string", description: "Primary contact address", maxLength: 200, precision: null, scale: null }),
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The list re-reads its page after the change.
    await waitFor(() => expect(h.page.mock.calls.length).toBeGreaterThan(1));
  });

  it("a failed save keeps the editor open and shows the message inside it", async () => {
    h.update.mockResolvedValue({ error: 'Dictionary entry "email" already exists' });
    render(<DictionariesAdmin initial={OVERVIEW as never} section="fields" />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit email" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save field" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent('Dictionary entry "email" already exists');
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("the decimal limits are edited in the editor and sent as numbers", async () => {
    render(<DictionariesAdmin initial={OVERVIEW as never} section="fields" />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit amount" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Precision")).toHaveValue("19");
    expect(within(dialog).getByLabelText("Scale")).toHaveValue("4");
    fireEvent.change(within(dialog).getByLabelText("Scale"), { target: { value: "2" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save field" }));
    await waitFor(() => expect(h.update).toHaveBeenCalledWith("d2", expect.objectContaining({ type: "decimal", precision: 19, scale: 2, maxLength: null })));
  });

  it("New field opens an empty editor and creates the entry", async () => {
    render(<DictionariesAdmin initial={OVERVIEW as never} section="fields" />);
    fireEvent.click(await screen.findByRole("button", { name: "New field" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "New field" })).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "region" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add field" }));
    await waitFor(() => expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ name: "region", type: "", classification: null })));
  });
});

describe("the field list: rows", () => {
  it("the row shows the name, the type with its limits, the usage and the description; the details wait behind the chevron", async () => {
    render(<DictionariesAdmin initial={OVERVIEW as never} section="fields" />);
    expect(await screen.findByText("decimal(19,4)")).toBeInTheDocument();
    expect(screen.getByText("string(200)")).toBeInTheDocument();
    expect(screen.getByText("Order total")).toBeInTheDocument();
    expect(screen.getByText("0 fields")).toBeInTheDocument();

    expect(screen.queryByText("precision 19, scale 4")).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete amount" })).toBeNull();

    const toggle = screen.getByRole("button", { name: "Details for amount" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Details for amount" })).toBeInTheDocument();
    expect(screen.getByText("precision 19, scale 4")).toBeInTheDocument();
    expect(screen.getByText("Created")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete amount" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Usage of amount" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Details for amount" }));
    expect(screen.queryByText("precision 19, scale 4")).toBeNull();
  });

  it("the expanded row lists the aliases and the default attributes", async () => {
    h.page.mockImplementation(
      serverFor([entry({ id: "d1", name: "email", aliases: ["mail", "e-mail"], attributes: { "x-note": "internal" }, conceptId: "concept-7" })]),
    );
    render(<DictionariesAdmin initial={OVERVIEW as never} section="fields" />);
    fireEvent.click(await screen.findByRole("button", { name: "Details for email" }));
    expect(screen.getByText("mail, e-mail")).toBeInTheDocument();
    expect(screen.getByText("x-note")).toBeInTheDocument();
    expect(screen.getByText("concept-7")).toBeInTheDocument();
  });

  it("deleting from an expanded row asks first and runs the action on confirm", async () => {
    render(<DictionariesAdmin initial={OVERVIEW as never} section="fields" />);
    fireEvent.click(await screen.findByRole("button", { name: "Details for amount" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete amount" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toMatch(/Delete "amount"\?/);
    expect(h.remove).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(h.remove).toHaveBeenCalledWith("d2"));
  });
});

describe("the field list: search", () => {
  it("searches by name, description and alias after the typing pauses, back on page 1, and keeps the query in the URL", async () => {
    const many = Array.from({ length: 30 }, (_, i) => entry({ id: `n${i}`, name: `field${String(i).padStart(2, "0")}`, description: "plain" }));
    h.page.mockImplementation(serverFor([...many, EMAIL]));
    render(<DictionariesAdmin initial={OVERVIEW as never} section="fields" />);
    fireEvent.click(await screen.findByRole("button", { name: "Next page" }));
    await waitFor(() => expect(h.page).toHaveBeenLastCalledWith({ q: "", page: 2, pageSize: 25 }));

    fireEvent.change(screen.getByRole("searchbox", { name: "Search fields" }), { target: { value: "mail" } });
    await waitFor(() => expect(h.page).toHaveBeenLastCalledWith({ q: "mail", page: 1, pageSize: 25 }));
    expect(await screen.findByText(/1 field match "mail"/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Details for email" })).toBeInTheDocument();
    expect(window.location.search).toContain("q=mail");
  });

  it("shows an empty state that names the search when nothing matches", async () => {
    render(<DictionariesAdmin initial={OVERVIEW as never} section="fields" />);
    await screen.findByRole("button", { name: "Edit email" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search fields" }), { target: { value: "zzz-none" } });
    expect(await screen.findByText(/No fields match/)).toHaveTextContent("zzz-none");
    expect(screen.queryByRole("button", { name: "Edit email" })).toBeNull();
  });

  it("opens the URL's search and page on the server-read first page, without reading it again", async () => {
    const many = Array.from({ length: 30 }, (_, i) => entry({ id: `n${i}`, name: `field${String(i).padStart(2, "0")}` }));
    const firstPage = await serverFor(many)({ q: "", page: 2, pageSize: 10 });
    render(
      <DictionariesAdmin
        initial={OVERVIEW as never}
        section="fields"
        initialQuery={{ q: "", page: 2, pageSize: 10 }}
        initialFields={firstPage.data}
      />,
    );
    expect(screen.getByRole("button", { name: "Details for field10" })).toBeInTheDocument();
    expect(h.page).not.toHaveBeenCalled();
    expect(screen.getByText("Showing 11–20 of 30 fields")).toBeInTheDocument();
  });
});

describe("the field list: paging", () => {
  it("pages through the server's results and changing the page size goes back to page 1", async () => {
    const many = Array.from({ length: 30 }, (_, i) => entry({ id: `n${i}`, name: `field${String(i).padStart(2, "0")}` }));
    h.page.mockImplementation(serverFor(many));
    render(<DictionariesAdmin initial={OVERVIEW as never} section="fields" />);
    expect(await screen.findByText("Showing 1–25 of 30 fields")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Details for field/ })).toHaveLength(25);

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(await screen.findByText("Showing 26–30 of 30 fields")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Details for field/ })).toHaveLength(5);

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "50" } });
    await waitFor(() => expect(h.page).toHaveBeenLastCalledWith({ q: "", page: 1, pageSize: 50 }));
    expect(await screen.findByText("Showing 1–30 of 30 fields")).toBeInTheDocument();
  });

  it("when the last entry of the last page is deleted, the list goes back to the page that still has entries", async () => {
    let rows = Array.from({ length: 11 }, (_, i) => entry({ id: `n${i}`, name: `field${String(i).padStart(2, "0")}` }));
    h.page.mockImplementation((query: { q?: string; page?: number; pageSize?: number }) => serverFor(rows)(query));
    h.remove.mockImplementation(async (id: string) => {
      rows = rows.filter((e) => e.id !== id);
      return { data: { id } };
    });
    render(<DictionariesAdmin initial={OVERVIEW as never} section="fields" initialQuery={{ q: "", page: 2, pageSize: 10 }} />);
    expect(await screen.findByText("Showing 11–11 of 11 fields")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Details for field10" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete field10" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(h.page).toHaveBeenLastCalledWith({ q: "", page: 1, pageSize: 10 }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Details for field/ })).toHaveLength(10));
  });
});

describe("the standard libraries list", () => {
  it("pages the libraries ten to a page", async () => {
    const libraries = Array.from({ length: 12 }, (_, i) => ({
      id: `lib-${i}`, name: `Library ${String(i).padStart(2, "0")}`, entityCount: 1, version: 1, categories: [], sourceName: null,
    }));
    h.overview.mockResolvedValue({ data: { ...OVERVIEW, libraries } });
    render(<DictionariesAdmin initial={{ ...OVERVIEW, libraries } as never} section="fields" />);
    const section = screen.getByRole("region", { name: "Standard libraries" });
    expect(within(section).getAllByRole("button", { name: /^Delete library/ })).toHaveLength(10);
    fireEvent.click(within(section).getByRole("button", { name: "Next page" }));
    expect(within(section).getAllByRole("button", { name: /^Delete library/ })).toHaveLength(2);
  });
});

describe("the field list: failure and retry", () => {
  it("an error on the list offers a Retry that reads the page again", async () => {
    h.page.mockResolvedValueOnce({ error: "The fields could not be loaded. Try again." });
    render(<DictionariesAdmin initial={OVERVIEW as never} section="fields" />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The fields could not be loaded. Try again.");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));

    expect(await screen.findByRole("button", { name: "Edit email" })).toBeInTheDocument();
    expect(h.page.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
