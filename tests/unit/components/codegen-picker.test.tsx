// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import { CodegenPicker } from "@/components/custom/deployments/CodegenPicker";
import type { CodegenSelection } from "@/lib/codegen/settings";
import type { CodegenGeneratorView } from "@/lib/codegen/view";

const view = (over: Partial<CodegenGeneratorView>): CodegenGeneratorView => ({ id: "x", label: "X", language: "Java", category: "code", engine: "zenwave", version: "2.8.1", available: true, enabled: true, fields: [], defaults: {}, tenantDefaults: {}, locked: [], ...over });
const zen = view({
  id: "code", label: "Code generator",
  fields: [
    { key: "role", label: "Role", kind: "select", choices: ["provider", "client"], default: "provider" },
    { key: "style", label: "Style", kind: "select", choices: ["imperative", "reactive"], default: "imperative" },
    { key: "apiPackage", label: "API package", kind: "text", default: "", format: "package", package: { language: "java", source: "event" } },
  ],
  defaults: { role: "provider", style: "reactive", apiPackage: "" }, tenantDefaults: { style: "reactive" }, locked: ["style"],
});
const ts = view({ id: "modelina-typescript", label: "TypeScript models · Modelina", language: "TypeScript", category: "models", engine: "modelina" });
const paho = view({ id: "asyncapi-python-paho", label: "Python Paho MQTT", language: "Python", engine: "asyncapi-template", available: false, reason: "Python Paho MQTT is not installed on this server" });
afterEach(cleanup);

function Harness({ initial = [] as CodegenSelection, onChange = vi.fn(), generators = [zen, ts, paho], configureHref = null as string | null }) {
  const [value, setValue] = useState<CodegenSelection>(initial);
  return <CodegenPicker generators={generators} value={value} destination="1.2.0" configureHref={configureHref} derivedPackages={{ event: { java: "com.acme.identity.accounts.accountchanged" }, payload: { java: "com.acme.identity.accounts.account" } }} onChange={(v) => { setValue(v); onChange(v); }} />;
}

it("groups generators by language", () => {
  render(<Harness />);
  for (const language of ["Java", "TypeScript", "Python"]) expect(screen.getByRole("group", { name: language })).toBeInTheDocument();
  expect(within(screen.getByRole("group", { name: "Java" })).getByRole("checkbox", { name: /Code generator/ })).toBeInTheDocument();
});

it("adds a generator without pinning its defaults and shows the destination", () => {
  const onChange = vi.fn();
  render(<Harness onChange={onChange} />);
  expect(screen.getByText("None selected · the PR carries the schema files only")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: /Code generator/ }));
  expect(onChange).toHaveBeenLastCalledWith([{ generatorId: "code", options: {} }]);
  expect(screen.getByText("1 selected · goes to 1.2.0/generated/")).toBeInTheDocument();
});

it("shows effective values with where they come from", () => {
  render(<Harness initial={[{ generatorId: "code", options: {} }]} />);
  expect(screen.getByLabelText("Role")).toHaveValue("provider");
  expect(screen.getByTestId("provenance-code-role")).toHaveTextContent("Default");
  expect(screen.getByLabelText("Style")).toHaveValue("reactive");
  expect(screen.getByLabelText("Style")).toBeDisabled();
  expect(screen.getByTestId("provenance-code-style")).toHaveTextContent("Enforced by tenant");
  expect(screen.getByLabelText("API package")).toHaveValue("");
  expect(screen.getByLabelText("API package")).toHaveAttribute("placeholder", "com.acme.identity.accounts.accountchanged");
  expect(screen.getByTestId("provenance-code-apiPackage")).toHaveTextContent("Derived");
});

it("stores only the options a deployer changes, and can reset them", () => {
  const onChange = vi.fn();
  render(<Harness onChange={onChange} initial={[{ generatorId: "code", options: {} }]} />);
  fireEvent.change(screen.getByLabelText("Role"), { target: { value: "client" } });
  expect(onChange).toHaveBeenLastCalledWith([{ generatorId: "code", options: { role: "client" } }]);
  expect(screen.getByTestId("provenance-code-role")).toHaveTextContent("Custom");
  fireEvent.change(screen.getByLabelText("API package"), { target: { value: "com.acme" } });
  expect(onChange).toHaveBeenLastCalledWith([{ generatorId: "code", options: { role: "client", apiPackage: "com.acme" } }]);
  fireEvent.click(screen.getByRole("button", { name: "Reset Role" }));
  expect(onChange).toHaveBeenLastCalledWith([{ generatorId: "code", options: { apiPackage: "com.acme" } }]);
  fireEvent.click(screen.getByRole("checkbox", { name: /Code generator/ }));
  expect(onChange).toHaveBeenLastCalledWith([]);
});

it("disables an unavailable generator and shows why", () => {
  render(<Harness />);
  expect(screen.getByRole("checkbox", { name: /Python Paho MQTT/ })).toBeDisabled();
  expect(screen.getByText("Python Paho MQTT is not installed on this server")).toBeInTheDocument();
});

it("flags a stale default and drops it on the next change", () => {
  const onChange = vi.fn();
  render(<Harness onChange={onChange} initial={[{ generatorId: "asyncapi-html", options: {} }]} />);
  expect(screen.getByText("asyncapi-html — disabled by tenant settings")).toBeInTheDocument();
  expect(screen.getByText("None selected · the PR carries the schema files only")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: /TypeScript models · Modelina/ }));
  expect(onChange).toHaveBeenLastCalledWith([{ generatorId: "modelina-typescript", options: {} }]);
});

it("explains when no generator is enabled and links to settings", () => {
  render(<Harness generators={[]} configureHref="/admin/workflows/codegen" />);
  expect(screen.getByText("No code generators are enabled for this tenant.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Code generation settings" })).toHaveAttribute("href", "/admin/workflows/codegen");
});

it("lets a deployer untick a selected generator that is not installed on this server", () => {
  const onChange = vi.fn();
  render(<Harness onChange={onChange} initial={[{ generatorId: "asyncapi-python-paho", options: {} }]} />);
  const box = screen.getByRole("checkbox", { name: /Python Paho MQTT/ });
  expect(box).toBeChecked();
  expect(box).toBeEnabled();
  fireEvent.click(box);
  expect(onChange).toHaveBeenLastCalledWith([]);
});

it("says which generator fills header value sources, only when the event has any", () => {
  const { rerender } = render(<CodegenPicker generators={[zen]} value={[]} onChange={vi.fn()} />);
  expect(screen.queryByText("Only the Code generator fills headers from their value sources")).not.toBeInTheDocument();
  rerender(<CodegenPicker generators={[zen]} value={[]} hasHeaderSources onChange={vi.fn()} />);
  expect(screen.getByText("Only the Code generator fills headers from their value sources")).toBeInTheDocument();
});
