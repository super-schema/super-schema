// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), install: vi.fn() }));
vi.mock("@/app/(dashboard)/admin/emitters/codegen/actions", () => ({ getCodeGeneratorSettingsAction: h.get, saveCodeGeneratorSettingsAction: h.save, installCodeGeneratorsAction: h.install }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
import { CodeGeneratorSettings } from "@/components/custom/deployments/CodeGeneratorSettings";
import type { CodegenGeneratorView } from "@/lib/codegen/view";

const row = (over: Partial<CodegenGeneratorView>): CodegenGeneratorView => ({ id: "x", label: "X", language: "Java", category: "code", engine: "zenwave", version: "1.0.0", fields: [], available: true, enabled: false, defaults: {}, tenantDefaults: {}, locked: [], ...over, part: over.part ?? (over.engine && over.engine !== "zenwave" ? "node" : "java") });
const pojoFields: CodegenGeneratorView["fields"] = [
  { key: "modelPackage", label: "Model package", kind: "text", default: "", format: "package", package: { language: "java", source: "payload" } },
  { key: "jsonschema2pojo.includeToString", label: "Generate toString()", kind: "boolean", default: true },
  { key: "jsonschema2pojo.dateTimeType", label: "Date-time type", kind: "select", choices: ["java.time.OffsetDateTime", "java.time.Instant"], default: "java.time.OffsetDateTime" },
];
const generators = [
  row({ id: "code", label: "Code generator", enabled: true, fields: pojoFields, defaults: { modelPackage: "", "jsonschema2pojo.includeToString": true, "jsonschema2pojo.dateTimeType": "java.time.OffsetDateTime" } }),
  row({ id: "modelina-java", label: "Java models · Modelina", category: "models", engine: "modelina" }),
  row({ id: "asyncapi-python-paho", label: "Python Paho MQTT", language: "Python", engine: "asyncapi-template", available: false, reason: "Python Paho MQTT is not installed on this server" }),
  row({ id: "asyncapi-html", label: "HTML documentation", language: "HTML", category: "docs", engine: "asyncapi-template" }),
];
const settings = { enabled: { code: true }, defaults: {}, locked: {} };
beforeEach(() => {
  vi.clearAllMocks();
  h.get.mockResolvedValue({ success: true, data: { settings, generators } });
  h.save.mockResolvedValue({ success: true, data: { settings } });
});
afterEach(cleanup);

it("groups generators under Code, Models and Docs", async () => {
  render(<CodeGeneratorSettings />);
  expect(await screen.findByRole("heading", { name: "Code generators" })).toBeInTheDocument();
  for (const name of ["Code", "Models", "Docs"]) expect(screen.getByRole("heading", { name })).toBeInTheDocument();
  expect(within(screen.getByRole("region", { name: "Models" })).getByText("Java models · Modelina")).toBeInTheDocument();
});

it("tells two generators of one language apart by flavor, and only then", async () => {
  h.get.mockResolvedValue({ success: true, data: { settings, generators: [
    row({ id: "code", label: "Code generator", flavor: "Spring Cloud Stream + models" }),
    row({ id: "modelina-java", label: "Java models · Modelina", category: "models", engine: "modelina", flavor: "Plain models" }),
    row({ id: "modelina-go", label: "Go models · Modelina", language: "Go", category: "models", engine: "modelina", flavor: "Plain models" }),
  ] } });
  render(<CodeGeneratorSettings />);
  expect(await screen.findByTestId("codegen-flavor-code")).toHaveTextContent("Spring Cloud Stream + models");
  expect(screen.getByTestId("codegen-flavor-modelina-java")).toHaveTextContent("Plain models");
  expect(screen.queryByTestId("codegen-flavor-modelina-go")).toBeNull();
});

it("saves a switched generator by itself, with no Save button", async () => {
  render(<CodeGeneratorSettings />);
  const html = await screen.findByRole("switch", { name: "Enable HTML documentation" });
  expect(screen.getByRole("switch", { name: "Enable Code generator" })).toBeChecked();
  expect(screen.queryByRole("button", { name: /save/i })).toBeNull();
  fireEvent.click(html);
  await waitFor(() => expect(h.save).toHaveBeenCalledWith({ enabled: { code: true, "asyncapi-html": true }, defaults: {}, locked: {} }));
  expect(await screen.findByText("All changes saved")).toBeInTheDocument();
  expect(h.save).toHaveBeenCalledTimes(1);
});

it("does not save on load, when nothing changed", async () => {
  render(<CodeGeneratorSettings />);
  await screen.findByRole("switch", { name: "Enable HTML documentation" });
  await new Promise((r) => setTimeout(r, 700));
  expect(h.save).not.toHaveBeenCalled();
});

it("sends quick successive changes as one save", async () => {
  render(<CodeGeneratorSettings />);
  fireEvent.click(await screen.findByRole("switch", { name: "Enable HTML documentation" }));
  fireEvent.click(screen.getByRole("switch", { name: "Enable Java models · Modelina" }));
  await waitFor(() => expect(h.save).toHaveBeenCalledWith({ enabled: { code: true, "asyncapi-html": true, "modelina-java": true }, defaults: {}, locked: {} }));
  expect(h.save).toHaveBeenCalledTimes(1);
});

it("shows a failed save and retries only after the next change", async () => {
  h.save.mockResolvedValueOnce({ error: "Platform administrator access is required to configure code generation" });
  render(<CodeGeneratorSettings />);
  fireEvent.click(await screen.findByRole("switch", { name: "Enable HTML documentation" }));
  expect(await screen.findByText(/Save failed: Platform administrator access is required/)).toBeInTheDocument();
  await new Promise((r) => setTimeout(r, 700));
  expect(h.save).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("switch", { name: "Enable Java models · Modelina" }));
  await waitFor(() => expect(h.save).toHaveBeenCalledTimes(2));
  expect(await screen.findByText("All changes saved")).toBeInTheDocument();
});

it("saves a pending change when the page is left before the save fires", async () => {
  const { unmount } = render(<CodeGeneratorSettings />);
  fireEvent.click(await screen.findByRole("switch", { name: "Enable HTML documentation" }));
  unmount();
  expect(h.save).toHaveBeenCalledWith({ enabled: { code: true, "asyncapi-html": true }, defaults: {}, locked: {} });
});

it("shows why a generator is unavailable and keeps it toggleable", async () => {
  render(<CodeGeneratorSettings />);
  expect(await screen.findByText("Python Paho MQTT is not installed on this server")).toBeInTheDocument();
  expect(screen.getByRole("switch", { name: "Enable Python Paho MQTT" })).toBeEnabled();
});

it("sets tenant defaults and enforces them", async () => {
  render(<CodeGeneratorSettings />);
  fireEvent.click(await screen.findByRole("button", { name: "Configure Code generator" }));
  const defaults = screen.getByRole("group", { name: "Defaults for Code generator" });
  expect(within(defaults).queryByLabelText("Model package")).not.toBeInTheDocument();
  fireEvent.change(within(defaults).getByLabelText("Date-time type"), { target: { value: "java.time.Instant" } });
  fireEvent.click(within(defaults).getByLabelText("Generate toString()"));
  fireEvent.click(within(defaults).getByRole("checkbox", { name: "Enforce Generate toString()" }));
  await waitFor(() => expect(h.save).toHaveBeenLastCalledWith(expect.objectContaining({
    defaults: { "code": { "jsonschema2pojo.dateTimeType": "java.time.Instant", "jsonschema2pojo.includeToString": false } },
    locked: { "code": ["jsonschema2pojo.includeToString"] },
  })));
});

it("edits the one package naming pattern with live per-language examples and validation", async () => {
  render(<CodeGeneratorSettings />);
  const input = await screen.findByLabelText("Package pattern");
  expect(input).toHaveAttribute("placeholder", "com.{tenant}.{domain}.{product}.{schema}");
  expect(screen.getByTestId("package-example-kotlin")).toHaveTextContent("com.acme.identity.accounts.accountchanged");
  fireEvent.change(input, { target: { value: "org.acme.{product}.{schema}" } });
  expect(screen.getByTestId("package-example-java")).toHaveTextContent("org.acme.accounts.accountchanged");
  expect(screen.getByTestId("package-example-go")).toHaveTextContent(/^accountchanged$/);
  fireEvent.change(input, { target: { value: "org.{team}" } });
  expect(screen.getByText("Unknown placeholder {team}; use {tenant}, {domain}, {product} or {schema}")).toBeInTheDocument();
  expect(await screen.findByText("Fix the package pattern to save")).toBeInTheDocument();
  await new Promise((r) => setTimeout(r, 700));
  expect(h.save).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "org.acme.{product}.{schema}" } });
  await waitFor(() => expect(h.save).toHaveBeenCalledWith(expect.objectContaining({ packagePattern: "org.acme.{product}.{schema}" })));
});

