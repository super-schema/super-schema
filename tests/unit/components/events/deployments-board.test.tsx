// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const getWorkspace = vi.hoisted(() => vi.fn());
const getPromotion = vi.hoisted(() => vi.fn());
const compare = vi.hoisted(() => vi.fn());
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-deployment-actions", () => ({
  getEventDeploymentWorkspaceAction: getWorkspace, getEventRunPromotionAction: getPromotion, compareEventEnvironmentsAction: compare,
  refreshEventDeploymentReceiptAction: vi.fn(async () => ({ success: true, data: {} })),
}));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions", () => ({ stopWaitingEventDeliveryAction: vi.fn(async () => ({ success: true })) }));
vi.mock("@/features/events/event-page/deployments-board/PromotionDialog", () => ({
  PromotionDialog: (p: { card: { key: string }; target: string; targetLiveLabel?: string; onPromoted: () => void; onClose: () => void }) => (
    <div data-testid="promotion-dialog">{p.card.key} → {p.target} (live {p.targetLiveLabel ?? "none"})<button onClick={p.onPromoted}>done</button></div>
  ),
}));

import { collisionDetection, DeploymentsBoard, dropTarget, laneTone } from "@/features/events/event-page/deployments-board/DeploymentsBoard";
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

const mergedReceipt = { state: "merged", prNumber: 1, url: "https://example.com/pr/1", mergedAt: "2026-12-01T10:00:00Z", checks: { passed: 0, failed: 0, pending: 0, overall: "passed" }, mergeableState: "clean" };
const merged = run({ id: "m", artifactVersion: 1, artifactVersionLabel: "1.0.0_snapshot", environment: "dev", receipt: mergedReceipt });
const open = run({ id: "o", artifactVersion: 2, artifactVersionLabel: "1.1.0_snapshot", environment: "dev", receipt: { state: "open", prNumber: 9, url: "https://example.com/pr/9", checks: { passed: 2, failed: 0, pending: 1, overall: "pending" }, mergeableState: "unknown" } });
const deadEnd = run({ id: "d", artifactVersion: 3, artifactVersionLabel: "1.2.0_snapshot", environment: "dev", receipt: { state: "open", prNumber: 5, url: "https://example.com/pr/5", customBaseBranch: "mine", checks: { passed: 0, failed: 0, pending: 0, overall: "passed" } } });

const load = (runs: unknown[]) => getWorkspace.mockResolvedValue({ success: true, data: workspace(runs) });
const renderBoard = () => render(<DeploymentsBoard eventId="e1" productId="p1" eventName="OrderPlaced" />);

beforeEach(() => { getWorkspace.mockReset(); getPromotion.mockReset(); getPromotion.mockResolvedValue({ success: true, data: null }); compare.mockReset(); });
// dnd-kit swallows clicks on document for 50 ms after a drag ends; a test that ends mid-window would eat the next test's first click.
afterEach(async () => { cleanup(); vi.useRealTimers(); await new Promise((resolve) => setTimeout(resolve, 60)); });

it("renders one column per environment with its cards and chips", async () => {
  load([merged, open]);
  renderBoard();
  const dev = await screen.findByTestId("board-column-dev");
  expect(within(dev).getByText("main")).toBeTruthy();
  expect(within(dev).getByLabelText("2 versions").textContent).toBe("2");
  expect(within(screen.getByTestId("board-column-staging")).getByLabelText("0 versions").textContent).toBe("0");
  const card = within(dev).getByTestId("board-card-1-dev");
  expect(card.textContent).toContain("1.0.0_snapshot");
  expect(within(card).getByTestId("status-chip").textContent).toBe("Live");
  expect(card.textContent).toContain("merged");
  expect(card.textContent).toContain("jsen");
  const openCard = within(dev).getByTestId("board-card-2-dev");
  expect(openCard.textContent).toContain("2/3 checks");
  expect(within(openCard).getByRole("link", { name: "#9" }).getAttribute("href")).toBe("https://example.com/pr/9");
});

it("each environment is a colour-coded lane: blue first, green last, amber between", async () => {
  expect([0, 1, 2].map((i) => laneTone(i, 3))).toEqual(["blue", "amber", "green"]);
  expect([0, 1, 2, 3].map((i) => laneTone(i, 4))).toEqual(["blue", "amber", "purple", "green"]);
  expect([0, 1].map((i) => laneTone(i, 2))).toEqual(["blue", "green"]);
  load([merged]);
  renderBoard();
  expect((await screen.findByTestId("board-column-dev")).getAttribute("data-lane-tone")).toBe("blue");
  // The fixture's path is dev → staging, so staging is the last lane.
  expect(screen.getByTestId("board-column-staging").getAttribute("data-lane-tone")).toBe("green");
});

