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
  confirm: vi.fn(),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => ({ confirm: mocks.confirm, confirmDialog: null }) }));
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

describe("EntityCreationWizard: a description naming no fields", () => {
  const GIVEN = {
    name: "givenName", type: "string", required: false, dictionaryEntryName: "Given Name",
    origin: { source: "enterprise", enterprise: { name: "Given Name", usageCount: 2, entities: ["Customer Profile", "Postal Location"] }, fromEntity: "Customer Profile" },
  };
  const NICK = { name: "nickname", type: "string", required: false, origin: { source: "ai" } };
  const draftOf = (field: object) => ({ name: "Customer", description: null, fields: [field] });

  function stubProposer(over: Record<string, unknown> = {}) {
    return {
      modes: { enterprise: { ok: true }, ai: { ok: true } },
      defaultMode: "enterprise",
      propose: vi.fn(async (mode: string) => draftOf(mode === "enterprise" ? GIVEN : NICK)),
      dispose: vi.fn(),
      ...over,
    };
  }

  async function generate(proposer: ReturnType<typeof stubProposer>) {
    mocks.generateEntityOnDevice.mockResolvedValue({ kind: "choose", entityName: "Customer", description: "create a customer", proposer });
    openNaturalLanguage({ aiEngine: "builtin" });
    await waitFor(() => expect((screen.getByTestId("nl-description") as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(screen.getByTestId("nl-description"), { target: { value: "create a customer" } });
    fireEvent.click(screen.getByTestId("nl-generate"));
    await screen.findByDisplayValue("Customer");
  }

  it("opens the review from the enterprise model, with the switch, field sources and usage", async () => {
    const proposer = stubProposer();
    await generate(proposer);
    expect(await screen.findByDisplayValue("givenName")).toBeDefined();
    expect(proposer.propose).toHaveBeenCalledWith("enterprise");
    expect(screen.getByTestId("wizard-mode-enterprise").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("wizard-mode-ai").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("wizard-field-source").textContent).toBe("Enterprise match");
    expect(screen.getByTestId("wizard-field-usage").textContent).toBe("Used in 2 enterprise entities: Customer Profile, Postal Location · from Customer Profile");
  });

  it("regenerates the fields when the person switches to AI suggestions", async () => {
    const proposer = stubProposer();
    await generate(proposer);
    await screen.findByDisplayValue("givenName");
    fireEvent.click(screen.getByTestId("wizard-mode-ai"));
    expect(await screen.findByDisplayValue("nickname")).toBeDefined();
    expect(proposer.propose).toHaveBeenLastCalledWith("ai");
    expect(screen.getByTestId("wizard-field-source").textContent).toBe("AI suggestion");
    expect(screen.queryByTestId("wizard-field-usage")).toBeNull();
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it("asks before replacing edited fields; cancelling keeps the edits", async () => {
    const proposer = stubProposer();
    await generate(proposer);
    fireEvent.change(await screen.findByDisplayValue("givenName"), { target: { value: "firstName" } });
    mocks.confirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByTestId("wizard-mode-ai"));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(screen.getByDisplayValue("firstName")).toBeDefined();
    expect(proposer.propose).toHaveBeenCalledTimes(1);
    mocks.confirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByTestId("wizard-mode-ai"));
    expect(await screen.findByDisplayValue("nickname")).toBeDefined();
  });

  it("shows why a mode is unavailable and does not offer it", async () => {
    const proposer = stubProposer({ modes: { enterprise: { ok: true }, ai: { ok: false, reason: "On-device model unavailable" } } });
    await generate(proposer);
    await screen.findByDisplayValue("givenName");
    expect((screen.getByTestId("wizard-mode-ai") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("wizard-mode-reason-ai").textContent).toContain("On-device model unavailable");
  });

  it("disposes the proposer on Back, and a proposal finishing later does not change the wizard", async () => {
    let finish: (d: unknown) => void = () => undefined;
    const proposer = stubProposer();
    await generate(proposer);
    await screen.findByDisplayValue("givenName");
    proposer.propose.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve as (d: unknown) => void; }));
    fireEvent.click(screen.getByTestId("wizard-mode-ai"));
    fireEvent.click(screen.getByTestId("wizard-back"));
    expect(proposer.dispose).toHaveBeenCalled();
    finish(draftOf(NICK));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByTestId("nl-description")).toBeDefined();
    expect(screen.queryByDisplayValue("nickname")).toBeNull();
  });

  it("does not send where a field came from when the entity is created", async () => {
    mocks.createEntityWithFieldsAction.mockResolvedValue({ entityId: "e1" });
    const proposer = stubProposer();
    await generate(proposer);
    await screen.findByDisplayValue("givenName");
    fireEvent.click(screen.getByTestId("wizard-create-entity"));
    await waitFor(() => expect(mocks.createEntityWithFieldsAction).toHaveBeenCalled());
    const fields = mocks.createEntityWithFieldsAction.mock.calls[0][1].fields as Record<string, unknown>[];
    expect(fields[0]).toMatchObject({ name: "givenName", dictionaryEntryName: "Given Name" });
    expect("origin" in fields[0]).toBe(false);
    expect(proposer.dispose).toHaveBeenCalled();
  });

  it("going Back while generating drops the proposal and disposes its proposer", async () => {
    let finish: (v: unknown) => void = () => undefined;
    const proposer = stubProposer();
    mocks.generateEntityOnDevice.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    openNaturalLanguage({ aiEngine: "builtin" });
    await waitFor(() => expect((screen.getByTestId("nl-description") as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(screen.getByTestId("nl-description"), { target: { value: "create a customer" } });
    fireEvent.click(screen.getByTestId("nl-generate"));
    await waitFor(() => expect(mocks.generateEntityOnDevice).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /Back/ }));
    finish({ kind: "choose", entityName: "Customer", description: "create a customer", proposer });
    await waitFor(() => expect(proposer.dispose).toHaveBeenCalled());
    expect(proposer.propose).not.toHaveBeenCalled();
    expect(screen.queryByTestId("wizard-create-entity")).toBeNull();
  });

  it("keeps edits made while a switch is proposing", async () => {
    let finish: (d: unknown) => void = () => undefined;
    const proposer = stubProposer();
    await generate(proposer);
    await screen.findByDisplayValue("givenName");
    proposer.propose.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve as (d: unknown) => void; }));
    fireEvent.click(screen.getByTestId("wizard-mode-ai"));
    fireEvent.change(screen.getByDisplayValue("givenName"), { target: { value: "firstName" } });
    finish(draftOf(NICK));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByDisplayValue("firstName")).toBeDefined();
    expect(screen.queryByDisplayValue("nickname")).toBeNull();
  });

  it("labels only generated fields with a source, not one the person adds", async () => {
    await generate(stubProposer());
    await screen.findByDisplayValue("givenName");
    fireEvent.click(screen.getByTestId("wizard-add-field"));
    fireEvent.change(screen.getByTestId("wizard-new-field-name"), { target: { value: "notes" } });
    fireEvent.keyDown(screen.getByTestId("wizard-new-field-name"), { key: "Enter" });
    expect(await screen.findByDisplayValue("notes")).toBeDefined();
    expect(screen.getAllByTestId("wizard-field-source")).toHaveLength(1);
  });
});
