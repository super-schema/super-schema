// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkflowSettingsSchema, type DeploymentWorkspace } from "@/lib/deployments/contracts";
import type { CodegenGeneratorView } from "@/lib/codegen/view";

const h = vi.hoisted(() => ({ load: vi.fn(), preview: vi.fn(), execute: vi.fn(), packages: vi.fn(), promote: vi.fn() }));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions", () => ({ promoteEventAction: h.promote }));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-deployment-actions", () => ({
  getEventDeploymentWorkspaceAction: h.load, previewEventDeploymentAction: h.preview, executeEventDeploymentAction: h.execute,
  refreshEventDeploymentReceiptAction: vi.fn(), getEventCodegenPackagesAction: h.packages, saveCodegenPackageOverrideAction: vi.fn(),
}));
vi.mock("@/components/custom/SchemaWorkbench/DetailPanel", () => ({ DetailPanel: ({ value }: { value: string }) => <pre>{value}</pre> }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
import { EventDeployments } from "@/features/events/event-page/EventDeployments";

const URL_ = "https://github.com/acme/contracts";
const destination = (branch: string) => ({ url: URL_, branch, gitRoot: "schemas", source: "environment-override" as const });
const zen: CodegenGeneratorView = { id: "code", label: "Code generator", language: "Java", category: "code", engine: "zenwave", part: "java", version: "2.8.1", available: true, enabled: true, fields: [], defaults: {}, tenantDefaults: {}, locked: [] };
const tsModels: CodegenGeneratorView = { id: "modelina-typescript", label: "TypeScript models · Modelina", language: "TypeScript", category: "models", engine: "modelina", part: "node", version: "5.10.1", available: true, enabled: true, fields: [], defaults: {}, tenantDefaults: {}, locked: [] };

function workspace(): DeploymentWorkspace {
  return {
    subjectKind: "event", subjectName: "AccountChanged", entitySlug: "AccountChanged", targetMethods: {}, environments: ["development", "staging", "production"],
    productWorkflowsHref: "/schemas/identity/accounts?tab=workflows", canConfigure: true, canRun: true, codeGenerators: [zen, tsModels],
    connections: [{ id: "connection", name: "Contracts", method: "git", config: { url: URL_, baseBranch: "main", gitRoot: "schemas", supportsIdempotency: false }, active: true, revision: 1 }],
    workflows: [{ id: "workflow", name: "Event PR", connectionId: "connection", format: "asyncapi", supportedTargets: ["asyncapi"], environment: "development", settings: WorkflowSettingsSchema.parse({}), active: true, revision: 1, isDefault: true }],
    pipelines: { workflow: ["development", "staging", "production"] },
    gitDestinations: { workflow: { development: destination("develop"), staging: destination("staging"), production: destination("main") } },
    runs: [],
    formats: [{ key: "asyncapi", versions: [3, 2, 1], versionLabels: { "3": "2.0.0_snapshot", "2": "1.3.0", "1": "1.2.0" }, payloadLabels: { "3": "Avro", "2": "Avro", "1": "Avro" }, payloadKinds: { "3": ["avro"], "2": ["avro"], "1": ["avro"] } }],
    recorded: [
      { target: "asyncapi", environment: "development", version: 2, sourceVersion: null, label: "1.3.0", current: true, prNumber: 41 },
      { target: "asyncapi", environment: "staging", version: 1, sourceVersion: null, label: "1.2.0", current: true, prNumber: 38 },
    ],
  } as DeploymentWorkspace;
}
const page = (props: Partial<Parameters<typeof EventDeployments>[0]> = {}) => render(<EventDeployments eventId="event" productId="product" eventName="AccountChanged" {...props} />);
const tab = (env: string) => screen.findByTestId(`environment-tab-${env}`);

beforeEach(() => {
  vi.clearAllMocks();
  h.load.mockResolvedValue({ success: true, data: workspace() });
  h.packages.mockResolvedValue({ success: true, data: { payloadOwnerId: null, owners: [] } });
  h.preview.mockResolvedValue({ success: true, data: { run: { id: "run", environment: "development", method: "git", planHash: "hash" }, plan: { bundle: { format: "asyncapi", version: 2, contentHash: "sha256:x" }, connectionConfig: { url: URL_, baseBranch: "develop" }, settings: { contractVersion: "1.3.0", title: "t" }, validation: ["validated"], files: [{ path: "schemas/a.yaml", content: "a" }] } } });
  h.execute.mockResolvedValue({ success: true, data: { status: "QUEUED" } });
});
afterEach(cleanup);

describe("event deployments: frame", () => {
  it("shows the workflow and its repository on one line, and one tab per environment in promotion order with its version and branch", async () => {
    page();
    expect(await screen.findByTestId("deployment-workflow")).toHaveTextContent("Event PR· Git PR · default");
    const line = screen.getByTestId("workflow-destination");
    // The connection name is the repository link; the URL shows on hover, not as separate text.
    const repo = within(line).getByRole("link", { name: "Contracts" });
    expect(repo).toHaveAttribute("href", URL_);
    expect(repo).toHaveAttribute("title", "github.com/acme/contracts");
    expect(line).not.toHaveTextContent("github.com");
    expect(within(line).getByRole("link", { name: /schemas\// })).toHaveAttribute("href", `${URL_}/tree/HEAD/schemas`);
    const tabs = within(screen.getByRole("tablist", { name: "Environments" })).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["developmentpublish1.3.0", "stagingpromote1.2.0", "productionpromote—"]);
    // Sensitivity rises along the path: one more meter bar lit per environment.
    expect(["development", "staging", "production"].map((env) => screen.getByTestId(`environment-sensitivity-${env}`).getAttribute("title"))).toEqual(["Sensitivity 1 of 3", "Sensitivity 2 of 3", "Sensitivity 3 of 3"]);
    expect(["development", "staging", "production"].map((env) => screen.getByTestId(`environment-branch-${env}`).textContent)).toEqual(["develop", "staging", "main"]);
    // Version, workflow and repository sit together, keys in one column.
    const settings = screen.getByTestId("deployment-settings");
    expect(within(settings).getAllByRole("term").map((t) => t.textContent)).toEqual(["Version", "Workflow", "Repository"]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    // No per-target matrix, target dropdown, version notice or manual record for an event.
    expect(screen.queryByTestId("target-version-matrix")).not.toBeInTheDocument();
    expect(screen.queryByText(/Record an environment deployment/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("event-version-notice")).not.toBeInTheDocument();
  });

  it("starts on the unpublished candidate, and delivers it to the first environment by publishing", async () => {
    const onPublish = vi.fn();
    page({ candidate: "1.4.0", onPublish });
    expect(await screen.findByTestId("deployment-version")).toHaveTextContent("1.4.0unpublished");
    fireEvent.click(within(screen.getByTestId("publish-candidate")).getByRole("button", { name: "Publish 1.4.0" }));
    expect(onPublish).toHaveBeenCalledOnce();
    fireEvent.click(await tab("staging"));
    expect(screen.getByTestId("environment-panel-staging")).toHaveTextContent("v1.4.0 is not published yet. Publish it to development; it reaches staging by promotion.");
    expect(h.preview).not.toHaveBeenCalled();
  });

  it("starts on the latest published version without changes, or on the version asked for", async () => {
    page();
    expect(await screen.findByTestId("deployment-version")).toHaveTextContent("2.0.0_snapshot");
    cleanup();
    page({ initialVersion: "1.2.0", candidate: "1.4.0" });
    expect(await screen.findByTestId("deployment-version")).toHaveTextContent("1.2.0");
  });

  it("explains when no workflow delivers AsyncAPI", async () => {
    const data = workspace();
    data.workflows = data.workflows.map((w) => ({ ...w, name: "publish-to-event-schema-central", format: "avro", supportedTargets: ["avro"] }));
    h.load.mockResolvedValue({ success: true, data });
    page();
    expect(await screen.findByTestId("no-event-workflow")).toHaveTextContent("“publish-to-event-schema-central” delivers payload schemas only.");
    expect(screen.queryByRole("tablist", { name: "Environments" })).not.toBeInTheDocument();
  });
});

describe("event deployments: the first environment delivers", () => {
  it("takes the PR title and the version (read-only until edited), and previews with the default Java generators", async () => {
    page({ initialVersion: "1.3.0" });
    const form = within(await screen.findByTestId("deployment-deliver"));
    expect(form.getByLabelText("PR title")).toHaveValue("AccountChanged: 1.3.0 → development");
    expect(form.getByTestId("deployment-contract-version")).toHaveTextContent("1.3.0");
    expect(form.queryByRole("textbox", { name: "Version" })).not.toBeInTheDocument();
    expect(form.queryByTestId("git-base-branch")).not.toBeInTheDocument();
    expect(form.getByTestId("codegen-summary")).toHaveTextContent("Java");
    expect(form.getByRole("checkbox", { name: "Generate code" })).toBeChecked();
    expect(form.queryByTestId("codegen-language")).not.toBeInTheDocument();
    fireEvent.click(form.getByRole("button", { name: "Validate and preview" }));
    await screen.findByTestId("deployment-preview");
    expect(h.preview).toHaveBeenCalledWith("event", "product", expect.objectContaining({ workflowId: "workflow", format: "asyncapi", version: 2, environment: "development",
      variables: expect.objectContaining({ contractVersion: "1.3.0", codegen: [{ generatorId: "code", options: {} }] }) }));
    fireEvent.click(screen.getByTestId("deployment-execute"));
    await waitFor(() => expect(h.execute).toHaveBeenCalledWith("event", "product", { runId: "run", planHash: "hash" }));
  });

  it("links code generation settings, in Emitters, only for a platform administrator", async () => {
    h.load.mockResolvedValue({ success: true, data: { ...workspace(), codeGenerators: [], canConfigureCodegen: true } });
    page({ initialVersion: "1.3.0" });
    const form = within(await screen.findByTestId("deployment-deliver"));
    expect(form.getByRole("link", { name: "Code generation settings" })).toHaveAttribute("href", "/admin/emitters/codegen");
    cleanup();
    h.load.mockResolvedValue({ success: true, data: { ...workspace(), codeGenerators: [], canConfigure: true, canConfigureCodegen: false } });
    page({ initialVersion: "1.3.0" });
    const tenantAdmin = within(await screen.findByTestId("deployment-deliver"));
    expect(tenantAdmin.queryByRole("link", { name: "Code generation settings" })).not.toBeInTheDocument();
  });
  it("lets the deployer edit the destination version for one PR and reset it", async () => {
    page({ initialVersion: "1.3.0" });
    const form = within(await screen.findByTestId("deployment-deliver"));
    fireEvent.click(form.getByRole("button", { name: "Edit version" }));
    fireEvent.change(form.getByLabelText("Version"), { target: { value: "1.3.1" } });
    fireEvent.click(form.getByRole("button", { name: "Validate and preview" }));
    await screen.findByTestId("deployment-preview");
    expect(h.preview.mock.calls[0][2].variables.contractVersion).toBe("1.3.1");
  });

  it("never sends a workflow default the tenant has since disabled, and adds another language's generator", async () => {
    const data = workspace();
    data.workflows = [{ ...data.workflows[0], settings: WorkflowSettingsSchema.parse({ codegen: [{ generatorId: "asyncapi-html", options: {} }, { generatorId: "code", options: {} }] }) }];
    h.load.mockResolvedValue({ success: true, data });
    page({ initialVersion: "1.3.0" });
    const form = within(await screen.findByTestId("deployment-deliver"));
    expect(form.getByText("asyncapi-html — disabled in code generation settings")).toBeInTheDocument();
    fireEvent.click(form.getByRole("button", { name: "Options" }));
    fireEvent.click(form.getByTestId("codegen-language"));
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "TypeScript" }));
    expect(await form.findByRole("checkbox", { name: /TypeScript models/ })).toBeChecked();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.click(form.getByRole("button", { name: "Validate and preview" }));
    await screen.findByTestId("deployment-preview");
    expect(h.preview.mock.calls[0][2].variables.codegen).toEqual([{ generatorId: "code", options: {} }, { generatorId: "modelina-typescript", options: {} }]);
  });

  it("Validate and preview sends a generator for every language ticked, Java first", async () => {
    const models = (lang: string, label: string): CodegenGeneratorView => ({ ...tsModels, id: `modelina-${lang}`, label: `${label} models · Modelina`, language: label });
    const markdown: CodegenGeneratorView = { ...tsModels, id: "asyncapi-markdown", label: "Markdown documentation", language: "Markdown", category: "docs", engine: "asyncapi-template" };
    const others = [models("typescript", "TypeScript"), models("python", "Python"), models("go", "Go"), models("kotlin", "Kotlin"), models("rust", "Rust"), markdown];
    h.load.mockResolvedValue({ success: true, data: { ...workspace(), codeGenerators: [zen, ...others] } });
    page({ initialVersion: "1.3.0" });
    const form = within(await screen.findByTestId("deployment-deliver"));
    fireEvent.click(form.getByRole("button", { name: "Options" }));
    fireEvent.click(form.getByTestId("codegen-language"));
    for (const g of others) fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: g.language }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.click(form.getByRole("button", { name: "Validate and preview" }));
    await screen.findByTestId("deployment-preview");
    expect(h.preview.mock.calls[0][2].variables.codegen.map((c: { generatorId: string }) => c.generatorId)).toEqual(["code", ...others.map((g) => g.id)]);
  });

  it("shows a preview refusal next to the button", async () => {
    h.preview.mockResolvedValue({ error: "Base branch develop was not found in acme/contracts." });
    page({ initialVersion: "1.3.0" });
    fireEvent.click(within(await screen.findByTestId("deployment-deliver")).getByRole("button", { name: "Validate and preview" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Base branch develop was not found");
  });
});

describe("event deployments: later environments promote", () => {
  it("promotes a release that is on the environment before, carrying its generated code", async () => {
    h.preview.mockResolvedValue({ success: true, data: { ...(await h.preview()).data, run: { id: "run", environment: "production", method: "git", planHash: "hash" } } });
    page({ initialVersion: "1.2.0" });
    fireEvent.click(await tab("production"));
    expect(screen.getByTestId("promotion-summary")).toHaveTextContent("staging has 1.2.0 · production has nothing yet");
    const form = within(screen.getByTestId("deployment-promote"));
    expect(form.queryByTestId("codegen-picker")).not.toBeInTheDocument();
    expect(form.getByTestId("promotion-codegen")).toBeInTheDocument();
    expect(screen.getByTestId("environment-branch-production")).toHaveTextContent("main");
    fireEvent.click(form.getByRole("button", { name: "Preview promotion to production" }));
    await screen.findByTestId("deployment-preview");
    const input = h.preview.mock.calls.at(-1)![2];
    expect(input).toMatchObject({ version: 1, environment: "production", variables: { contractVersion: "1.2.0" } });
    expect(input.variables).not.toHaveProperty("codegen");
  });

  it("shows a PR on its way on the environment's tab, and says the next environment waits for its merge", async () => {
    const data = workspace();
    data.runs = [{ id: "pr-run", workflowId: "workflow", method: "git", format: "asyncapi", artifactVersion: 3, artifactVersionLabel: "2.0.0_snapshot", environment: "development", status: "SUCCEEDED", createdAt: new Date().toISOString(), attemptCount: 1, error: null, receipt: { outcome: "pr-opened", prNumber: 14, state: "open", url: "https://github.com/acme/contracts/pull/14" }, planHash: "h", expiresAt: new Date().toISOString() }];
    h.load.mockResolvedValue({ success: true, data });
    page();
    expect(await screen.findByTestId("environment-pending-development")).toHaveTextContent("PR #14 open · 2.0.0_snapshot");
    fireEvent.click(await tab("staging"));
    expect(screen.getByTestId("promotion-blocked")).toHaveTextContent("v2.0.0_snapshot is not on development yet. PR #14 to development is waiting for merge (development has 1.3.0).");
  });

  it("refuses to skip an environment", async () => {
    page({ initialVersion: "1.3.0" });
    fireEvent.click(await tab("production"));
    expect(screen.getByTestId("promotion-blocked")).toHaveTextContent("v1.3.0 is not on staging yet. Promote it to staging first (staging has 1.2.0).");
    expect(screen.queryByTestId("deployment-promote")).not.toBeInTheDocument();
  });

  it("releases a snapshot on its first promotion, as its own confirmed step; nothing is previewed", async () => {
    const data = workspace();
    data.recorded = [{ target: "asyncapi", environment: "development", version: 3, sourceVersion: null, label: "2.0.0_snapshot", current: true }];
    h.load.mockResolvedValue({ success: true, data });
    h.promote.mockResolvedValue({ success: true, data: { label: "2.0.0", sequence: 3 } });
    page();
    fireEvent.click(await tab("staging"));
    const step = within(screen.getByTestId("release-before-promotion"));
    expect(step.getByText(/releases it as/)).toHaveTextContent("development has 2.0.0_snapshot. Promoting it to staging releases it as 2.0.0");
    fireEvent.click(step.getByRole("button", { name: "Release v2.0.0" }));
    fireEvent.click(await screen.findByTestId("confirm-dialog-cancel"));
    await waitFor(() => expect(screen.queryByTestId("confirm-dialog")).not.toBeInTheDocument());
    expect(h.promote).not.toHaveBeenCalled();
    fireEvent.click(step.getByRole("button", { name: "Release v2.0.0" }));
    fireEvent.click(await screen.findByTestId("confirm-dialog-confirm"));
    await waitFor(() => expect(h.promote).toHaveBeenCalledWith("event", "product"));
    expect(h.preview).not.toHaveBeenCalled();
  });

  it("does not release a snapshot the first environment no longer has as it is", async () => {
    const data = workspace();
    data.recorded = [{ target: "asyncapi", environment: "development", version: 3, sourceVersion: null, label: "2.0.0_snapshot", current: false }];
    h.load.mockResolvedValue({ success: true, data });
    page();
    fireEvent.click(await tab("staging"));
    expect(screen.getByRole("button", { name: "Release v2.0.0" })).toBeDisabled();
    expect(screen.getByTestId("release-before-promotion")).toHaveTextContent("Publish again so development tests what you release.");
  });
});

describe("event deployments: a custom base branch is a dead end", () => {
  it("is edited in place on the selected environment's tab, is sent as the base branch, and says the PR cannot be promoted", async () => {
    page({ initialVersion: "1.3.0" });
    await screen.findByTestId("deployment-deliver");
    expect(screen.queryByRole("button", { name: "Change the base branch for staging" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Change the base branch for development" }));
    const input = screen.getByLabelText("Base branch for development");
    fireEvent.change(input, { target: { value: "feature/try" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByTestId("environment-branch-development")).toHaveTextContent("feature/trycustom");
    expect(screen.getByTestId("custom-branch-note")).toHaveTextContent("This PR goes into feature/try, your own branch (created from develop if the repository lacks it), not development's. It is a dead end: merging it does not put v1.3.0 on development, and it cannot be promoted to staging or production.");
    fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
    await screen.findByTestId("deployment-preview");
    expect(h.preview.mock.calls[0][2]).toMatchObject({ environment: "development", baseBranch: "feature/try" });
    // Back to the environment's branch: nothing custom is sent.
    fireEvent.click(within(screen.getByTestId("deployment-preview")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByTestId("deployment-preview")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Use develop again" }));
    expect(screen.queryByTestId("custom-branch-note")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
    await screen.findByTestId("deployment-preview");
    expect(h.preview.mock.calls[1][2]).not.toHaveProperty("baseBranch");
  });

  it("refuses to promote a version whose PR went into a custom branch", async () => {
    const data = workspace();
    data.recorded = [{ target: "asyncapi", environment: "development", version: 2, sourceVersion: null, label: "1.3.0", current: true }];
    data.runs = [{ id: "dead-end", workflowId: "workflow", method: "git", format: "asyncapi", artifactVersion: 1, artifactVersionLabel: "1.2.0", environment: "development", status: "SUCCEEDED", createdAt: new Date().toISOString(), attemptCount: 1, error: null, receipt: { outcome: "pr-opened", prNumber: 9, state: "merged", customBaseBranch: "feature/try" }, planHash: "h", expiresAt: new Date().toISOString() }];
    h.load.mockResolvedValue({ success: true, data });
    page({ initialVersion: "1.2.0" });
    fireEvent.click(await tab("staging"));
    expect(screen.getByTestId("promotion-blocked")).toHaveTextContent("v1.2.0 is not on development yet. Its PR went into feature/try, a custom branch, not development's: a dead end that cannot be promoted. Deliver it to development first (development has 1.3.0).");
    fireEvent.click(await tab("development"));
    expect(screen.getByTestId("deployment-run-custom-branch")).toHaveTextContent("into feature/try · dead end");
  });
});
