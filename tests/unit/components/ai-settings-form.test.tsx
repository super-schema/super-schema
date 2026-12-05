// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
const h = vi.hoisted(() => ({ getAiSettingsAction: vi.fn(), updateAiSettingsAction: vi.fn(), testAiConnectionAction: vi.fn() }));
const nano = vi.hoisted(() => ({ probeNano: vi.fn(), startNanoDownload: vi.fn() }));
vi.mock("@/app/(dashboard)/admin/actions", () => h);
vi.mock("@/lib/ai/engine/nano", () => nano);
import { AiSettingsForm } from "@/components/custom/admin/AiSettingsForm";
const view = { stored: { provider: null, baseUrl: null, model: null }, effective: { provider: "builtin", baseUrl: null, model: null, source: "default" }, apiKeyConfigured: false, envHint: { providerEnv: null, baseUrlEnv: null, modelEnv: null } };
beforeEach(() => {
  vi.clearAllMocks();
  h.getAiSettingsAction.mockResolvedValue({ data: view });
  h.testAiConnectionAction.mockResolvedValue({ data: { reachable: true, detail: "Connected." } });
  nano.probeNano.mockResolvedValue({ state: "downloadable" });
});
const pick = (name: RegExp) => fireEvent.click(screen.getByRole("radio", { name }));
afterEach(cleanup);
async function custom() {
  render(<AiSettingsForm />);
  await screen.findByTestId("ai-settings-provider");
  pick(/^Custom provider/);
  fireEvent.change(screen.getByLabelText("Chat completions endpoint"), { target: { value: "https://customer.test/v1/chat/completions" } });
  fireEvent.change(screen.getByLabelText("Model"), { target: { value: "customer-model" } });
}
it("tests custom endpoint, model, API key, and headers before saving", async () => {
  await custom();
  fireEvent.change(screen.getByLabelText("API key (optional bearer token)"), { target: { value: "typed-secret" } });
  fireEvent.change(screen.getByLabelText("Additional headers (JSON, optional)"), { target: { value: '{"api-key":"custom-secret"}' } });
  fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
  await waitFor(() => expect(h.testAiConnectionAction).toHaveBeenCalledWith({
    provider: "custom", baseUrl: "https://customer.test/v1/chat/completions", model: "customer-model", apiKey: "typed-secret", headers: { "api-key": "custom-secret" },
  }));
  expect(await screen.findByText("Reachable: Connected.")).toBeInTheDocument();
});
it("clears typed credentials after saving and never hydrates a saved secret", async () => {
  await custom();
  h.updateAiSettingsAction.mockResolvedValue({ data: { ...view, stored: { provider: "custom", baseUrl: "https://customer.test/v1/chat/completions", model: "customer-model" }, credentialsConfigured: true, apiKeyConfigured: true } });
  fireEvent.change(screen.getByLabelText("API key (optional bearer token)"), { target: { value: "typed-secret" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  await screen.findByText("Saved.");
  expect(screen.getByLabelText("API key (optional bearer token)")).toHaveValue("");
  expect(screen.getByLabelText("Additional headers (JSON, optional)")).toHaveValue("");
});
it("does not carry typed credentials when switching providers", async () => {
  await custom();
  fireEvent.change(screen.getByLabelText("API key (optional bearer token)"), { target: { value: "typed-secret" } });
  pick(/^Ollama/);
  fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
  await waitFor(() => expect(h.testAiConnectionAction).toHaveBeenCalled());
  expect(h.testAiConnectionAction.mock.calls[0][0]).not.toHaveProperty("apiKey");
});
it("rejects invalid header JSON without calling the server", async () => {
  await custom();
  fireEvent.change(screen.getByLabelText("Additional headers (JSON, optional)"), { target: { value: "invalid" } });
  fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("JSON object");
  expect(h.testAiConnectionAction).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Test connection" })).toBeEnabled();
});
it("recovers from a rejected action", async () => {
  await custom();
  h.testAiConnectionAction.mockRejectedValueOnce(new Error("network"));
  fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Test connection" })).toBeEnabled();
});
it("offers the providers as radio cards, on-device first", async () => {
  render(<AiSettingsForm />);
  await screen.findByTestId("ai-settings-provider");
  const names = within(screen.getByRole("group", { name: "Provider" })).getAllByRole("radio").map((r) => r.closest("label")?.textContent ?? "");
  expect(names).toHaveLength(5);
  ["On-device (Gemini Nano)", "Ollama", "vLLM / OpenAI-compatible", "Custom provider", "Server environment"].forEach((label, i) => expect(names[i]).toContain(label));
});
it("tags the on-device card with this browser's state", async () => {
  render(<AiSettingsForm />);
  const card = (await screen.findByRole("radio", { name: /^On-device/ })).closest("label")!;
  expect(await within(card).findByText("Requires download")).toBeInTheDocument();
});
it("shows only the model, this browser's download and the benchmark when on-device is chosen", async () => {
  render(<AiSettingsForm />);
  await screen.findByTestId("ai-settings-provider");
  pick(/^Ollama/);
  expect(screen.getByLabelText("Base URL")).toBeInTheDocument();
  pick(/^On-device/);
  expect(screen.getByText("Runs Gemini Nano on-device in each person's Chrome. Nothing is sent to a server.")).toBeInTheDocument();
  expect(screen.getByTestId("ai-settings-builtin-model")).toHaveTextContent("Gemini Nano");
  expect(await screen.findByTestId("nano-download")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /benchmark/i })).toHaveAttribute("href", "/admin/ai/bench");
  expect(screen.queryByLabelText("Base URL")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Model")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("API key (optional bearer token)")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Test connection" })).not.toBeInTheDocument();
});
it("shows no download panel while a server provider is chosen", async () => {
  render(<AiSettingsForm />);
  await screen.findByTestId("ai-settings-provider");
  pick(/^Ollama/);
  expect(screen.queryByTestId("nano-status")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Test connection" })).toBeInTheDocument();
});
it("has no editable server fields when the server environment decides", async () => {
  render(<AiSettingsForm />);
  await screen.findByTestId("ai-settings-provider");
  pick(/^Server environment/);
  expect(screen.queryByLabelText("Base URL")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Model")).not.toBeInTheDocument();
  expect(screen.getByTestId("ai-settings-env")).toHaveTextContent("AI_PROVIDER");
});
it("does not bring typed credentials back after visiting on-device", async () => {
  await custom();
  fireEvent.change(screen.getByLabelText("API key (optional bearer token)"), { target: { value: "typed-secret" } });
  pick(/^On-device/);
  pick(/^Custom provider/);
  expect(screen.getByLabelText("API key (optional bearer token)")).toHaveValue("");
});
it("selects the card of the stored provider even when the effective one differs", async () => {
  h.getAiSettingsAction.mockResolvedValue({ data: { ...view, stored: { provider: "ollama", baseUrl: null, model: null } } });
  render(<AiSettingsForm />);
  expect(await screen.findByRole("radio", { name: /^Ollama/ })).toBeChecked();
  expect(screen.getByTestId("ai-settings-effective-provider")).toHaveTextContent("On-device (Gemini Nano)");
});
it("shows the built-in default as in use, not an unconfigured provider", async () => {
  render(<AiSettingsForm />);
  expect(await screen.findByTestId("ai-settings-effective-provider")).toHaveTextContent("On-device (Gemini Nano)");
  expect(screen.getByTestId("ai-settings-source")).toHaveTextContent(/default/i);
  expect(screen.queryByText(/No AI provider is configured/)).not.toBeInTheDocument();
});
const SERVER_ONLY_NOTE = "Entity suggestions in the creation wizard and AI import still need a server provider (Ollama, vLLM or custom) for now.";
it("notes that wizard suggestions and AI import need a server provider when the effective provider is built-in", async () => {
  render(<AiSettingsForm />);
  await screen.findByTestId("ai-settings-effective-provider");
  expect(within(screen.getByTestId("ai-settings-effective")).getByText(SERVER_ONLY_NOTE)).toBeInTheDocument();
});
it("does not show that note when the effective provider is a server", async () => {
  h.getAiSettingsAction.mockResolvedValue({ data: { ...view, effective: { provider: "ollama", baseUrl: "http://x:11434", model: "llama3", source: "env" } } });
  render(<AiSettingsForm />);
  await screen.findByTestId("ai-settings-effective-provider");
  expect(screen.queryByText(SERVER_ONLY_NOTE)).not.toBeInTheDocument();
});
