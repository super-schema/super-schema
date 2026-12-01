// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import { CodegenPicker } from "@/components/custom/deployments/CodegenPicker";
import type { CodegenSelection } from "@/lib/codegen/settings";
import type { CodegenGeneratorView } from "@/lib/codegen/view";

const view = (over: Partial<CodegenGeneratorView>): CodegenGeneratorView => ({ id: "x", label: "X", language: "Java", category: "code", engine: "zenwave", version: "2.8.1", available: true, enabled: true, fields: [], defaults: {}, tenantDefaults: {}, locked: [], ...over, part: over.part ?? (over.engine && over.engine !== "zenwave" ? "node" : "java") });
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

function Harness({ initial = [] as CodegenSelection, onChange = vi.fn(), generators = [zen, ts, paho], configureHref = null as string | null, defaultOpen = true }) {
  const [value, setValue] = useState<CodegenSelection>(initial);
  return <CodegenPicker generators={generators} value={value} configureHref={configureHref} defaultOpen={defaultOpen} derivedPackages={{ event: { java: "com.acme.identity.accounts.accountchanged" }, payload: { java: "com.acme.identity.accounts.account" } }} onChange={(v) => { setValue(v); onChange(v); }} />;
}

/** Opens the language selector (on the right) and picks a language. */
async function pickLanguage(name: RegExp) {
  fireEvent.click(screen.getByTestId("codegen-language"));
  const item = await screen.findByRole("menuitemcheckbox", { name });
  fireEvent.click(item);
}

it("starts on Java, shows only the chosen language's generators, and lists every catalogued language with how to make it available", async () => {
  render(<Harness />);
  expect(screen.getByTestId("codegen-language")).toHaveTextContent("Java");
  expect(screen.getByRole("checkbox", { name: /Code generator/ })).toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: /TypeScript models/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByTestId("codegen-language"));
  const items = await screen.findAllByRole("menuitemcheckbox");
  expect(items[0]).toHaveAccessibleName("Java");
  expect(screen.getByRole("menuitemcheckbox", { name: "TypeScript" })).not.toHaveAttribute("aria-disabled", "true");
  // Enabled but not installed, and not enabled at all: disabled, each saying how to make it available.
  const python = screen.getByRole("menuitemcheckbox", { name: /^Python:/ });
  expect(python).toHaveAttribute("aria-disabled", "true");
  expect(python).toHaveTextContent("not installed");
  expect(python).toHaveAttribute("title", "The Python generator is enabled but not installed on this server. A platform administrator installs it in Admin › Code Generation › Code generators.");
  const kotlin = screen.getByRole("menuitemcheckbox", { name: /^Kotlin:/ });
  expect(kotlin).toHaveAttribute("aria-disabled", "true");
  expect(kotlin).toHaveTextContent("not enabled");
  expect(kotlin.getAttribute("title")).toContain("No Kotlin generator is enabled. A platform administrator enables one in Admin › Code Generation › Code generators");
  // Ticking a language selects its first available generator and shows it.
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "TypeScript" }));
  expect(await screen.findByRole("checkbox", { name: /TypeScript models/ })).toBeChecked();
  expect(screen.queryByRole("checkbox", { name: /Code generator/ })).not.toBeInTheDocument();
});

it("adds a generator without pinning its defaults and counts it on its language", async () => {
  const onChange = vi.fn();
  render(<Harness onChange={onChange} />);
  fireEvent.click(screen.getByRole("checkbox", { name: /Code generator/ }));
  expect(onChange).toHaveBeenLastCalledWith([{ generatorId: "code", options: {} }]);
  expect(screen.getByTestId("codegen-language")).toHaveTextContent(/^Java$/);
  expect(screen.getByTestId("codegen-summary")).toHaveTextContent("Java Code generator");
  fireEvent.click(screen.getByTestId("codegen-language"));
  expect(await screen.findByRole("menuitemcheckbox", { name: "Java" })).toHaveTextContent("1 selected");
});

it("starts collapsed on one line: a Generate code switch, a summary, and Options to expand", () => {
  const onChange = vi.fn();
  render(<Harness onChange={onChange} defaultOpen={false} initial={[{ generatorId: "code", options: { role: "client" } }]} />);
  expect(screen.getByTestId("codegen-summary")).toHaveTextContent("Java Code generator");
  expect(screen.queryByRole("checkbox", { name: /Code generator/ })).not.toBeInTheDocument();
  expect(screen.queryByTestId("codegen-language")).not.toBeInTheDocument();
  // Off drops every generator; on again restores the last selection.
  fireEvent.click(screen.getByRole("checkbox", { name: "Generate code" }));
  expect(onChange).toHaveBeenLastCalledWith([]);
  expect(screen.getByTestId("codegen-summary")).toHaveTextContent("Off");
  fireEvent.click(screen.getByRole("checkbox", { name: "Generate code" }));
  expect(onChange).toHaveBeenLastCalledWith([{ generatorId: "code", options: { role: "client" } }]);
  const toggle = screen.getByRole("button", { name: "Options" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("checkbox", { name: /Code generator/ })).toBeChecked();
  expect(screen.getByLabelText("Role")).toHaveValue("client");
});

it("turns on the first available generator of the language when nothing was selected before", () => {
  const onChange = vi.fn();
  render(<Harness onChange={onChange} defaultOpen={false} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "Generate code" }));
  expect(onChange).toHaveBeenLastCalledWith([{ generatorId: "code", options: {} }]);
});