it("shows a load error", async () => {
  h.get.mockResolvedValue({ error: "Deployment configuration access denied" });
  render(<CodeGeneratorSettings />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Deployment configuration access denied");
});

describe("toolkit", () => {
  const nodeMissing = row({ id: "modelina-typescript", label: "TypeScript models · Modelina", language: "TypeScript", category: "models", engine: "modelina", available: false, installable: true, reason: "TypeScript models · Modelina is not installed on this server" });
  const javaMissing = row({ id: "code", label: "Code generator", available: false, installable: true, reason: "Code generator is not installed on this server" });

  it("lists each toolkit part with its status and installs only the part chosen", async () => {
    h.get.mockResolvedValue({ success: true, data: { settings, generators: [row({ id: "code", label: "Code generator" }), nodeMissing] } });
    h.install.mockResolvedValue({ success: true, data: { settings, generators: [row({ id: "code", label: "Code generator" }), { ...nodeMissing, available: true, installable: undefined, reason: undefined }] } });
    render(<CodeGeneratorSettings />);
    const panel = await screen.findByRole("region", { name: "Toolkit" });
    expect(within(panel).getByText("Java code generator").closest("li")).toHaveTextContent("Installed");
    expect(within(panel).queryByRole("button", { name: "Install all" })).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "Install Node generators" }));
    await waitFor(() => expect(h.install).toHaveBeenCalledWith(["node"]));
    await waitFor(() => expect(within(panel).getByText("Node generators").closest("li")).toHaveTextContent("Installed"));
    expect(screen.getByText("TypeScript models · Modelina").closest("li")).toHaveTextContent("Available");
  });

  it("installs every missing part at once with Install all", async () => {
    h.get.mockResolvedValue({ success: true, data: { settings, generators: [javaMissing, nodeMissing] } });
    h.install.mockResolvedValue({ success: true, data: { settings, generators: [javaMissing, nodeMissing] } });
    render(<CodeGeneratorSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Install all" }));
    await waitFor(() => expect(h.install).toHaveBeenCalledWith(["node", "java"]));
  });

  it("explains a part that Install cannot fix and shows the install error", async () => {
    const noJre = row({ id: "code", label: "Code generator", available: false, reason: "Code generator needs Java 17+ on this server's PATH" });
    h.get.mockResolvedValue({ success: true, data: { settings, generators: [noJre, nodeMissing] } });
    h.install.mockResolvedValue({ error: "Installing the Node generators needs npm on this server's PATH. Install Node.js, then try again." });
    render(<CodeGeneratorSettings />);
    const panel = await screen.findByRole("region", { name: "Toolkit" });
    const java = within(panel).getByText("Java code generator").closest("li")!;
    expect(java).toHaveTextContent("Code generator needs Java 17+ on this server's PATH");
    expect(within(java).queryByRole("button")).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "Install Node generators" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("needs npm on this server's PATH");
  });
});
