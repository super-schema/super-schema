// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { BenchReport } from "@/lib/ai/bench/types";
import { BENCH_STRATEGIES } from "@/lib/ai/pipeline/strategy";

const h = vi.hoisted(() => ({ probeNano: vi.fn(), createNanoEngine: vi.fn(), startNanoDownload: vi.fn(), runBench: vi.fn() }));
vi.mock("@/lib/ai/engine/nano", () => ({ probeNano: h.probeNano, createNanoEngine: h.createNanoEngine, startNanoDownload: h.startNanoDownload }));
vi.mock("@/lib/ai/bench/run", () => ({ runBench: h.runBench }));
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
