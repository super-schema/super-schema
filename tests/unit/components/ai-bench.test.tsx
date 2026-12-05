// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { BenchReport } from "@/lib/ai/bench/types";
import { BENCH_STRATEGIES } from "@/lib/ai/pipeline/strategy";

const h = vi.hoisted(() => ({ probeNano: vi.fn(), createNanoEngine: vi.fn(), startNanoDownload: vi.fn(), runBench: vi.fn() }));
vi.mock("@/lib/ai/engine/nano", () => ({ probeNano: h.probeNano, createNanoEngine: h.createNanoEngine, startNanoDownload: h.startNanoDownload }));
vi.mock("@/lib/ai/bench/run", () => ({ runBench: h.runBench }));
vi.mock("@/lib/ai/embed/embedder", async (orig) => ({
  ...(await orig<typeof import("@/lib/ai/embed/embedder")>()),
  loadEmbedderFromUrl: async () => (await import("@/lib/ai/embed/load-node")).loadEmbedderFromDisk(),
}));
import { AiBench } from "@/components/custom/admin/AiBench";

const metrics = { opExactMatch: 0.9, fieldF1: 0.9, typeAccuracy: 0.95, preferredTypeCompliance: 1, taxonomyReuse: 0.5, repairRate: 0, needsLookRate: 0.1, latencyP50Ms: 400, latencyP95Ms: 900, warmupMs: 100, phrases: 10 };
const ANSWERS: Record<string, string> = {
  intent: JSON.stringify({ intents: ["addFields"] }),
  ops: JSON.stringify({ ops: [{ op: "addField", name: "amount", type: "string" }] }),
};
const fakeEngine = {
  id: "nano", label: "fake", dispose: vi.fn(),
  createTask: vi.fn(async (spec: { id: string }) => ({ run: async () => ANSWERS[spec.id] ?? "{}", dispose: vi.fn() })),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
  h.createNanoEngine.mockResolvedValue(fakeEngine);
  h.runBench.mockImplementation(async (args: { strategies: BenchReport["results"][number]["strategy"][] }) => ({
    startedAt: "2026-12-04T10:00:00.000Z", userAgent: "test", engine: "nano: fake",
    results: args.strategies.map((strategy, i) => ({ strategy, metrics, gate: i === 0 ? { pass: true, failures: [] } : { pass: false, failures: ["typeAccuracy"] }, cases: [] })),
  }));
});
afterEach(cleanup);

async function say(phrase: string) {
  const box = await screen.findByLabelText("Phrase");
  fireEvent.change(box, { target: { value: phrase } });
  fireEvent.keyDown(box, { key: "Enter" });
}

it("applies phrases to the draft and undoes only the chosen utterance", async () => {
  h.probeNano.mockResolvedValue({ state: "available" });
  render(<AiBench />);
  expect(await screen.findByText("On-device (Chrome)")).toBeInTheDocument();
  await say("add amount");
  await waitFor(() => expect(within(screen.getByTestId("draft-table")).getByText("amount")).toBeInTheDocument());
  await say("amount is a decimal");
  await waitFor(() => expect(within(screen.getByTestId("draft-table")).getByText("decimal")).toBeInTheDocument());
  const groups = screen.getAllByTestId("change-group");
  expect(groups).toHaveLength(2);
  fireEvent.click(within(groups[1]).getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(within(screen.getByTestId("draft-table")).queryByText("decimal")).not.toBeInTheDocument());
  expect(within(screen.getByTestId("draft-table")).getByText("amount")).toBeInTheDocument();
});

