// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const getWorkspace = vi.hoisted(() => vi.fn());
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-deployment-actions", () => ({ getEventDeploymentWorkspaceAction: getWorkspace }));
vi.mock("@/features/events/event-page/deployments-board/PromotionDialog", () => ({
  PromotionDialog: (p: { card: { key: string }; target: string; targetLiveLabel?: string; onPromoted: () => void; onClose: () => void }) => (
    <div data-testid="promotion-dialog">{p.card.key} → {p.target} (live {p.targetLiveLabel ?? "none"})<button onClick={p.onPromoted}>done</button></div>
  ),
}));

import { DeploymentsBoard, dropTarget } from "@/features/events/event-page/deployments-board/DeploymentsBoard";
import { buildPromotionBoard } from "@/lib/deployments/promotion-board";

const run = (over: Record<string, unknown>) => ({
  id: "r", workflowId: "w1", method: "git", status: "SUCCEEDED", planHash: "h", attemptCount: 1, error: null, createdAt: "2026-12-01T10:00:00Z",
  prState: null, actorName: "jsen", receipt: { state: "merged", prNumber: 1, url: "https://example.com/pr/1", checks: { passed: 0, failed: 0, pending: 0, overall: "passed" }, mergeableState: "clean" },
  ...over,
});
const workspace = (runs: unknown[]) => ({
  subjectKind: "event", subjectName: "OrderPlaced", canRun: true, canConfigure: false,
  environments: ["dev", "staging"], environmentDetails: [], recorded: [],
  pipelines: { w1: ["dev", "staging"] },
  gitDestinations: { w1: { dev: { url: "u", branch: "main", source: "environment-name" }, staging: { url: "u", branch: "release/staging", source: "environment-name" } } },
  connections: [{ id: "c1", active: true, method: "git", name: "repo", config: { url: "https://example.com/r" } }],
  workflows: [{ id: "w1", name: "Default", active: true, isDefault: true, connectionId: "c1", environment: "dev", format: "asyncapi", settings: {} }],
  formats: [{ key: "asyncapi", versions: [1, 2], versionLabels: {} }],
  runs,
}) as never;

const merged = run({ id: "m", artifactVersion: 1, artifactVersionLabel: "1.0.0_snapshot", environment: "dev" });
const open = run({ id: "o", artifactVersion: 2, artifactVersionLabel: "1.1.0_snapshot", environment: "dev", receipt: { state: "open", prNumber: 9, url: "https://example.com/pr/9", checks: { passed: 2, failed: 0, pending: 1, overall: "pending" }, mergeableState: "unknown" } });
const deadEnd = run({ id: "d", artifactVersion: 3, artifactVersionLabel: "1.2.0_snapshot", environment: "dev", receipt: { state: "open", prNumber: 5, url: "https://example.com/pr/5", customBaseBranch: "mine", checks: { passed: 0, failed: 0, pending: 0, overall: "passed" } } });

const load = (runs: unknown[]) => getWorkspace.mockResolvedValue({ success: true, data: workspace(runs) });
const renderBoard = () => render(<DeploymentsBoard eventId="e1" productId="p1" eventName="OrderPlaced" />);

beforeEach(() => { getWorkspace.mockReset(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("renders one column per environment with its cards and chips", async () => {
  load([merged, open]);
  renderBoard();
  const dev = await screen.findByTestId("board-column-dev");
  expect(within(dev).getByText("main")).toBeTruthy();
  expect(within(dev).getByText("2 versions")).toBeTruthy();
  expect(within(screen.getByTestId("board-column-staging")).getByText("0 versions")).toBeTruthy();
  const card = within(dev).getByTestId("board-card-1-dev");
  expect(card.textContent).toContain("1.0.0_snapshot");
  expect(within(card).getByTestId("status-chip").textContent).toBe("Live");
  expect(card.textContent).toContain("merged");
  expect(card.textContent).toContain("jsen");
  const openCard = within(dev).getByTestId("board-card-2-dev");
  expect(openCard.textContent).toContain("2/3 checks");
  expect(within(openCard).getByRole("link", { name: "#9" }).getAttribute("href")).toBe("https://example.com/pr/9");
});

it("Promote → on a merged dev card opens the dialog targeting staging", async () => {
  load([merged]);
  renderBoard();
  fireEvent.click(await screen.findByTestId("promote-1-dev"));
  expect((await screen.findByTestId("promotion-dialog")).textContent).toContain("1:dev → staging");
});

it("an open PR card has no Promote button and explains why", async () => {
  load([open]);
  renderBoard();
  const card = await screen.findByTestId("board-card-2-dev");
  expect(screen.queryByTestId("promote-2-dev")).toBeNull();
  expect(card.getAttribute("title")).toBe("PR not merged yet");
});

it("a dead-end card is grey and not draggable", async () => {
  load([deadEnd]);
  renderBoard();
  const card = await screen.findByTestId("board-card-3-dev");
  expect(within(card).getByTestId("status-chip").getAttribute("data-tone")).toBe("grey");
  expect(card.getAttribute("aria-disabled")).toBe("true");
  expect(screen.queryByTestId("promote-3-dev")).toBeNull();
});

it("keyboard drag of a promotable card onto the next column opens the dialog", async () => {
  load([merged]);
  renderBoard();
  const card = await screen.findByTestId("board-card-1-dev");
  card.focus();
  fireEvent.keyDown(card, { code: "Space", key: " " });
  await waitFor(() => expect(screen.getByTestId("board-column-staging").getAttribute("data-droppable")).toBe("true"));
  expect(screen.getByTestId("board-column-dev").getAttribute("data-droppable")).toBe("false");
  fireEvent.keyDown(document, { code: "ArrowRight", key: "ArrowRight" });
  fireEvent.keyDown(document, { code: "Space", key: " " });
  expect((await screen.findByTestId("promotion-dialog")).textContent).toContain("1:dev → staging");
});

it("dropTarget accepts only the dragged card's next column", () => {
  const board = buildPromotionBoard(workspace([merged, open]), "w1");
  expect(dropTarget(board, "1:dev", "column:staging")?.target).toBe("staging");
  expect(dropTarget(board, "1:dev", "column:dev")).toBeNull();
  expect(dropTarget(board, "2:dev", "column:staging")).toBeNull();
  expect(dropTarget(board, "1:dev", undefined)).toBeNull();
});

it("polls while a card is yellow and stops when none is", async () => {
  vi.useFakeTimers();
  load([open]);
  renderBoard();
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(getWorkspace).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(getWorkspace).toHaveBeenCalledTimes(2);
  load([merged]);
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  const calls = getWorkspace.mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
  expect(getWorkspace).toHaveBeenCalledTimes(calls);
});
