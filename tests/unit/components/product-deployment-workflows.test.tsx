// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ tenantWorkflows: vi.fn(), saveTenant: vi.fn(), product: vi.fn(), saveProduct: vi.fn() }));
vi.mock("@/app/(dashboard)/deployments/settings-actions", () => ({
  getTenantWorkflowConfigurationAction: h.tenantWorkflows, saveTenantDeploymentWorkflowAction: h.saveTenant,
  getProductDeploymentConfigurationAction: h.product, saveProductDeploymentWorkflowAction: h.saveProduct,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
import { ProductDeploymentWorkflows } from "@/components/custom/deployments/ProductDeploymentWorkflows";
import { targetLabelWithSpec } from "@/components/custom/deployments/DeploymentFields";

const config = { targetMethods: {}, environments: ["development", "production"], connections: [{ id: "registry", method: "registry", name: "Shared registry", active: true, revision: 1, config: { url: "https://registry.example", baseBranch: "main", supportsIdempotency: false } }], workflows: [], canManage: true };
beforeEach(() => {
  vi.clearAllMocks();
  h.tenantWorkflows.mockResolvedValue({ success: true, data: config });
  h.saveTenant.mockResolvedValue({ success: true, data: { id: "tenant-workflow" } });
});
afterEach(cleanup);
async function choose(label: string, option: string) { fireEvent.click(screen.getByRole("combobox", { name: label })); const item = await screen.findByRole("option", { name: option }); fireEvent.pointerDown(item, { pointerType: "mouse", button: 0 }); fireEvent.click(item); }

it("offers 'Default workflow' for a tenant workflow and saves through the tenant action", async () => {
  render(<ProductDeploymentWorkflows owner={{ kind: "tenant" }} />);
  expect(await screen.findByRole("heading", { name: "Tenant deployment workflows" })).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "New workflow" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "New workflow" }));
  fireEvent.click(await screen.findByRole("tab", { name: "Schema registry" }));
  fireEvent.change(screen.getByLabelText("Workflow name"), { target: { value: "Enterprise registry" } });
  fireEvent.click(screen.getByRole("checkbox", { name: targetLabelWithSpec("avro") }));
  await choose("Default schema registry", "Shared registry");
  fireEvent.click(screen.getByRole("checkbox", { name: /Default workflow/ }));
  fireEvent.click(screen.getByRole("button", { name: "Save workflow" }));
  await waitFor(() => expect(h.saveTenant).toHaveBeenCalledWith(expect.objectContaining({ name: "Enterprise registry", connectionId: "registry", isDefault: true })));
  expect(h.saveProduct).not.toHaveBeenCalled();
  expect(h.product).not.toHaveBeenCalled();
});
