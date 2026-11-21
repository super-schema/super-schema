// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { WorkflowVariablesFields } from "@/components/custom/deployments/DeploymentFields";
import { WorkflowSettingsSchema, type WorkflowSettings } from "@/lib/deployments/contracts";

// A registry workflow sets the compatibility mode delivery puts on every subject: the domain's policy by default, or an explicit mode.

async function choose(label: string, option: string) {
  fireEvent.click(screen.getByRole("combobox", { name: label }));
  const item = await screen.findByRole("option", { name: option });
  fireEvent.pointerDown(item, { pointerType: "mouse", button: 0 });
  fireEvent.click(item);
}
const mount = (settings: WorkflowSettings, editStrategy: boolean, onChange = vi.fn()) => {
  render(<WorkflowVariablesFields method="registry" settings={settings} onChange={onChange} referenceJson="{}" onReferenceChange={vi.fn()} editStrategy={editStrategy} />);
  return onChange;
};

afterEach(cleanup);

describe("registry workflow: subject compatibility", () => {
  it("defaults to the domain policy and stores an explicit mode when one is picked", async () => {
    const onChange = mount(WorkflowSettingsSchema.parse({}), true);
    expect(screen.getByRole("combobox", { name: "Subject compatibility" })).toHaveTextContent("Domain policy");
    await choose("Subject compatibility", "FULL_TRANSITIVE");
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ registryCompatibility: "FULL_TRANSITIVE" }));
  });

  it("stores blank for the domain policy", async () => {
    const onChange = mount(WorkflowSettingsSchema.parse({ registryCompatibility: "BACKWARD" }), true);
    await choose("Subject compatibility", "Domain policy");
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ registryCompatibility: "" }));
  });

  it("only shows the mode on a deployment (set on the workflow)", () => {
    mount(WorkflowSettingsSchema.parse({ registryCompatibility: "FULL" }), false);
    expect(screen.getByTestId("registry-compatibility-summary")).toHaveTextContent("Subject compatibility: FULL (set on the workflow).");
    expect(screen.queryByRole("combobox", { name: "Subject compatibility" })).toBeNull();
  });
});
