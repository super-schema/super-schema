// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkflowSettingsSchema, type DeploymentWorkspace } from "@/lib/deployments/contracts";

const h = vi.hoisted(() => ({ packages: vi.fn(), saveOverride: vi.fn(), load: vi.fn(), preview: vi.fn(), execute: vi.fn(), eventLoad: vi.fn(), eventPreview: vi.fn(), eventExecute: vi.fn(), recordEvent: vi.fn(), removeEvent: vi.fn(), promote: vi.fn() }));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions", () => ({ promoteEventAction: h.promote }));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-deployment-actions", () => ({
  getEventDeploymentWorkspaceAction: h.eventLoad, previewEventDeploymentAction: h.eventPreview, executeEventDeploymentAction: h.eventExecute,
  refreshEventDeploymentReceiptAction: vi.fn(), recordEventDeploymentAction: h.recordEvent, removeEventDeploymentRecordAction: h.removeEvent,
  getEventCodegenPackagesAction: h.packages, saveCodegenPackageOverrideAction: h.saveOverride,
}));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/deployment-actions", () => ({
  getDeploymentWorkspaceAction: h.load, previewDeploymentAction: h.preview, executeDeploymentAction: h.execute,
  saveDeploymentConnectionAction: vi.fn(), saveDeploymentWorkflowAction: vi.fn(), verifyDeploymentConnectionAction: vi.fn(), refreshDeploymentReceiptAction: vi.fn(), importLegacyGitConnectionAction: vi.fn(),
}));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/components/EntityDeploymentsTab", () => ({ EntityDeploymentsTab: () => <p>Legacy environment records</p> }));
vi.mock("@/components/custom/SchemaWorkbench/DetailPanel", () => ({ DetailPanel: ({ value }: { value: string }) => <pre>{value}</pre> }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
import { DeploymentWorkflowsTab, EventDeploymentWorkflowsTab } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/components/DeploymentWorkflowsTab";

const workspace = () => ({
  targetMethods: { avro: ["git", "http", "registry"] }, environments: ["staging", "production", "qa"], productWorkflowsHref: "/schemas/identity/accounts?tab=workflows", recorded: [{ target: "avro", environment: "staging", version: 1, sourceVersion: 2 }],
  connections: [{ id: "connection", name: "Contracts", method: "git", config: { url: "https://github.com/acme/contracts", baseBranch: "main" }, active: true, revision: 1 }],
  workflows: [{ id: "workflow", name: "Staging PR", connectionId: "connection", format: "avro", environment: "staging", settings: WorkflowSettingsSchema.parse({}), active: true, revision: 1 }],
  runs: [], formats: [{ key: "avro", versions: [3, 1] }], canConfigure: true, canRun: true,
});
beforeEach(() => {
  vi.clearAllMocks(); h.packages.mockResolvedValue({ success: true, data: { payloadOwnerId: null, owners: [] } }); h.load.mockResolvedValue({ success: true, data: workspace() });
  h.preview.mockResolvedValue({ success: true, data: { run: { id: "run", environment: "staging", method: "git", planHash: "hash" }, plan: { bundle: { format: "avro", version: 1, contentHash: "sha256:exact" }, connectionConfig: { url: "https://github.com/acme/contracts", baseBranch: "main" }, settings: { contractVersion: "1.0.0_snapshot" }, validation: ["Pinned artifact validated"], files: [{ path: "schemas/acme/identity/accounts/account/1.0.0_snapshot/account.avsc", content: "old published bytes" }] } } });
  h.execute.mockResolvedValue({ success: true, data: { status: "QUEUED" } });
});
afterEach(cleanup);
async function selectWorkflow() {
  fireEvent.click(await screen.findByLabelText("Saved workflow"));
  fireEvent.click(await screen.findByRole("option", { name: "Staging PR" }));
}

describe("event deployment workflow", () => {
  function eventWorkspace(): DeploymentWorkspace {
    return { ...workspace(), subjectKind: "event", entitySlug: "event-event", targetMethods: {},
      recorded: [{ target: "asyncapi", environment: "staging", version: 1, sourceVersion: null }],
      formats: [{ key: "asyncapi", versions: [3, 1], versionLabels: { "3": "2.0.0", "1": "1.2.0" } }],
      connections: [{ id: "connection", name: "Contracts", method: "git", config: { url: "https://github.com/acme/contracts", baseBranch: "main", supportsIdempotency: false }, active: true, revision: 1 }],
      workflows: [{ id: "workflow", name: "Staging PR", connectionId: "connection", format: "asyncapi", supportedTargets: ["asyncapi"], environment: "staging", settings: WorkflowSettingsSchema.parse({}), active: true, revision: 1 }],
    };
  }
  beforeEach(() => {
    h.eventLoad.mockResolvedValue({ success: true, data: eventWorkspace() });
    h.eventPreview.mockImplementation(async () => ({ success: true, data: { ...((await h.preview()).data), run: { id: "event-run", method: "git", environment: "staging", planHash: "event-hash" } } }));
    h.eventExecute.mockResolvedValue({ success: true, data: { status: "QUEUED" } });
    h.recordEvent.mockResolvedValue({ success: true, data: { recorded: true } });
    h.removeEvent.mockResolvedValue({ success: true, data: { removed: true } });
  });
  it("preselects the product's default workflow and shows the repository as a link with its root folder", async () => {
    const base = eventWorkspace();
    h.eventLoad.mockResolvedValue({ success: true, data: { ...base, connections: [{ ...base.connections[0], config: { ...base.connections[0].config, gitRoot: "schemas/acme" } }], workflows: [{ ...base.workflows[0], isDefault: true }] } });
    render(<EventDeploymentWorkflowsTab eventId="event" productId="product" eventName="AccountChanged" initialVersion="1.2.0" />);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Saved workflow" })).toHaveTextContent("Staging PR (default)"));
    expect(screen.getByRole("button", { name: "Validate and preview" })).toBeEnabled();
    const repo = screen.getByTestId("inherited-git-repository");
    expect(within(repo).getByRole("link", { name: /github\.com\/acme\/contracts/ })).toHaveAttribute("href", "https://github.com/acme/contracts");
    expect(within(repo).getByRole("link", { name: /schemas\/acme\// })).toHaveAttribute("href", "https://github.com/acme/contracts/tree/HEAD/schemas/acme");
  });

  it("names the published payload format of the selected version and warns about unpublished draft changes", async () => {
    const base = eventWorkspace();
    h.eventLoad.mockResolvedValue({ success: true, data: { ...base, unpublishedChanges: true, formats: [{ ...base.formats[0], payloadLabels: { "3": "Avro", "1": "JSON Schema draft-07" }, payloadKinds: { "3": ["avro"], "1": ["json-schema-draft-07"] } }] } });
    render(<EventDeploymentWorkflowsTab eventId="event" productId="product" eventName="AccountChanged" initialVersion="1.2.0" />);
    const notice = await screen.findByTestId("event-version-notice");
    expect(notice).toHaveTextContent("v1.2.0 was published with JSON Schema draft-07 payloads. Git delivery needs Avro or JSON Schema 2020-12.");
    expect(within(notice).getByRole("status")).toHaveTextContent("This event has unpublished changes");
  });

  it("shows a preview error next to the button", async () => {
    h.eventPreview.mockResolvedValue({ error: "Base branch dev was not found in acme/contracts." });
    render(<EventDeploymentWorkflowsTab eventId="event" productId="product" eventName="AccountChanged" initialVersion="1.2.0" />);
    await selectWorkflow();
    fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Base branch dev was not found");
  });

  it("asks to release a snapshot before it is promoted to a production environment, as its own confirmed step; Preview never releases", async () => {
    h.eventLoad.mockResolvedValue({ success: true, data: { ...eventWorkspace(), environments: ["production"],
      formats: [{ key: "asyncapi", versions: [3, 1], versionLabels: { "3": "2.0.0_snapshot", "1": "1.2.0" } }],
      workflows: [{ ...eventWorkspace().workflows[0], name: "Staging PR", environment: "production" }] } });
    h.promote.mockResolvedValue({ success: true, data: { label: "2.0.0", sequence: 3 } });
    render(<EventDeploymentWorkflowsTab eventId="event" productId="product" eventName="AccountChanged" initialVersion="2.0.0_snapshot" />);
    await selectWorkflow();
    expect(screen.getByRole("button", { name: "Validate and preview" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Release v2.0.0" }));
    fireEvent.click(await screen.findByTestId("confirm-dialog-cancel"));
    await waitFor(() => expect(screen.queryByTestId("confirm-dialog")).not.toBeInTheDocument());
    expect(h.promote).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Release v2.0.0" }));
    fireEvent.click(await screen.findByTestId("confirm-dialog-confirm"));
    await waitFor(() => expect(h.promote).toHaveBeenCalledWith("event", "product"));
    expect(h.eventPreview).not.toHaveBeenCalled();
  });
  it("keeps the requested semantic version, previews via the event endpoint, and waits for execution", async () => {
    render(<EventDeploymentWorkflowsTab eventId="event" productId="product" eventName="AccountChanged" initialVersion="1.2.0" />);
    await selectWorkflow();
    expect(screen.getByRole("combobox", { name: "Event version" })).toHaveTextContent("v1.2.0");
    expect(h.eventLoad).toHaveBeenCalledWith("event", "product");
    expect(h.load).not.toHaveBeenCalled();
    expect(screen.queryByRole("tab", { name: "Schema registry" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
    await screen.findByTestId("deployment-preview");
    expect(h.eventPreview).toHaveBeenCalledWith("event", "product", expect.objectContaining({ format: "asyncapi", version: 1, variables: expect.objectContaining({ contractVersion: "1.2.0" }) }));
    expect(h.eventExecute).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("deployment-execute"));
    await waitFor(() => expect(h.eventExecute).toHaveBeenCalledWith("event", "product", { runId: "event-run", planHash: "event-hash" }));
  });
  const zenView = { id: "code", label: "Code generator", language: "Java", category: "code" as const, engine: "zenwave" as const, version: "2.8.1", available: true, enabled: true, defaults: { role: "provider", apiPackage: "" }, tenantDefaults: {}, locked: [],
    fields: [{ key: "role", label: "Role", kind: "select" as const, choices: ["provider", "client"], default: "provider" }, { key: "apiPackage", label: "API package", kind: "text" as const, default: "", format: "package" as const, package: { language: "java" as const, source: "event" as const } }] };
  const tsView = { id: "modelina-typescript", label: "TypeScript models · Modelina", language: "TypeScript", category: "models" as const, engine: "modelina" as const, version: "5.10.1", available: true, enabled: true, fields: [], defaults: {}, tenantDefaults: {}, locked: [] };
  const pkgs = (java: string) => ({ java: { value: java, overridden: false }, kotlin: { value: java, overridden: false }, csharp: { value: "A.B", overridden: false }, go: { value: "ab", overridden: false }, php: { value: "A.B", overridden: false } });
  const packageData = { payloadOwnerId: "account", owners: [
    { kind: "event", id: "event", name: "AccountChanged", location: "Identity / Accounts", canEdit: true, packages: pkgs("com.acme.identity.accounts.accountchanged") },
    { kind: "entity", id: "account", name: "Account", location: "Identity / Accounts", canEdit: true, packages: pkgs("com.acme.identity.accounts.account") },
    { kind: "entity", id: "money", name: "Money", location: "Finance / Billing", canEdit: false, packages: pkgs("com.acme.finance.billing.money") },
  ] };
  function codegenWorkspace(): DeploymentWorkspace {
    const base = eventWorkspace();
    return { ...base, codeGenerators: [zenView, tsView], workflows: [{ ...base.workflows[0], settings: WorkflowSettingsSchema.parse({ codegen: [{ generatorId: "code", options: { role: "client" } }] }) }] };
  }
  it("preselects the workflow's generators and sends the per-delivery selection", async () => {
    h.eventLoad.mockResolvedValue({ success: true, data: codegenWorkspace() });
    render(<EventDeploymentWorkflowsTab eventId="event" productId="product" eventName="AccountChanged" initialVersion="1.2.0" />);
    await selectWorkflow();
    const picker = screen.getByTestId("codegen-picker");
    expect(within(picker).getByRole("checkbox", { name: /Code generator/ })).toBeChecked();
    expect(within(picker).getByText("1 selected · goes to 1.2.0/generated/")).toBeInTheDocument();
    fireEvent.click(within(picker).getByRole("checkbox", { name: /TypeScript models · Modelina/ }));
    fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
    await screen.findByTestId("deployment-preview");
    expect(h.eventPreview).toHaveBeenCalledWith("event", "product", expect.objectContaining({ variables: expect.objectContaining({ codegen: [{ generatorId: "code", options: { role: "client" } }, { generatorId: "modelina-typescript", options: {} }] }) }));
    expect(within(picker).getByTestId("provenance-code-role")).toHaveTextContent("Custom");
  });
  it.each([["protobuf", false], ["avro", true], ["json-schema", true]] as const)("with %s payloads the Code generator starts ticked: %s (it writes Java from JSON Schema and Avro)", async (kind, ticked) => {
    const base = eventWorkspace();
    const data = { ...base, codeGenerators: [zenView, tsView], formats: [{ ...base.formats[0], payloadKinds: { "1": [kind] } }] };
    h.eventLoad.mockResolvedValue({ success: true, data });
    render(<EventDeploymentWorkflowsTab eventId="event" productId="product" eventName="AccountChanged" initialVersion="1.2.0" />);
    await selectWorkflow();
    const picker = screen.getByTestId("codegen-picker");
    const box = within(picker).getByRole("checkbox", { name: /Code generator/ });
    if (ticked) expect(box).toBeChecked(); else expect(box).not.toBeChecked();
    expect(within(picker).getByRole("checkbox", { name: /TypeScript models · Modelina/ })).toBeChecked();
  });
  it("never sends a workflow default the tenant has since disabled", async () => {
    const base = codegenWorkspace();
    h.eventLoad.mockResolvedValue({ success: true, data: { ...base, workflows: [{ ...base.workflows[0], settings: WorkflowSettingsSchema.parse({ codegen: [{ generatorId: "asyncapi-html", options: {} }, { generatorId: "modelina-typescript", options: {} }] }) }] } });
    render(<EventDeploymentWorkflowsTab eventId="event" productId="product" eventName="AccountChanged" initialVersion="1.2.0" />);
    await selectWorkflow();
    expect(screen.getByText("asyncapi-html — disabled by tenant settings")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
    await screen.findByTestId("deployment-preview");
    expect(h.eventPreview.mock.calls[0][2].variables.codegen).toEqual([{ generatorId: "modelina-typescript", options: {} }]);
  });
  it("shows each schema's package and derives package options from it", async () => {
    h.eventLoad.mockResolvedValue({ success: true, data: codegenWorkspace() });
    h.packages.mockResolvedValue({ success: true, data: packageData });
    render(<EventDeploymentWorkflowsTab eventId="event" productId="product" eventName="AccountChanged" initialVersion="1.2.0" />);
    await selectWorkflow();
    await waitFor(() => expect(h.packages).toHaveBeenCalledWith("event", "product", 1));
    const table = await screen.findByRole("table", { name: "Packages of generated code" });
    expect(within(table).getByRole("row", { name: /Money/ })).toHaveTextContent("com.acme.finance.billing.money");
    expect(screen.getByLabelText("API package")).toHaveAttribute("placeholder", "com.acme.identity.accounts.accountchanged");
  });
  it("shows each selected generator while the preview is generating", async () => {
    h.eventLoad.mockResolvedValue({ success: true, data: codegenWorkspace() });
    h.eventPreview.mockImplementation(() => new Promise(() => undefined));
    render(<EventDeploymentWorkflowsTab eventId="event" productId="product" eventName="AccountChanged" initialVersion="1.2.0" />);
    await selectWorkflow();
    fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
    expect(await screen.findByText("Generating Code generator…")).toBeInTheDocument();
  });
  it("explains when the tenant has no generators enabled", async () => {
    h.eventLoad.mockResolvedValue({ success: true, data: { ...eventWorkspace(), codeGenerators: [] } });
    render(<EventDeploymentWorkflowsTab eventId="event" productId="product" eventName="AccountChanged" initialVersion="1.2.0" />);
    await selectWorkflow();
    expect(screen.getByText(/No code generators are enabled for this tenant/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Code generation settings" })).toHaveAttribute("href", "/admin/workflows/codegen");
  });
  it("does not replace an unavailable event version", async () => {
    render(<EventDeploymentWorkflowsTab eventId="event" productId="product" eventName="AccountChanged" initialVersion="9.0.0" />);
    await selectWorkflow();
    expect(screen.getByRole("button", { name: "Validate and preview" })).toBeDisabled();
    expect(h.eventPreview).not.toHaveBeenCalled();
  });
  it("explains why a configured payload workflow is excluded from whole AsyncAPI delivery", async () => {
    const data = eventWorkspace();
    data.workflows = data.workflows.map((w) => ({ ...w, name: "publish-to-event-schema-central", format: "avro", supportedTargets: ["avro", "json-schema"], settings: WorkflowSettingsSchema.parse({ eventContract: true }) }));
    h.eventLoad.mockResolvedValue({ success: true, data });
    render(<EventDeploymentWorkflowsTab eventId="event" productId="product" eventName="AccountChanged" />);
    const picker = await screen.findByRole("combobox", { name: "Saved workflow" });
    fireEvent.click(picker);
    const explanation = within(await screen.findByRole("listbox")).getByRole("status");
    expect(explanation).toHaveTextContent("publish-to-event-schema-central");
    expect(explanation).toHaveTextContent("Avro");
    expect(explanation).toHaveTextContent("Whole AsyncAPI contracts require a generic Git or API workflow");
    expect(screen.queryByRole("option", { name: "publish-to-event-schema-central" })).not.toBeInTheDocument();
    expect(h.eventPreview).not.toHaveBeenCalled();
  });
  it.each(["Event version", "Version to record"])("explains why %s is empty and how to make a version available", async (label) => {
    const data = eventWorkspace();
    data.formats = [{ key: "asyncapi", versions: [] }]; data.recorded = [];
    h.eventLoad.mockResolvedValue({ success: true, data });
    render(<EventDeploymentWorkflowsTab eventId="event" productId="product" eventName="AccountChanged" initialVersion="1.2.0" />);
    await screen.findByTestId("target-version-matrix");
    if (label === "Version to record") fireEvent.click(screen.getByText("Record an environment deployment"));
    const picker = screen.getByRole("combobox", { name: label });
    expect(picker).toHaveTextContent("No published versions");
    expect(picker).toHaveAttribute("title", expect.stringContaining("Publish a snapshot or release from the event header"));
    expect(picker).toHaveAccessibleDescription(expect.stringContaining("Publish a snapshot or release"));
    fireEvent.click(picker);
    const popup = await screen.findByRole("listbox");
    expect(within(popup).getByRole("status")).toHaveTextContent("No event versions are available");
    expect(within(popup).queryByRole("option")).not.toBeInTheDocument();
    expect(h.eventPreview).not.toHaveBeenCalled(); expect(h.recordEvent).not.toHaveBeenCalled();
  });
  it("records a selected released version separately from delivery, and permits removing the record", async () => {
    render(<EventDeploymentWorkflowsTab eventId="event" productId="product" eventName="AccountChanged" />);
    const matrix = await screen.findByTestId("target-version-matrix");
    expect(matrix).toHaveTextContent("v1.2.0");
    expect(matrix).toHaveTextContent("Earlier version");
    fireEvent.click(screen.getByText("Record an environment deployment"));
    const form = within(screen.getByTestId("event-recorded-deployments"));
    fireEvent.click(form.getByLabelText("Version to record"));
    const released = await screen.findByRole("option", { name: "v2.0.0" });
    fireEvent.pointerDown(released, { pointerType: "mouse", button: 0 }); fireEvent.click(released);
    fireEvent.click(form.getByLabelText("Environment"));
    const production = await screen.findByRole("option", { name: "production" });
    fireEvent.pointerDown(production, { pointerType: "mouse", button: 0 }); fireEvent.click(production);
    expect(form.getByRole("button", { name: "Record deployment" })).toBeEnabled();
    fireEvent.click(form.getByRole("button", { name: "Record deployment" }));
    await waitFor(() => expect(h.recordEvent).toHaveBeenCalledWith("event", "product", { version: 3, environment: "production" }));
    await waitFor(() => expect(form.getByRole("button", { name: "Remove staging deployment record" })).toBeEnabled());
    fireEvent.click(form.getByRole("button", { name: "Remove staging deployment record" }));
    await waitFor(() => expect(h.removeEvent).toHaveBeenCalledWith("event", "product", "staging"));
    expect(h.eventExecute).not.toHaveBeenCalled();
  });
});

describe("deployment workflow review", () => {
  it("shows initialization failures without an endless spinner and can reload after setup", async () => {
    h.load.mockResolvedValueOnce({ error: "Database initialization is required" });
    render(<DeploymentWorkflowsTab entityId="account" entityName="Account" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Database initialization is required");
    expect(screen.queryByText("Loading workflows…")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByLabelText("Saved workflow")).toBeInTheDocument();
  });
  it("keeps an explicitly selected older version, validates it, and only sends after confirmation", async () => {
    render(<DeploymentWorkflowsTab entityId="account" entityName="Account" initialFormat="avro" initialVersion="1" />);
    await selectWorkflow();
    expect(screen.getByLabelText("Published artifact version")).toHaveTextContent("v1");
    fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
    await screen.findByTestId("deployment-preview");
    expect(h.preview).toHaveBeenCalledWith("account", expect.objectContaining({ workflowId: "workflow", version: 1 }));
    await waitFor(() => expect(screen.getByTestId("deployment-preview")).toHaveTextContent("old published bytes"));
    expect(h.execute).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("deployment-execute"));
    await waitFor(() => expect(h.execute).toHaveBeenCalledWith("account", { runId: "run", planHash: "hash" }));
  });
  it("clears a reviewed preview when a deployment variable changes without requiring a definition save", async () => {
    render(<DeploymentWorkflowsTab entityId="account" entityName="Account" initialVersion="1" />);
    await selectWorkflow();
    fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Validate and preview" })).toBeEnabled());
    fireEvent.click(screen.getByRole("radio", { name: "production" }));
    await waitFor(() => expect(screen.queryByTestId("deployment-preview")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Validate and preview" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Save workflow" })).not.toBeInTheDocument();
  });
  it("resets the reviewed plan when navigation selects another schema version", async () => {
    const { rerender } = render(<DeploymentWorkflowsTab entityId="account" entityName="Account" initialFormat="avro" initialVersion="1" />);
    await selectWorkflow();
    fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
    await screen.findByTestId("deployment-preview");
    rerender(<DeploymentWorkflowsTab entityId="account" entityName="Account" initialFormat="avro" initialVersion="3" />);
    await selectWorkflow();
    expect(screen.getByLabelText("Published artifact version")).toHaveTextContent("v3");
    expect(screen.queryByTestId("deployment-preview")).not.toBeInTheDocument();
    expect(h.execute).not.toHaveBeenCalled();
  });
  it("does not replace an unavailable selected version and separates the three deployment methods", async () => {
    render(<DeploymentWorkflowsTab entityId="account" entityName="Account" initialFormat="avro" initialVersion="99" />);
    await selectWorkflow();
    expect(screen.getByText(/unavailable selected version is never replaced silently/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Validate and preview" })).toBeDisabled();
    fireEvent.click(screen.getByRole("tab", { name: "API endpoint" }));
    expect(screen.getByText(/receiving API owns all subsequent processing/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Schema registry" }));
    expect(screen.getByRole("combobox", { name: "Schema registry" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Git repository")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Token")).not.toBeInTheDocument();
    expect(h.preview).not.toHaveBeenCalled(); expect(h.execute).not.toHaveBeenCalled();
  });
});


it("links new workflow to the product and keeps credentials and definition editing out of deployment", async () => {
  render(<DeploymentWorkflowsTab entityId="account" entityName="Account" />);
  await selectWorkflow();
  expect(screen.getByRole("link", { name: "New workflow" })).toHaveAttribute("href", "/schemas/identity/accounts?tab=workflows");
  expect(screen.getByRole("link", { name: "Deployment settings" })).toHaveAttribute("href", "/admin/workflows/connections");
  expect(screen.queryByRole("heading", { name: "Deployments" })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Workflow name")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Token")).not.toBeInTheDocument();
  expect(within(screen.getByRole("radiogroup", { name: "Environment" })).getByRole("radio", { name: "qa" })).toBeInTheDocument();
});
it("names an artifact's source by the entity version label and delivers to that version's directory unless overridden", async () => {
  const data = { ...workspace(), formats: [{ key: "avro", versions: [3, 1], sourceVersions: { "3": 2, "1": 1 } }], entityVersionLabels: { "1": "1.0.0", "2": "1.1.0_snapshot" } };
  h.load.mockResolvedValue({ success: true, data });
  render(<DeploymentWorkflowsTab entityId="account" entityName="Account" initialFormat="avro" initialVersion="1" />);
  const matrix = await screen.findByTestId("target-version-matrix");
  expect(matrix).toHaveTextContent("Source v1.1.0_snapshot");
  await selectWorkflow();
  // The workflow's stored contract version ("1.0.0_snapshot") is only a fallback: artifact v1 was generated from entity 1.0.0.
  expect(screen.getByLabelText("Destination contract version")).toHaveValue("1.0.0");
  fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
  await screen.findByTestId("deployment-preview");
  expect(h.preview).toHaveBeenCalledWith("account", expect.objectContaining({ version: 1, variables: expect.objectContaining({ contractVersion: "1.0.0" }) }));
});
it("shows a version matrix and scopes delivery history and workflow controls to each method", async () => {
  const data = workspace();
  data.runs = ["git", "http", "registry"].map((method) => ({ id: method, workflowId: "workflow", method, format: "avro", artifactVersion: 1, environment: "staging", status: "SUCCEEDED", receipt: null, createdAt: "2026-11-10T00:00:00Z", attemptCount: 1, planHash: "hash", error: null, expiresAt: "2026-11-10T01:00:00Z" })) as never[];
  h.load.mockResolvedValue({ success: true, data });
  render(<DeploymentWorkflowsTab entityId="account" entityName="Account" />);
  const matrix = await screen.findByTestId("target-version-matrix");
  expect(matrix).toHaveTextContent("Latest published"); expect(matrix).toHaveTextContent("Source v2");
  expect(screen.getAllByTestId("deployment-run")).toHaveLength(1);
  expect(screen.getByTestId("deployment-run")).toHaveTextContent("Git PR");
  fireEvent.click(screen.getByRole("tab", { name: "API endpoint" }));
  expect(screen.getAllByTestId("deployment-run")).toHaveLength(1);
  expect(screen.getByTestId("deployment-run")).toHaveTextContent("API endpoint");
  expect(within(screen.getByTestId("deployment-method-http")).queryByLabelText("Destination contract version")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Schema registry" }));
  expect(screen.getByTestId("deployment-run")).toHaveTextContent("Schema registry");
});

it("changes the available deployment methods when the selected target changes", async () => {
  const data = { ...workspace(), targetMethods: {}, formats: [{ key: "avro", versions: [3, 1] }, { key: "bigquery", versions: [2] }] };
  h.load.mockResolvedValue({ success: true, data });
  render(<DeploymentWorkflowsTab entityId="account" entityName="Account" />);
  await screen.findByTestId("target-version-matrix");
  expect(screen.getByRole("tab", { name: "Git PR" })).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "Schema registry" })).toBeInTheDocument();
  expect(screen.queryByRole("tab", { name: "API endpoint" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Schema registry" }));
  fireEvent.click(screen.getByRole("combobox", { name: "Target datastore or format" }));
  const item = await screen.findByRole("option", { name: "BigQuery DDL · BigQuery GoogleSQL" });
  fireEvent.pointerDown(item, { pointerType: "mouse", button: 0 }); fireEvent.click(item);
  await waitFor(() => expect(screen.queryByRole("tab", { name: "Schema registry" })).not.toBeInTheDocument());
  expect(screen.getByRole("tab", { name: "API endpoint" })).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "Git PR" })).toHaveAttribute("aria-selected", "true");
});

it("never offers code generation for entity schemas", async () => {
  render(<DeploymentWorkflowsTab entityId="root" entityName="Account" />);
  await selectWorkflow();
  expect(screen.queryByTestId("codegen-picker")).not.toBeInTheDocument();
});
it("inherits the Git repository and submits the generated title with the exact target", async () => {
  render(<DeploymentWorkflowsTab entityId="account" entityName="Account" initialFormat="avro" initialVersion="1" />);
  await selectWorkflow();
  expect(screen.queryByRole("combobox", { name: "Git repository" })).not.toBeInTheDocument();
  expect(screen.getByTestId("inherited-git-repository")).toHaveTextContent("Contracts");
  expect(screen.getByLabelText("PR title")).toHaveValue("Publish account: avro v1 → staging (1.0.0_snapshot)");
  fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
  await waitFor(() => expect(h.preview).toHaveBeenCalled());
  expect(h.preview.mock.calls[0][1]).toMatchObject({ format: "avro", variables: { title: "Publish account: avro v1 → staging (1.0.0_snapshot)" } });
  expect(h.preview.mock.calls[0][1]).not.toHaveProperty("connectionId");
});
it("preserves manual PR titles while variables change and can restore the generated title", async () => {
  render(<DeploymentWorkflowsTab entityId="account" entityName="Account" initialFormat="avro" initialVersion="1" />);
  await selectWorkflow();
  fireEvent.change(screen.getByLabelText("PR title"), { target: { value: "Review account activation" } });
  fireEvent.change(screen.getByLabelText("Destination contract version"), { target: { value: "2.0.0_snapshot" } });
  expect(screen.getByLabelText("PR title")).toHaveValue("Review account activation");
  fireEvent.click(screen.getByRole("button", { name: "Reset to generated" }));
  expect(screen.getByLabelText("PR title")).toHaveValue("Publish account: avro v1 → staging (2.0.0_snapshot)");
});
it("prefills the base branch from the environment and sends a per-PR override", async () => {
  const data = { ...workspace(), environmentDetails: { production: { branch: "main" } }, gitDestinations: { workflow: { staging: { url: "https://github.com/acme/contracts", branch: "staging", gitRoot: "event-schemas", source: "environment-name" }, production: { url: "https://github.com/acme/contracts", branch: "main", source: "environment-override" } } } };
  h.load.mockResolvedValue({ success: true, data });
  render(<DeploymentWorkflowsTab entityId="account" entityName="Account" initialFormat="avro" initialVersion="1" />);
  await selectWorkflow();
  expect(screen.getByTestId("git-base-branch")).toHaveTextContent("staging");
  expect(screen.queryByLabelText("Base branch")).not.toBeInTheDocument();
  expect(screen.getByTestId("git-branch-source")).toHaveTextContent("Named after staging");
  expect(screen.getByTestId("inherited-git-repository")).toHaveTextContent("event-schemas/");
  expect(screen.getByRole("radio", { name: "staging" })).toHaveAttribute("aria-checked", "true");
  fireEvent.click(screen.getByRole("radio", { name: "production" }));
  await waitFor(() => expect(screen.getByTestId("git-base-branch")).toHaveTextContent("main"));
  expect(screen.getByTestId("git-branch-source")).toHaveTextContent("Configured branch for production");
  fireEvent.click(screen.getByRole("button", { name: "Override base branch" }));
  expect(screen.getByLabelText("Base branch")).toHaveValue("main");
  fireEvent.change(screen.getByLabelText("Base branch"), { target: { value: "hotfix/accounts" } });
  expect(screen.getByTestId("git-branch-source")).toHaveTextContent("Overrides main for this PR only");
  fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
  await waitFor(() => expect(h.preview).toHaveBeenCalled());
  expect(h.preview.mock.calls[0][1]).toMatchObject({ environment: "production", baseBranch: "hotfix/accounts" });
});
it("resets a base branch override back to the environment's branch", async () => {
  render(<DeploymentWorkflowsTab entityId="account" entityName="Account" initialFormat="avro" initialVersion="1" />);
  await selectWorkflow();
  fireEvent.click(screen.getByRole("button", { name: "Override base branch" }));
  fireEvent.change(screen.getByLabelText("Base branch"), { target: { value: "hotfix/accounts" } });
  fireEvent.click(screen.getByRole("button", { name: "Reset" }));
  expect(screen.getByTestId("git-base-branch")).toHaveTextContent("staging");
  fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
  await waitFor(() => expect(h.preview).toHaveBeenCalled());
  expect(h.preview.mock.calls[0][1]).not.toHaveProperty("baseBranch");
});
it("does not send a base branch when the resolved environment branch is unchanged", async () => {
  render(<DeploymentWorkflowsTab entityId="account" entityName="Account" initialFormat="avro" initialVersion="1" />);
  await selectWorkflow();
  expect(screen.getByTestId("git-base-branch")).toHaveTextContent("staging");
  fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
  await waitFor(() => expect(h.preview).toHaveBeenCalled());
  expect(h.preview.mock.calls[0][1]).not.toHaveProperty("baseBranch");
});
it("reviews the validated preview in a modal dialog that can be cancelled without sending", async () => {
  render(<DeploymentWorkflowsTab entityId="account" entityName="Account" initialFormat="avro" initialVersion="1" />);
  await selectWorkflow();
  fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent("Review Git PR");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(h.execute).not.toHaveBeenCalled();
});