it("an empty lane says it has no versions", async () => {
  load([merged]);
  renderBoard();
  expect(within(await screen.findByTestId("board-column-staging")).getByText("No versions yet")).toBeTruthy();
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

it("a pointer drag released over empty space opens no dialog", async () => {
  load([merged]);
  renderBoard();
  const card = await screen.findByTestId("board-card-1-dev");
  fireEvent.pointerDown(card, { clientX: 10, clientY: 10, button: 0, isPrimary: true, pointerId: 1 });
  fireEvent.pointerMove(document, { clientX: 400, clientY: 400, isPrimary: true, pointerId: 1 });
  await waitFor(() => expect(screen.getByTestId("board-column-staging").getAttribute("data-droppable")).toBe("true"));
  fireEvent.pointerUp(document, { clientX: 400, clientY: 400, isPrimary: true, pointerId: 1 });
  await waitFor(() => expect(screen.getByTestId("board-column-staging").getAttribute("data-droppable")).toBe("false"));
  expect(screen.queryByTestId("promotion-dialog")).toBeNull();
});

it("pointer collisions need the pointer on a column; keyboard drags take the nearest enabled one", () => {
  const rect = (left: number, top: number) => ({ left, top, right: left + 100, bottom: top + 100, width: 100, height: 100 });
  const staging = { id: "column:staging", rect: { current: rect(200, 0) }, data: { current: {} }, disabled: false, node: { current: null } };
  const base = { active: { id: "1:dev" }, collisionRect: rect(0, 0), droppableRects: new Map([["column:staging", rect(200, 0)]]), droppableContainers: [staging] } as never;
  // Released on empty space, away from the card and the column: nothing to drop on.
  expect(collisionDetection({ ...(base as object), collisionRect: rect(0, 300), pointerCoordinates: { x: 10, y: 350 } } as never)).toEqual([]);
  expect(collisionDetection({ ...(base as object), pointerCoordinates: { x: 250, y: 50 } } as never).map((c) => c.id)).toEqual(["column:staging"]);
  expect(collisionDetection({ ...(base as object), pointerCoordinates: null } as never).map((c) => c.id)).toEqual(["column:staging"]);
});

it("shows delivered, not merged, for a registry delivery, and GitHub's merge time for a merged PR", async () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const day = 86400000;
  const registry = run({ id: "g", artifactVersion: 4, artifactVersionLabel: "1.3.0", environment: "dev", method: "registry", createdAt: ago(2 * day), receipt: { outcome: "registered" } });
  const mergedLater = run({ id: "m2", artifactVersion: 5, artifactVersionLabel: "1.4.0", environment: "dev", createdAt: ago(5 * day), receipt: { ...mergedReceipt, mergedAt: ago(day) } });
  const noMergedAt = run({ id: "m3", artifactVersion: 6, artifactVersionLabel: "1.5.0", environment: "dev", createdAt: ago(3 * day) });
  load([registry, mergedLater, noMergedAt]);
  renderBoard();
  const text = async (id: string) => (await screen.findByTestId(id)).textContent ?? "";
  expect(await text("board-card-4-dev")).toContain("delivered 2d ago · jsen");
  expect(await text("board-card-4-dev")).not.toContain("merged");
  expect(await text("board-card-5-dev")).toContain("merged 1d ago · jsen");
  expect(await text("board-card-6-dev")).toContain("delivered 3d ago · jsen");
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

it("clicking a card opens its drawer with every run", async () => {
  const older = run({ id: "o1", artifactVersion: 1, artifactVersionLabel: "1.0.0_snapshot", environment: "dev", createdAt: "2026-11-30T10:00:00Z", prState: "closed", receipt: { state: "closed", prNumber: 4, url: "https://example.com/pr/4" } });
  getPromotion.mockImplementation(async (_e: string, _p: string, runId: string) => ({ success: true, data: runId === "m" ? { sourceEnvironment: "dev", sourceRunIds: [], selectedCommits: ["abcdef1234567"], skippedPaths: [], hotPatches: [] } : null }));
  load([older, merged]);
  renderBoard();
  fireEvent.click(await screen.findByTestId("board-card-1-dev"));
  const drawer = await screen.findByTestId("card-drawer");
  const rows = within(drawer).getAllByTestId(/^drawer-run-/).map((r) => r.getAttribute("data-testid"));
  expect(rows).toEqual(["drawer-run-m", "drawer-run-o1"]);
  expect(within(drawer).getByRole("link", { name: "#4" }).getAttribute("href")).toBe("https://example.com/pr/4");
  await waitFor(() => expect(within(drawer).getByText("abcdef1")).toBeTruthy());
});

it("the drawer offers Stop waiting only to a viewer who can run deployments", async () => {
  const waiting = run({ id: "w", artifactVersion: 2, artifactVersionLabel: "1.1.0_snapshot", environment: "dev", prState: "open", receipt: { state: "open", prNumber: 9, url: "https://example.com/pr/9" } });
  load([waiting]);
  const first = renderBoard();
  fireEvent.click(await screen.findByTestId("board-card-2-dev"));
  const drawer = await screen.findByTestId("card-drawer");
  expect(within(drawer).getByRole("button", { name: "Stop waiting" })).toBeTruthy();
  expect(within(drawer).getByRole("button", { name: "Refresh" })).toBeTruthy();
  first.unmount();
  cleanup();
  getWorkspace.mockResolvedValue({ success: true, data: { ...(workspace([waiting]) as object), canRun: false } });
  renderBoard();
  fireEvent.click(await screen.findByTestId("board-card-2-dev"));
  const readOnly = await screen.findByTestId("card-drawer");
  expect(within(readOnly).queryByRole("button", { name: "Stop waiting" })).toBeNull();
  expect(within(readOnly).getByRole("button", { name: "Refresh" })).toBeTruthy();
});

it("compare lists the versions one environment lacks, matched by version not label", async () => {
  const onStaging = run({ id: "s", artifactVersion: 1, artifactVersionLabel: "1.0.0", environment: "staging" });
  // Same version (sequence 1), labelled as the snapshot on dev and as the release on staging: listed on neither side.
  const onDev = run({ id: "d1", artifactVersion: 1, artifactVersionLabel: "1.0.0_snapshot", environment: "dev" });
  const onlyDev = run({ id: "d2", artifactVersion: 2, artifactVersionLabel: "1.1.0", environment: "dev" });
  compare.mockResolvedValue({ success: true, data: { a: "1.0.0", b: "1.0.0", files: [] } });
  load([onStaging, onDev, onlyDev]);
  renderBoard();
  fireEvent.click(await screen.findByRole("button", { name: "Compare environments" }));
  const dialog = await screen.findByTestId("compare-environments");
  // Defaults to the last two columns: dev (A) against staging (B).
  expect(within(dialog).getByTestId("compare-only-a").textContent).toContain("1.1.0");
  expect(within(dialog).getByTestId("compare-only-a").textContent).not.toContain("1.0.0");
  expect(within(dialog).getByTestId("compare-only-b").textContent).not.toContain("1.0.0");
  expect(compare).toHaveBeenCalledWith("e1", "p1", { workflowId: "w1", a: "dev", b: "staging" });
});

it("compare shows the file diff between the newest versions", async () => {
  compare.mockResolvedValue({ success: true, data: { a: "1.1.0", b: "1.0.0", files: [{ path: "payload.avsc", a: "alpha-new\n", b: "alpha-old\n" }, { path: "gone.txt", a: null, b: "bye\n" }] } });
  load([merged]);
  renderBoard();
  fireEvent.click(await screen.findByRole("button", { name: "Compare environments" }));
  const dialog = await screen.findByTestId("compare-environments");
  await waitFor(() => expect(within(dialog).getByText("payload.avsc")).toBeTruthy());
  expect(within(dialog).getByText("gone.txt")).toBeTruthy();
  await waitFor(() => expect(dialog.textContent).toContain("alpha-new"));
  expect(dialog.textContent).toContain("alpha-old");
});

it("compare asks for two different environments when both selects match", async () => {
  compare.mockResolvedValue({ success: true, data: { a: null, b: null, files: [] } });
  load([merged]);
  renderBoard();
  fireEvent.click(await screen.findByRole("button", { name: "Compare environments" }));
  const dialog = await screen.findByTestId("compare-environments");
  fireEvent.change(within(dialog).getAllByRole("combobox")[0], { target: { value: "staging" } });
  expect(within(dialog).getByText("Choose two different environments.")).toBeTruthy();
  expect(within(dialog).queryByTestId("compare-only-a")).toBeNull();
});
