// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
const h = vi.hoisted(() => ({ probeNano: vi.fn(), startNanoDownload: vi.fn() }));
vi.mock("@/lib/ai/engine/nano", () => h);
import { NanoStatusPanel } from "@/components/custom/admin/NanoStatusPanel";
beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);
const cases: Array<[unknown, string]> = [
  [{ state: "available" }, "This browser: on-device AI ready"],
  [{ state: "downloading", progress: 0.426 }, "Downloading on-device model… 43%"],
  [{ state: "unavailable", reason: "unsupported-browser" }, "Needs Chrome's on-device AI (Chrome 148 or later on desktop)"],
  [{ state: "unavailable", reason: "device-ineligible" }, "This device can't run Chrome's on-device AI (needs 22 GB free disk and a GPU with more than 4 GB, or 16 GB RAM)"],
];
it.each(cases)("renders %j", async (status, copy) => {
  h.probeNano.mockResolvedValue(status);
  render(<NanoStatusPanel />);
  expect(await screen.findByTestId("nano-status")).toHaveTextContent(copy);
});
it("downloads on click and shows progress", async () => {
  h.probeNano.mockResolvedValue({ state: "downloadable" });
  let report: (f: number) => void = () => {};
  let finish: (s: unknown) => void = () => {};
  h.startNanoDownload.mockImplementation((cb: (f: number) => void) => { report = cb; return new Promise((r) => { finish = r; }); });
  render(<NanoStatusPanel />);
  fireEvent.click(await screen.findByTestId("nano-download"));
  expect(h.startNanoDownload).toHaveBeenCalledTimes(1);
  act(() => report(0.5));
  expect(screen.getByTestId("nano-progress")).toHaveTextContent("Downloading on-device model… 50%");
  await act(async () => finish({ state: "available" }));
  expect(screen.getByTestId("nano-status")).toHaveTextContent("This browser: on-device AI ready");
});
