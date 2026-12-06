/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EntityCreationWizard } from "@/components/custom/EntityCreationWizard/EntityCreationWizard";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
  invalidate: vi.fn(),
  createEntityWithFieldsAction: vi.fn(),
  createTenantEntityAction: vi.fn(),
  probeNano: vi.fn(),
  generateEntityOnDevice: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }),
}));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/actions", () => ({
  createEntityWithFieldsAction: mocks.createEntityWithFieldsAction,
}));
vi.mock("@/app/(dashboard)/schemas/enterprise/actions", () => ({
  createTenantEntityAction: mocks.createTenantEntityAction,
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
vi.mock("@/lib/ai/engine/nano", () => ({ probeNano: mocks.probeNano, startNanoDownload: vi.fn() }));
vi.mock("@/components/custom/EntityCreationWizard/on-device-generate", () => ({ generateEntityOnDevice: mocks.generateEntityOnDevice }));

const PRODUCT_TARGET = {
  level: "PRODUCT" as const,
  productId: "prod-1",
  domainId: "dom-1",
  domainName: "Payments",
  domainSlug: "payments",
  productSlug: "checkout",
};

const DESCRIPTION = "A customer with an email and a loyalty tier";

function openNaturalLanguage(props: Partial<React.ComponentProps<typeof EntityCreationWizard>> = {}) {
  render(<EntityCreationWizard target={PRODUCT_TARGET} {...props} />);
  fireEvent.click(screen.getByRole("button", { name: /AI and Natural Language/ }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.probeNano.mockResolvedValue({ state: "available" });
});

afterEach(cleanup);

describe("EntityCreationWizard: AI and Natural Language on the on-device engine", () => {
  it("is ready when this browser can run the on-device model: no notice, the description can be sent", async () => {
    openNaturalLanguage({ aiEngine: "builtin" });
    await waitFor(() => expect((screen.getByTestId("nl-description") as HTMLTextAreaElement).disabled).toBe(false));
    expect(screen.queryByTestId("nl-ai-not-configured")).toBeNull();
  });

  it("says on-device AI is not available, and why, when the browser cannot run it; nothing can be sent", async () => {
    mocks.probeNano.mockResolvedValue({ state: "unavailable", reason: "unsupported-browser" });
    openNaturalLanguage({ aiEngine: "builtin", canManageAi: true });
    const notice = await screen.findByTestId("nl-ai-not-configured");
    expect(notice.textContent).toContain("On-device AI not available");
    expect(notice.textContent).toContain("Chrome");
    expect(screen.getByTestId("nl-ai-settings-link").getAttribute("href")).toBe("/admin/ai");
    expect((screen.getByTestId("nl-description") as HTMLTextAreaElement).disabled).toBe(true);
  });

  it("offers the one-time model download when the model is downloadable", async () => {
    mocks.probeNano.mockResolvedValue({ state: "downloadable" });
    openNaturalLanguage({ aiEngine: "builtin" });
    expect(await screen.findByTestId("nl-ai-download-button")).toBeDefined();
    expect(screen.queryByTestId("nl-ai-not-configured")).toBeNull();
    expect((screen.getByTestId("nl-description") as HTMLTextAreaElement).disabled).toBe(true);
  });

  it("generates in the browser and opens the review with the draft's name and fields", async () => {
    mocks.generateEntityOnDevice.mockResolvedValue({
      kind: "draft",
      draft: { name: "Customer", description: null, fields: [{ name: "email", type: "string", required: false, classification: "PII" }, { name: "loyaltyTier", type: "enum", required: false }] },
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    openNaturalLanguage({ aiEngine: "builtin" });
    await waitFor(() => expect((screen.getByTestId("nl-description") as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(screen.getByTestId("nl-description"), { target: { value: DESCRIPTION } });
    fireEvent.click(screen.getByTestId("nl-generate"));

    await waitFor(() => expect(mocks.generateEntityOnDevice).toHaveBeenCalledWith(DESCRIPTION, "dom-1"));
    expect(await screen.findByDisplayValue("Customer")).toBeDefined();
    expect(screen.getByDisplayValue("email")).toBeDefined();
    expect(screen.getByDisplayValue("loyaltyTier")).toBeDefined();
    // Nothing went to the server's generate route.
    expect(fetchSpy.mock.calls.some(([url]) => String(url).includes("/api/ai/generate-entity"))).toBe(false);
    fetchSpy.mockRestore();
  });

  it("shows why when the on-device model produced no fields, and stays on the step", async () => {
    mocks.generateEntityOnDevice.mockResolvedValue({ kind: "error", message: "The on-device model did not produce any fields." });
    openNaturalLanguage({ aiEngine: "builtin" });
    await waitFor(() => expect((screen.getByTestId("nl-description") as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(screen.getByTestId("nl-description"), { target: { value: DESCRIPTION } });
    fireEvent.click(screen.getByTestId("nl-generate"));
    expect(await screen.findByText("The on-device model did not produce any fields.")).toBeDefined();
    expect(screen.getByTestId("nl-description")).toBeDefined();
  });
});

describe("EntityCreationWizard: AI and Natural Language on a server engine", () => {
  it("is ready without the on-device model and generates through the server route", async () => {
    mocks.probeNano.mockResolvedValue({ state: "unavailable", reason: "unsupported-browser" });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ suggestion: { entityName: "Customer", description: "d", fields: [{ name: "email", type: "string" }] } }), { status: 200 })
    );
    openNaturalLanguage({ aiEngine: "server" });
    expect(screen.queryByTestId("nl-ai-not-configured")).toBeNull();
    fireEvent.change(screen.getByTestId("nl-description"), { target: { value: DESCRIPTION } });
    fireEvent.click(screen.getByTestId("nl-generate"));
    expect(await screen.findByDisplayValue("Customer")).toBeDefined();
    expect(fetchSpy).toHaveBeenCalledWith("/api/ai/generate-entity", expect.anything());
    expect(mocks.generateEntityOnDevice).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
