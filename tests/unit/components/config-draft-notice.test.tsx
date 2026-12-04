// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ product: vi.fn(), tenant: vi.fn(), saveWorkflow: vi.fn() }));
vi.mock("@/app/(dashboard)/deployments/settings-actions", () => ({
  getProductDeploymentConfigurationAction: h.product,
  getTenantWorkflowConfigurationAction: h.tenant,
  saveProductDeploymentWorkflowAction: h.saveWorkflow,
  saveTenantDeploymentWorkflowAction: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
import { ConfigDraftNotice } from "@/components/gitops/ConfigDraftNotice";
import { ProductDeploymentWorkflows } from "@/components/custom/deployments/ProductDeploymentWorkflows";
import { targetLabelWithSpec } from "@/components/custom/deployments/DeploymentFields";

const COPY = "Saved as a draft. Changes take effect after the pull request merges.";
const draft = { state: "DRAFT", prUrl: null, prNumber: null };
afterEach(cleanup);

it("renders nothing without a draft", () => {
  const { container } = render(<ConfigDraftNotice draft={null} />);
  expect(container).toBeEmptyDOMElement();
});

it("states that the change is a draft and not yet submitted", () => {
  render(<ConfigDraftNotice draft={draft} />);
  expect(screen.getByRole("status")).toHaveTextContent(COPY);
  expect(screen.getByText("Not submitted")).toBeInTheDocument();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
});

it("links the pull request and shows its state", () => {
  render(<ConfigDraftNotice draft={{ state: "IN_REVIEW", prUrl: "https://github.com/o/r/pull/7", prNumber: 7 }} />);
  expect(screen.getByRole("link", { name: "Pull request #7" })).toHaveAttribute("href", "https://github.com/o/r/pull/7");
  expect(screen.getByText("IN_REVIEW")).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent(COPY);
});

const config = {
  targetMethods: {}, environments: ["staging"], workflows: [], canManage: true,
  connections: [{ id: "registry", method: "registry", name: "Shared registry", active: true, revision: 1, config: { url: "https://registry.example", baseBranch: "main", supportsIdempotency: true }, hasCredentials: true, authType: "bearer" }],
};
beforeEach(() => {
  vi.clearAllMocks();
  h.product.mockResolvedValue({ success: true, data: config });
});

async function choose(label: string, option: string) {
  fireEvent.click(screen.getByRole("combobox", { name: label }));
  const item = await screen.findByRole("option", { name: option });
  fireEvent.pointerDown(item, { pointerType: "mouse", button: 0 });
  fireEvent.click(item);
}

it("the product workflows screen shows the notice after a Git-mode save answers with a draft", async () => {
  h.saveWorkflow.mockResolvedValue({ success: true, data: { draft: { id: "cs", state: "DRAFT", prUrl: "https://github.com/o/r/pull/9", prNumber: 9 } } });
  render(<ProductDeploymentWorkflows owner={{ kind: "product", productId: "accounts" }} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "New workflow" })).toBeEnabled());
  expect(screen.queryByTestId("config-draft-notice")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "New workflow" }));
  fireEvent.click(await screen.findByRole("tab", { name: "Schema registry" }));
  fireEvent.change(screen.getByLabelText("Workflow name"), { target: { value: "Publish registry" } });
  fireEvent.click(screen.getByRole("checkbox", { name: targetLabelWithSpec("avro") }));
  await choose("Default schema registry", "Shared registry");
  fireEvent.click(screen.getByRole("button", { name: "Save workflow" }));
  expect(await screen.findByTestId("config-draft-notice")).toHaveTextContent(COPY);
  expect(screen.getByRole("link", { name: "Pull request #9" })).toBeInTheDocument();
});
