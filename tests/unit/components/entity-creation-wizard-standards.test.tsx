/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EntityCreationWizard } from "@/components/custom/EntityCreationWizard/EntityCreationWizard";
import { TEMPLATE_PAGE_SIZE, TEMPLATE_PAGE_SIZE_OPTIONS } from "@/components/custom/EntityCreationWizard/StandardsBrowser";
import { createEntityWithFieldsAction } from "@/app/(dashboard)/schemas/[domainSlug]/actions";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
  invalidate: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }),
}));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/actions", () => ({
  createEntityWithFieldsAction: vi.fn(),
}));
vi.mock("@/app/(dashboard)/schemas/enterprise/actions", () => ({
  createTenantEntityAction: vi.fn(),
}));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/typespec-import-actions", () => ({
  importTypeSpecDocumentAction: vi.fn(),
}));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/openapi-import-actions", () => ({
  importOpenApiDocumentAction: vi.fn(),
}));
vi.mock("@/hooks/useDomainsTree", () => ({ useInvalidateDomainsTree: () => mocks.invalidate }));
vi.mock("@/components/custom/TypePicker", () => ({ TypePicker: () => <select /> }));
vi.mock("@/components/custom/ClassificationPicker", () => ({ ClassificationPicker: () => null }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

const PRODUCT_TARGET = {
  level: "PRODUCT" as const,
  productId: "prod-1",
  domainId: "dom-1",
  domainName: "Payments",
  domainSlug: "payments",
  productSlug: "checkout",
};

// The tenant library answers of `GET /api/standard-libraries` and `GET /api/standard-libraries/templates`. The fake templates endpoint
// filters, sorts and pages the way the service does, so the wizard's paging is tested against the same contract.
type FieldSpec = Record<string, unknown> & { name: string; type: string };
const field = (spec: FieldSpec) => ({
  nullable: true,
  isKey: false,
  isForeignKey: false,
  role: "data",
  description: "",
  ...spec,
});
const libraryTemplate = (name: string, category: string | null, fields: FieldSpec[] = [field({ name: "id", type: "integer" })]) => ({
  standardName: "Enterprise Schema",
  entityName: name,
  description: `${name} description`,
  fields,
  source: "enterprise-schema",
  version: "1",
  libraryId: "lib-1",
  libraryName: "Enterprise Schema",
  librarySlug: "enterprise-schema",
  category,
});
const LIBRARY = {
  id: "lib-1",
  name: "Enterprise Schema",
  slug: "enterprise-schema",
  description: "",
  version: "1",
  sourceName: "model.xlsx",
  entityCount: 2,
  categories: ["Finance", "Sales"],
  categoryCounts: [
    { name: "Finance", count: 1 },
    { name: "Sales", count: 1 },
  ],
  createdAt: "2026-11-18T00:00:00.000Z",
  updatedAt: "2026-11-18T00:00:00.000Z",
};
const ORDER = libraryTemplate("Order", "Sales", [
  field({ name: "order_id", type: "integer", isKey: true, nullable: false, precision: undefined }),
  field({ name: "amount", type: "decimal", precision: 10, scale: 2, dictionaryEntryName: "Amount" }),
  field({ name: "code", type: "string", maxLength: 50, dictionaryEntryName: "Code" }),
]);
const INVOICE = libraryTemplate("Invoice", "Finance");
const TWO_TEMPLATES = [ORDER, INVOICE];
const pad = (i: number) => String(i).padStart(2, "0");
const LONG = Array.from({ length: 60 }, (_, i) => libraryTemplate(`Entity ${pad(i)}`, "Sales"));

const jsonResponse = (body: unknown, status = 200) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;

type Fake = { libraries: unknown[]; templates: ReturnType<typeof libraryTemplate>[]; failLibraries: boolean; failTemplates: boolean };

/** Answers both endpoints like the server: the library list, and the templates filtered, sorted by name, then paged. */
function fakeServer(fake: Fake) {
  return async (url: string): Promise<Response> => {
    const u = new URL(url, "http://localhost");
    if (!u.pathname.endsWith("/templates")) {
      if (fake.failLibraries) return jsonResponse({ error: "Service down" }, 500);
      return jsonResponse({ libraries: fake.libraries });
    }
    if (fake.failTemplates) return jsonResponse({ error: "Templates unavailable" }, 500);
    const library = u.searchParams.get("library");
    const category = u.searchParams.get("category");
    const q = (u.searchParams.get("q") ?? "").toLowerCase();
    const pageSize = Number(u.searchParams.get("pageSize") ?? TEMPLATE_PAGE_SIZE);
    const requested = Number(u.searchParams.get("page") ?? 1);
    const matches = fake.templates
      .filter((t) => t.librarySlug === library)
      .filter((t) => !category || t.category === category)
      .filter((t) => !q || t.entityName.toLowerCase().includes(q) || t.description.toLowerCase().includes(q))
      .sort((a, b) => a.entityName.localeCompare(b.entityName));
    const page = Math.min(requested, Math.max(1, Math.ceil(matches.length / pageSize)));
    return jsonResponse({ items: matches.slice((page - 1) * pageSize, page * pageSize), total: matches.length, page, pageSize });
  };
}

function serve(templates: ReturnType<typeof libraryTemplate>[] = TWO_TEMPLATES, libraries: unknown[] = [LIBRARY]): Fake {
  return { libraries, templates, failLibraries: false, failTemplates: false };
}

/** `fetch` is answered by `handler` for every request; the spy records the URLs. */
function stubFetch(handler: (url: string) => Promise<Response>) {
  const fetchMock = vi.fn((url: string) => handler(String(url)));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const requestedUrls = (fetchMock: ReturnType<typeof stubFetch>) => fetchMock.mock.calls.map(([url]) => new URL(String(url), "http://localhost"));

beforeEach(() => {
  vi.clearAllMocks();
  stubFetch(async () => jsonResponse({ libraries: [] }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openStandards() {
  fireEvent.click(screen.getByTestId("creation-method-standards"));
  await waitFor(() => expect(screen.queryByText(/Loading enterprise libraries/)).toBeNull());
}

const names = () => screen.queryAllByTestId("standards-template").map((c) => c.getAttribute("data-name"));

async function openLibrary(name = "Enterprise Schema") {
  await openStandards();
  fireEvent.click(await screen.findByRole("tab", { name }));
}

describe("EntityCreationWizard: Standards Library", () => {
  it("Back from the review returns to the populated Standards Library step, not an empty card", () => {
    render(<EntityCreationWizard target={PRODUCT_TARGET} />);

    fireEvent.click(screen.getByTestId("creation-method-standards"));
    const template = screen.getAllByTestId("standards-template")[0];
    const entityName = template.getAttribute("data-name");
    fireEvent.click(template);

    // The review step carries the chosen template.
    expect((screen.getByTestId("wizard-entity-name") as HTMLInputElement).value).toBe(entityName);

    fireEvent.click(screen.getByTestId("wizard-back"));

    expect(screen.getByTestId("standards-search")).toBeDefined();
    expect(screen.getAllByTestId("standards-template").length).toBeGreaterThan(0);
  });

  it("can pick a second template after Back from the review", () => {
    render(<EntityCreationWizard target={PRODUCT_TARGET} />);

    fireEvent.click(screen.getByTestId("creation-method-standards"));
    fireEvent.click(screen.getAllByTestId("standards-template")[0]);
    fireEvent.click(screen.getByTestId("wizard-back"));
    fireEvent.click(screen.getAllByTestId("standards-template")[1]);

    expect(screen.getByTestId("wizard-entity-name")).toBeDefined();
    expect(screen.queryByTestId("standards-search")).toBeNull();
  });
});

describe("EntityCreationWizard: tenant standard libraries", () => {
  it("built-in templates render at once while the tenant libraries are still loading", () => {
    stubFetch(() => new Promise<Response>(() => {}));
    render(<EntityCreationWizard target={PRODUCT_TARGET} />);
    fireEvent.click(screen.getByTestId("creation-method-standards"));

    expect(screen.getAllByTestId("standards-template").length).toBeGreaterThan(0);
    expect(screen.getByRole("status").textContent).toMatch(/Loading enterprise libraries/);
    expect(screen.queryAllByTestId("standards-library-tab")).toHaveLength(0);
  });

  it("adds one tab per tenant library; the library tab shows its templates by name, with a subject-area filter that counts them", async () => {
    stubFetch(fakeServer(serve()));
    render(<EntityCreationWizard target={PRODUCT_TARGET} />);
    await openLibrary();

    await waitFor(() => expect(names()).toEqual(["Invoice", "Order"]));
    expect(screen.getAllByTestId("standards-template").every((c) => c.getAttribute("data-library") === "enterprise-schema")).toBe(true);

    const chips = screen.getAllByTestId("standards-category").map((c) => c.getAttribute("data-category"));
    expect(chips).toEqual(["__all__", "Finance", "Sales"]);

    fireEvent.click(screen.getAllByTestId("standards-category").find((c) => c.getAttribute("data-category") === "Sales")!);
    await waitFor(() => expect(names()).toEqual(["Order"]));
  });

  it("All lists the built-in libraries only; a tenant library is searched on its own tab", async () => {
    stubFetch(fakeServer(serve()));
    render(<EntityCreationWizard target={PRODUCT_TARGET} />);
    await openStandards();
    await screen.findByRole("tab", { name: "Enterprise Schema" });

    // "Invoice" is also a built-in (Financial) template: the built-ins match, and no tenant template does.
    fireEvent.change(screen.getByTestId("standards-search"), { target: { value: "Invoice" } });
    await waitFor(() => expect(screen.getAllByTestId("standards-template").some((c) => c.getAttribute("data-source") === "financial")).toBe(true));
    expect(screen.getAllByTestId("standards-template").some((c) => c.getAttribute("data-library"))).toBe(false);

    fireEvent.click(screen.getByRole("tab", { name: "Enterprise Schema" }));
    await waitFor(() => expect(names()).toEqual(["Invoice"]));
    expect(screen.getAllByTestId("standards-template").every((c) => c.getAttribute("data-library") === "enterprise-schema")).toBe(true);
  });

  it("shows a failed library load with a retry that recovers the library tab", async () => {
    const fake = { ...serve(), failLibraries: true };
    stubFetch(fakeServer(fake));
    render(<EntityCreationWizard target={PRODUCT_TARGET} />);
    await openStandards();

    expect((await screen.findByRole("alert")).textContent).toMatch(/Service down/);
    expect(screen.getAllByTestId("standards-template").length).toBeGreaterThan(0);

    fake.failLibraries = false;
    fireEvent.click(screen.getByTestId("standards-library-retry"));
    expect(await screen.findByRole("tab", { name: "Enterprise Schema" })).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows a failed template page with a retry that loads it", async () => {
    const fake = { ...serve(), failTemplates: true };
    stubFetch(fakeServer(fake));
    render(<EntityCreationWizard target={PRODUCT_TARGET} />);
    await openLibrary();

    expect((await screen.findByRole("alert")).textContent).toMatch(/Templates could not be loaded/);
    fake.failTemplates = false;
    fireEvent.click(screen.getByTestId("standards-templates-retry"));
    await waitFor(() => expect(names()).toEqual(["Invoice", "Order"]));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("pages a long library with the standard pager: 24 per page from the server, next page, and a selectable page size", async () => {
    const fake = fakeServer(serve(LONG));
    const fetchMock = stubFetch(fake);
    render(<EntityCreationWizard target={PRODUCT_TARGET} />);
    await openLibrary();

    await waitFor(() => expect(screen.getAllByTestId("standards-template")).toHaveLength(TEMPLATE_PAGE_SIZE));
    expect(names()[0]).toBe("Entity 00");
    expect(TEMPLATE_PAGE_SIZE_OPTIONS).toEqual([12, 24, 48, 96]);
    expect(screen.queryByTestId("standards-show-more")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /next page/i }));
    await waitFor(() => expect(names()[0]).toBe("Entity 24"));
    expect(names()).toHaveLength(TEMPLATE_PAGE_SIZE);
    expect(requestedUrls(fetchMock).at(-1)!.searchParams.get("page")).toBe("2");

    fireEvent.change(screen.getByLabelText("Per page"), { target: { value: "48" } });
    await waitFor(() => expect(names()).toHaveLength(48));
    const last = requestedUrls(fetchMock).at(-1)!;
    expect(last.searchParams.get("pageSize")).toBe("48");
    expect(last.searchParams.get("page")).toBe("1");
    expect(names()[0]).toBe("Entity 00");
  });

  it("keeps the pager mounted while the next page loads, so the focused Next control is the same element afterwards", async () => {
    stubFetch(fakeServer(serve(LONG)));
    render(<EntityCreationWizard target={PRODUCT_TARGET} />);
    await openLibrary();
    await waitFor(() => expect(names()).toHaveLength(TEMPLATE_PAGE_SIZE));

    const next = screen.getByRole("button", { name: /next page/i });
    next.focus();
    fireEvent.click(next);
    await waitFor(() => expect(names()[0]).toBe("Entity 24"));
    expect(screen.getByRole("button", { name: /next page/i })).toBe(next);
  });

  it("sends the search after it settles, and a new search returns to page 1", async () => {
    const fetchMock = stubFetch(fakeServer(serve(LONG)));
    render(<EntityCreationWizard target={PRODUCT_TARGET} />);
    await openLibrary();
    await waitFor(() => expect(names()).toHaveLength(TEMPLATE_PAGE_SIZE));
    fireEvent.click(screen.getByRole("button", { name: /next page/i }));
    await waitFor(() => expect(names()[0]).toBe("Entity 24"));

    // Each keystroke in turn, then the settled text.
    const input = screen.getByTestId("standards-search");
    for (const value of ["E", "En", "Ent", "Enti", "Entit", "Entity", "Entity ", "Entity 5"]) fireEvent.change(input, { target: { value } });

    await waitFor(() => expect(names()).toEqual(Array.from({ length: 10 }, (_, i) => `Entity ${50 + i}`)));
    const queries = requestedUrls(fetchMock).map((u) => u.searchParams.get("q"));
    expect(queries.filter((q) => q && q.length < "Entity 5".length)).toEqual([]);
    expect(requestedUrls(fetchMock).at(-1)!.searchParams.get("page")).toBe("1");
  });

  it("an answer to an older search never replaces the answer to the current one", async () => {
    const handler = fakeServer(serve(LONG));
    // Searches are held until the test releases them, so the test chooses the order the answers arrive in.
    const releases = new Map<string, () => void>();
    stubFetch((url) => {
      if (!new URL(url, "http://localhost").searchParams.has("q")) return handler(url);
      return new Promise<Response>((resolve) => releases.set(url, () => resolve(handler(url))));
    });
    render(<EntityCreationWizard target={PRODUCT_TARGET} />);
    await openLibrary();
    await waitFor(() => expect(names()).toHaveLength(TEMPLATE_PAGE_SIZE));

    const input = screen.getByTestId("standards-search");
    fireEvent.change(input, { target: { value: "Entity 1" } });
    await waitFor(() => expect(releases.size).toBe(1));
    fireEvent.change(input, { target: { value: "Entity 2" } });
    await waitFor(() => expect(releases.size).toBe(2));

    const [older, newer] = [...releases.keys()];
    releases.get(newer)!();
    await waitFor(() => expect(names()).toEqual(Array.from({ length: 10 }, (_, i) => `Entity ${20 + i}`)));

    releases.get(older)!();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(names()).toEqual(Array.from({ length: 10 }, (_, i) => `Entity ${20 + i}`));
  });

  it("creating from a tenant template links each field to its enterprise attribute and carries its limits", async () => {
    stubFetch(fakeServer(serve()));
    render(<EntityCreationWizard target={PRODUCT_TARGET} />);
    await openLibrary();
    await waitFor(() => expect(names()).toEqual(["Invoice", "Order"]));
    fireEvent.click(screen.getAllByTestId("standards-template").find((c) => c.getAttribute("data-name") === "Order")!);

    expect(screen.getAllByTestId("wizard-field-facts").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId("wizard-create-entity"));

    await waitFor(() => expect(createEntityWithFieldsAction).toHaveBeenCalled());
    const [domainId, input, productId] = vi.mocked(createEntityWithFieldsAction).mock.calls[0];
    expect(domainId).toBe("dom-1");
    expect(productId).toBe("prod-1");
    const fields = (input as unknown as { fields: Record<string, unknown>[] }).fields;
    expect(fields[0]).toMatchObject({ name: "order_id", type: "integer", nullable: false, isKey: true });
    expect(fields[0]).not.toHaveProperty("dictionaryEntryName");
    expect(fields[1]).toMatchObject({ name: "amount", type: "decimal", precision: 10, scale: 2, dictionaryEntryName: "Amount" });
    expect(fields[2]).toMatchObject({
      name: "code",
      type: "string",
      dictionaryEntryName: "Code",
      decorators: { typespec: { validation: { maxLength: 50 } } },
    });
  });
});