it("shows effective values with where they come from", () => {
  render(<Harness initial={[{ generatorId: "code", options: {} }]} />);
  expect(screen.getByLabelText("Role")).toHaveValue("provider");
  expect(screen.getByTestId("provenance-code-role")).toHaveTextContent("Default");
  expect(screen.getByLabelText("Style")).toHaveValue("reactive");
  expect(screen.getByLabelText("Style")).toBeDisabled();
  expect(screen.getByTestId("provenance-code-style")).toHaveTextContent("Enforced by platform");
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
  const extra = view({ id: "asyncapi-java-spring", label: "Java Spring Boot", engine: "asyncapi-template", available: false, reason: "Java Spring Boot is not installed on this server" });
  render(<Harness generators={[zen, extra]} />);
  expect(screen.getByRole("checkbox", { name: /Java Spring Boot/ })).toBeDisabled();
  expect(screen.getByText("Java Spring Boot is not installed on this server")).toBeInTheDocument();
});

it("flags a stale default and drops it on the next change", async () => {
  const onChange = vi.fn();
  render(<Harness onChange={onChange} initial={[{ generatorId: "asyncapi-html", options: {} }]} />);
  expect(screen.getByText("asyncapi-html — disabled in code generation settings")).toBeInTheDocument();
  await pickLanguage(/^TypeScript$/);
  expect(onChange).toHaveBeenLastCalledWith([{ generatorId: "modelina-typescript", options: {} }]);
});

it("explains when no generator is enabled and links to settings", () => {
  render(<Harness generators={[]} configureHref="/admin/emitters/codegen" />);
  expect(screen.getByText("No code generators are enabled.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Code generation settings" })).toHaveAttribute("href", "/admin/emitters/codegen");
});

it("opens on the language of an existing selection, and lets a deployer untick a selected generator that is not installed", () => {
  const onChange = vi.fn();
  render(<Harness onChange={onChange} initial={[{ generatorId: "asyncapi-python-paho", options: {} }]} />);
  expect(screen.getByTestId("codegen-language")).toHaveTextContent(/^Python$/);
  const box = screen.getByRole("checkbox", { name: /Python Paho MQTT/ });
  expect(box).toBeChecked();
  expect(box).toBeEnabled();
  fireEvent.click(box);
  expect(onChange).toHaveBeenLastCalledWith([]);
});


it("subtitles each generator with its tool and version, and a selected one with the folder it writes in the PR", () => {
  render(<Harness initial={[{ generatorId: "code", options: {} }]} />);
  expect(screen.getByTestId("codegen-subtitle-code")).toHaveTextContent(/^ZenWave SDK v2\.8\.1 · generated\/java\/$/);
});

it("puts two selected generators of one language in role or id subfolders, like the preview", () => {
  const javaModels = view({ id: "modelina-java", label: "Java models · Modelina", category: "models", engine: "modelina", version: "5.10.1" });
  render(<Harness generators={[zen, javaModels]} initial={[{ generatorId: "code", options: {} }, { generatorId: "modelina-java", options: {} }]} />);
  expect(screen.getByTestId("codegen-subtitle-code")).toHaveTextContent("ZenWave SDK v2.8.1 · generated/java/provider/");
  expect(screen.getByTestId("codegen-subtitle-modelina-java")).toHaveTextContent("Modelina v5.10.1 · generated/java/modelina-java/");
});

it("shows only the tool and version for a generator that is not selected", () => {
  render(<Harness />);
  expect(screen.getByTestId("codegen-subtitle-code")).toHaveTextContent(/^ZenWave SDK v2\.8\.1$/);
});

it("does not repeat the language in the summary when the generator's name starts with it", () => {
  const javaCode = view({ ...zen, label: "Java code generation" });
  render(<Harness generators={[javaCode, ts]} initial={[{ generatorId: "code", options: {} }, { generatorId: "modelina-typescript", options: {} }]} defaultOpen={false} />);
  expect(screen.getByTestId("codegen-summary")).toHaveTextContent(/^Java code generation · TypeScript models · Modelina$/);
});

it("generates in several languages at once: each ticked language shows its generators, unticking one drops them", async () => {
  const onChange = vi.fn();
  render(<Harness onChange={onChange} initial={[{ generatorId: "code", options: {} }]} />);
  await pickLanguage(/^TypeScript$/);
  expect(onChange).toHaveBeenLastCalledWith([{ generatorId: "code", options: {} }, { generatorId: "modelina-typescript", options: {} }]);
  expect(screen.getByTestId("codegen-language")).toHaveTextContent("Java, TypeScript");
  expect(screen.getByRole("group", { name: "Java" })).toContainElement(screen.getByRole("checkbox", { name: /Code generator/ }));
  expect(screen.getByRole("group", { name: "TypeScript" })).toContainElement(screen.getByRole("checkbox", { name: /TypeScript models/ }));
  expect(screen.getByTestId("codegen-summary")).toHaveTextContent("Java Code generator · TypeScript models · Modelina");
  // The menu stays open for more choices; unticking Java drops its generator and its group.
  fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "Java" }));
  expect(onChange).toHaveBeenLastCalledWith([{ generatorId: "modelina-typescript", options: {} }]);
  expect(screen.queryByRole("group", { name: "Java" })).toBeNull();
});