it("runs the selected strategies, shows a row and gate badge each, and downloads the report", async () => {
  h.probeNano.mockResolvedValue({ state: "available" });
  let blob: Blob | null = null;
  URL.createObjectURL = vi.fn((b: Blob) => { blob = b; return "blob:x"; });
  URL.revokeObjectURL = vi.fn();
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  render(<AiBench />);
  const all = BENCH_STRATEGIES.map((s) => s.id);
  for (const id of all.slice(2)) fireEvent.click(await screen.findByLabelText(id));
  await waitFor(() => expect(screen.getByRole("button", { name: "Run" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Run" }));
  await waitFor(() => expect(screen.getAllByTestId("bench-row")).toHaveLength(2));
  expect(screen.getAllByTestId("gate-badge").map((b) => b.textContent)).toEqual(["Pass", "Fail: typeAccuracy"]);
  fireEvent.click(screen.getByRole("button", { name: "Download JSON" }));
  expect(click).toHaveBeenCalled();
  expect(JSON.parse(await (blob as unknown as Blob).text()).results).toHaveLength(2);
});

it("disables Run without on-device AI but still accepts rule phrases", async () => {
  h.probeNano.mockResolvedValue({ state: "unavailable", reason: "unsupported-browser" });
  render(<AiBench />);
  expect(await screen.findByText("Rules only")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
  await say("add amount");
  expect(await screen.findByTestId("needs-look")).toHaveTextContent("add amount: Needs Chrome's on-device AI");
  expect(within(screen.getByTestId("draft-table")).queryByText("amount")).not.toBeInTheDocument();
});

it("runs all phrases by default and a smaller subset when the count is lowered", async () => {
  h.probeNano.mockResolvedValue({ state: "available" });
  render(<AiBench />);
  const count = await screen.findByLabelText("Phrases to run");
  const strategies = BENCH_STRATEGIES.length;
  expect(count).toHaveValue(strategies * 140);
  expect(count).toHaveAttribute("max", String(strategies * 140));
  await waitFor(() => expect(screen.getByRole("button", { name: "Run" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Run" }));
  await waitFor(() => expect(h.runBench).toHaveBeenCalledTimes(1));
  expect(h.runBench.mock.calls[0][0].cases).toHaveLength(50);

  fireEvent.change(count, { target: { value: String(strategies * 20) } });
  expect(screen.getByTestId("bench-subset-hint")).toHaveTextContent(/of 50 cases/);
  fireEvent.click(screen.getByRole("button", { name: "Run" }));
  await waitFor(() => expect(h.runBench).toHaveBeenCalledTimes(2));
  const cases = h.runBench.mock.calls[1][0].cases as { kind: string; phrases?: string[]; steps?: unknown[] }[];
  const phrases = cases.reduce((n, c) => n + (c.kind === "create" ? c.phrases!.length : c.steps!.length), 0);
  expect(phrases).toBeLessThanOrEqual(20);
  expect(cases.length).toBeGreaterThan(0);
  expect(new Set(cases.map((c) => c.kind))).toEqual(new Set(["create", "edit"]));
});

it("lowers the default with the number of selected strategies", async () => {
  h.probeNano.mockResolvedValue({ state: "available" });
  render(<AiBench />);
  const count = await screen.findByLabelText("Phrases to run");
  fireEvent.click(screen.getByLabelText(BENCH_STRATEGIES[1].id));
  expect(count).toHaveValue((BENCH_STRATEGIES.length - 1) * 140);
});

it("loads the enterprise model, turns matching on in the playground and scores an uploaded eval set", async () => {
  const { buildEnterpriseTaxonomy } = await import("@/lib/ai/taxonomy/enterprise");
  const { DICTIONARY, LIBRARIES } = await import("../lib/ai/taxonomy/enterprise-fixture");
  const taxonomy = buildEnterpriseTaxonomy(LIBRARIES, DICTIONARY);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ enterprise: taxonomy }))));
  h.probeNano.mockResolvedValue({ state: "available" });
  render(<AiBench />);
  expect(await screen.findByText(/enterprise fields in 4 entities/)).toBeInTheDocument();
  expect(await screen.findByText(/enterprise matching on/)).toBeInTheDocument();
  const file = new File([JSON.stringify([{ entity: "Customer Profile", said: "email address", expect: ["Email Address"], type: "string" }])], "eval.json", { type: "application/json" });
  fireEvent.change(screen.getByLabelText("Enterprise eval (JSON)"), { target: { files: [file] } });
  expect(await screen.findByText("1 cases loaded.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Score" }));
  expect(screen.getByTestId("enterprise-metrics")).toHaveTextContent("Field right 100%");
});

it("keeps the playground working when the enterprise model cannot be loaded", async () => {
  h.probeNano.mockResolvedValue({ state: "available" });
  render(<AiBench />);
  expect(await screen.findByText(/has no enterprise model/)).toBeInTheDocument();
  expect(await screen.findByText("On-device (Chrome)")).toBeInTheDocument();
  await say("add amount");
  await waitFor(() => expect(within(screen.getByTestId("draft-table")).getByText("amount")).toBeInTheDocument());
});
