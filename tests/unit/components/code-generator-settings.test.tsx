// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn() }));
vi.mock("@/app/(dashboard)/admin/emitters/codegen/actions", () => ({ getCodeGeneratorSettingsAction: h.get, saveCodeGeneratorSettingsAction: h.save }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
import { CodeGeneratorSettings } from "@/components/custom/deployments/CodeGeneratorSettings";
import type { CodegenGeneratorView } from "@/lib/codegen/view";

const row = (over: Partial<CodegenGeneratorView>): CodegenGeneratorView => ({ id: "x", label: "X", language: "Java", category: "code", engine: "zenwave", version: "1.0.0", fields: [], available: true, enabled: false, defaults: {}, tenantDefaults: {}, locked: [], ...over });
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
  expect(await screen.findByRole("heading", { name: "Code generation" })).toBeInTheDocument();
  for (const name of ["Code", "Models", "Docs"]) expect(screen.getByRole("heading", { name })).toBeInTheDocument();
  expect(within(screen.getByRole("region", { name: "Models" })).getByText("Java models · Modelina")).toBeInTheDocument();
});

it("toggles generators and saves the draft", async () => {
  render(<CodeGeneratorSettings />);
  const html = await screen.findByRole("switch", { name: "Enable HTML documentation" });
  expect(screen.getByRole("switch", { name: "Enable Code generator" })).toBeChecked();
  fireEvent.click(html);
  fireEvent.click(screen.getByRole("button", { name: "Save code generation" }));
  await waitFor(() => expect(h.save).toHaveBeenCalledWith({ enabled: { code: true, "asyncapi-html": true }, defaults: {}, locked: {} }));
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
  fireEvent.click(screen.getByRole("button", { name: "Save code generation" }));
  await waitFor(() => expect(h.save).toHaveBeenCalledWith(expect.objectContaining({
    defaults: { "code": { "jsonschema2pojo.dateTimeType": "java.time.Instant", "jsonschema2pojo.includeToString": false } },
    locked: { "code": ["jsonschema2pojo.includeToString"] },
  })));
});

it("edits the one package naming pattern with live per-language examples and validation", async () => {
  render(<CodeGeneratorSettings />);
  const input = await screen.findByLabelText("Package pattern");
  expect(input).toHaveAttribute("placeholder", "com.{tenant}.{domain}.{product}.{schema}");
  expect(screen.getByTestId("package-example-csharp")).toHaveTextContent("Com.Acme.Identity.Accounts.AccountChanged");
  fireEvent.change(input, { target: { value: "org.acme.{product}.{schema}" } });
  expect(screen.getByTestId("package-example-java")).toHaveTextContent("org.acme.accounts.accountchanged");
  expect(screen.getByTestId("package-example-go")).toHaveTextContent(/^accountchanged$/);
  fireEvent.change(input, { target: { value: "org.{team}" } });
  expect(screen.getByText("Unknown placeholder {team}; use {tenant}, {domain}, {product} or {schema}")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save code generation" })).toBeDisabled();
  fireEvent.change(input, { target: { value: "org.acme.{product}.{schema}" } });
  fireEvent.click(screen.getByRole("button", { name: "Save code generation" }));
  await waitFor(() => expect(h.save).toHaveBeenCalledWith(expect.objectContaining({ packagePattern: "org.acme.{product}.{schema}" })));
});

it("shows a load error", async () => {
  h.get.mockResolvedValue({ error: "Deployment configuration access denied" });
  render(<CodeGeneratorSettings />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Deployment configuration access denied");
});
