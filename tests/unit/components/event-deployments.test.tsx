// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkflowSettingsSchema, type DeploymentWorkspace } from "@/lib/deployments/contracts";
import type { CodegenGeneratorView } from "@/lib/codegen/view";

const h = vi.hoisted(() => ({ load: vi.fn(), preview: vi.fn(), execute: vi.fn(), packages: vi.fn() }));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-deployment-actions", () => ({
  getEventDeploymentWorkspaceAction: h.load, previewEventDeploymentAction: h.preview, executeEventDeploymentAction: h.execute,
  refreshEventDeploymentReceiptAction: vi.fn(), getEventCodegenPackagesAction: h.packages, saveCodegenPackageOverrideAction: vi.fn(),
}));
vi.mock("@/components/custom/SchemaWorkbench/DetailPanel", () => ({ DetailPanel: ({ value }: { value: string }) => <pre>{value}</pre> }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
import { EventDeployments } from "@/features/events/event-page/EventDeployments";
import type { RunView } from "@/lib/deployments/contracts";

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

beforeEach(() => {
  vi.clearAllMocks();
  h.load.mockResolvedValue({ success: true, data: workspace() });
  h.packages.mockResolvedValue({ success: true, data: { payloadOwnerId: null, owners: [] } });
  h.preview.mockResolvedValue({ success: true, data: { run: { id: "run", environment: "development", method: "git", planHash: "hash" }, plan: { bundle: { format: "asyncapi", version: 2, contentHash: "sha256:x" }, connectionConfig: { url: URL_, baseBranch: "develop" }, settings: { contractVersion: "1.3.0", title: "t" }, validation: ["validated"], files: [{ path: "schemas/a.yaml", content: "a" }] } } });
  h.execute.mockResolvedValue({ success: true, data: { status: "QUEUED" } });
});
afterEach(cleanup);

describe("event deployments: frame", () => {
  it("titles the page with where it goes, shows the workflow and its repository on one line, and has no environment tabs", async () => {
    page();
    expect(await screen.findByRole("heading", { name: "Publish AccountChanged to development" })).toBeInTheDocument();
    expect(await screen.findByTestId("deployment-workflow")).toHaveTextContent("Event PR· Git PR · default");
    const line = screen.getByTestId("workflow-destination");
    // The connection name is the repository link; the URL shows on hover, not as separate text.
    const repo = within(line).getByRole("link", { name: "Contracts" });
    expect(repo).toHaveAttribute("href", URL_);
    expect(repo).toHaveAttribute("title", "github.com/acme/contracts");
    expect(line).not.toHaveTextContent("github.com");
    expect(within(line).getByRole("link", { name: /schemas\// })).toHaveAttribute("href", `${URL_}/tree/HEAD/schemas`);
    expect(screen.queryByTestId("environment-tabs")).not.toBeInTheDocument();
    expect(screen.queryByRole("tablist", { name: "Environments" })).not.toBeInTheDocument();
    expect(screen.queryByText(/promote one environment at a time/)).not.toBeInTheDocument();
    // Version, workflow and repository sit together, keys in one column.
    const settings = screen.getByTestId("deployment-settings");
    expect(within(settings).getAllByRole("term").map((t) => t.textContent)).toEqual(["Version", "Workflow", "Repository"]);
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
    expect(screen.getByTestId("publish-candidate")).toHaveTextContent("v1.4.0 is not published yet. Publishing creates it and delivers it to development.");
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
    expect(screen.queryByTestId("publish-prs")).not.toBeInTheDocument();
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

const run = (over: Partial<RunView> & { id: string }): RunView => ({ workflowId: "workflow", method: "git", format: "asyncapi", artifactVersion: 3, artifactVersionLabel: "2.0.0_snapshot", environment: "development", status: "SUCCEEDED", createdAt: new Date().toISOString(), attemptCount: 1, error: null, planHash: "h", expiresAt: new Date().toISOString(), ...over } as RunView);

describe("event deployments: this event's PRs on the first environment", () => {
  it("lists them open first with a status chip and a PR link, leaving out previews and other environments", async () => {
    const data = workspace();
    const day = (n: number) => new Date(Date.UTC(2026, 11, n)).toISOString();
    data.runs = [
      run({ id: "merged", artifactVersionLabel: "1.3.0", createdAt: day(3), receipt: { outcome: "pr-opened", prNumber: 41, state: "merged", url: "https://github.com/acme/contracts/pull/41" } as RunView["receipt"] }),
      run({ id: "open", artifactVersionLabel: "2.0.0_snapshot", createdAt: day(1), receipt: { outcome: "pr-opened", prNumber: 14, state: "open", url: "https://github.com/acme/contracts/pull/14" } as RunView["receipt"] }),
      run({ id: "preview", status: "PREVIEWED", artifactVersionLabel: "9.9.9" }),
      run({ id: "staging", environment: "staging", artifactVersionLabel: "7.7.7", receipt: { outcome: "pr-opened", prNumber: 77, state: "open" } as RunView["receipt"] }),
    ];
    h.load.mockResolvedValue({ success: true, data });
    page();
    const list = within(await screen.findByTestId("publish-prs"));
    const rows = list.getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual(["2.0.0_snapshotOpen#14", "1.3.0Merged#41"]);
    expect(within(rows[0]).getByTestId("status-chip")).toHaveAttribute("data-tone", "yellow");
    expect(within(rows[0]).getByRole("link", { name: "#14" })).toHaveAttribute("href", "https://github.com/acme/contracts/pull/14");
    expect(within(rows[1]).getByTestId("status-chip")).toHaveAttribute("data-tone", "green");
  });

  it("links to the Deployments tab for every environment", async () => {
    const onOpenDeployments = vi.fn();
    page({ onOpenDeployments });
    fireEvent.click(await screen.findByRole("button", { name: "See all environments on Deployments" }));
    expect(onOpenDeployments).toHaveBeenCalledOnce();
  });
});

describe("event deployments: a custom base branch is a dead end", () => {
  it("is edited in place on the form, is sent as the base branch, and says the PR cannot be promoted", async () => {
    page({ initialVersion: "1.3.0" });
    await screen.findByTestId("deployment-deliver");
    expect(screen.getByTestId("deployment-base-branch")).toHaveTextContent("develop");
    fireEvent.click(screen.getByRole("button", { name: "Change the base branch for development" }));
    const input = screen.getByLabelText("Base branch for development");
    fireEvent.change(input, { target: { value: "feature/try" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByTestId("deployment-base-branch")).toHaveTextContent("feature/trycustom");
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

  it("marks a PR into a custom branch as a dead end in the history and the PR list", async () => {
    const data = workspace();
    data.runs = [run({ id: "dead-end", artifactVersion: 1, artifactVersionLabel: "1.2.0", receipt: { outcome: "pr-opened", prNumber: 9, state: "merged", customBaseBranch: "feature/try" } as RunView["receipt"] })];
    h.load.mockResolvedValue({ success: true, data });
    page({ initialVersion: "1.2.0" });
    expect(await screen.findByTestId("deployment-run-custom-branch")).toHaveTextContent("into feature/try · dead end");
    expect(within(screen.getByTestId("publish-prs")).getByTestId("status-chip")).toHaveTextContent("Dead end");
  });
});
