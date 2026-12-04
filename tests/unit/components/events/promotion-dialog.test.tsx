// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BoardCard } from "@/lib/deployments/promotion-board";
import type { WorkflowView } from "@/lib/deployments/contracts";

const actions = vi.hoisted(() => ({
  listEventPromotionSourcesAction: vi.fn(),
  previewEventPromotionAction: vi.fn(),
  confirmEventPromotionAction: vi.fn(),
  previewEventDeploymentAction: vi.fn(),
  executeEventDeploymentAction: vi.fn(),
}));
const promoteEventAction = vi.hoisted(() => vi.fn());
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-deployment-actions", () => actions);
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions", () => ({ promoteEventAction }));
vi.mock("@/components/custom/deployments/DeliveryParts", () => ({ DeliveryPlanPreview: () => <div data-testid="plan-preview" /> }));
vi.mock("@/components/custom/deployments/FileDiffTable", () => ({ MAX_DIFF_ROWS: 2000, FileDiffTable: ({ path }: { path: string }) => <div data-testid="hot-diff">{path}</div> }));

import { PromotionDialog } from "@/features/events/event-page/deployments-board/PromotionDialog";

const commit = (sha: string, message: string) => ({ sha, message, author: "ada", date: "2026-12-01T10:00:00Z", prNumber: 7, files: 2 });
const sources = (over: object = {}) => ({ sourceEnvironment: "dev", targetEnvironment: "staging", releaseLabel: "1.2.0", commits: [commit("a1", "first change"), commit("b2", "second change")], ...over });
const run = { id: "r1", method: "git", planHash: "sha256:" + "a".repeat(64), environment: "staging" };
const plan = (promotion: object = {}) => ({ promotion: { sourceEnvironment: "dev", sourceRunIds: [], selectedCommits: ["a1", "b2"], skippedPaths: [], hotPatches: [], ...promotion } });
const card = (label = "1.2.0_snapshot") => ({ key: "3:dev", environment: "dev", sequence: 3, label, run: { method: "git" }, status: "merged", live: true, deadEnd: false, promotable: { ok: true }, next: null }) as unknown as BoardCard;
const workflow = { id: "w1", settings: {}, connectionId: "c1", format: "asyncapi" } as unknown as WorkflowView;
const props = (over: object = {}) => ({ eventId: "e1", productId: "p1", card: card(), target: "staging", workflow, onClose: vi.fn(), onPromoted: vi.fn(), ...over });

beforeEach(() => {
  Object.values(actions).forEach((m) => m.mockReset());
  promoteEventAction.mockReset();
  actions.listEventPromotionSourcesAction.mockResolvedValue({ success: true, data: sources() });
  actions.previewEventPromotionAction.mockResolvedValue({ success: true, data: { run, plan: plan() } });
  actions.confirmEventPromotionAction.mockResolvedValue({ success: true, data: { ...run, status: "QUEUED" } });
});
afterEach(cleanup);

it("lists the source commits ticked and warns when one is unticked", async () => {
  render(<PromotionDialog {...props()} />);
  const first = await screen.findByLabelText(/first change/);
  expect((first as HTMLInputElement).checked).toBe(true);
  expect((screen.getByLabelText(/second change/) as HTMLInputElement).checked).toBe(true);
  expect(screen.queryByText("Staging will get a combination that was never on dev.")).toBeNull();
  fireEvent.click(first);
  expect(screen.getByText("Staging will get a combination that was never on dev.")).toBeTruthy();
});

it("shows the release callout on the first promotion", async () => {
  actions.listEventPromotionSourcesAction.mockResolvedValue({ success: true, data: sources({ releasedFrom: "1.2.0_snapshot" }) });
  render(<PromotionDialog {...props()} />);
  expect(await screen.findByText("Releases 1.2.0_snapshot as 1.2.0.")).toBeTruthy();
});

it("skips step 1 for a single commit", async () => {
  actions.listEventPromotionSourcesAction.mockResolvedValue({ success: true, data: sources({ commits: [commit("a1", "only change")] }) });
  render(<PromotionDialog {...props()} />);
  expect(await screen.findByTestId("plan-preview")).toBeTruthy();
  expect(actions.previewEventPromotionAction).toHaveBeenCalledWith("e1", "p1", expect.objectContaining({ selectedCommits: ["a1"], environment: "staging", version: 3, workflowId: "w1" }));
  expect(screen.getByRole("button", { name: "Open PR to staging" })).toBeTruthy();
});

it("keeps Open PR disabled until hot patches are acknowledged", async () => {
  actions.previewEventPromotionAction.mockResolvedValue({ success: true, data: { run, plan: plan({ skippedPaths: ["docs/x.md"], hotPatches: [{ path: "events/a.yaml", before: "x: 1\n", promoted: "x: 2\n" }] }) } });
  const p = props({ targetLiveLabel: "1.1.0" });
  render(<PromotionDialog {...p} />);
  fireEvent.click(await screen.findByRole("button", { name: "Review PR" }));
  expect(await screen.findByText("staging changed these files since 1.1.0; this PR replaces them")).toBeTruthy();
  expect(screen.getByTestId("hot-diff").textContent).toBe("events/a.yaml");
  expect(screen.getByText("docs/x.md")).toBeTruthy();
  const open = screen.getByRole("button", { name: "Open PR to staging" }) as HTMLButtonElement;
  expect(open.disabled).toBe(true);
  fireEvent.click(screen.getByLabelText("Replace these changes"));
  expect(open.disabled).toBe(false);
  fireEvent.click(open);
  await waitFor(() => expect(p.onPromoted).toHaveBeenCalled());
  expect(actions.confirmEventPromotionAction).toHaveBeenCalledWith("e1", "p1", { runId: "r1", planHash: run.planHash, acknowledgeOverwrites: true });
  expect(p.onClose).toHaveBeenCalled();
});

it("shows the DRAFT_NOT_SAVED message and stays open", async () => {
  actions.listEventPromotionSourcesAction.mockResolvedValue({ success: true, data: sources({ commits: [commit("a1", "only")] }) });
  actions.confirmEventPromotionAction.mockResolvedValue({ error: "Save the draft first (DRAFT_NOT_SAVED)." });
  const p = props();
  render(<PromotionDialog {...p} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open PR to staging" }));
  expect((await screen.findByRole("alert")).textContent).toContain("DRAFT_NOT_SAVED");
  expect(p.onClose).not.toHaveBeenCalled();
  expect(p.onPromoted).not.toHaveBeenCalled();
});

it("lists the newest commit first while previewing in source order", async () => {
  render(<PromotionDialog {...props()} />);
  await screen.findByLabelText(/first change/);
  expect(screen.getAllByRole("checkbox")[0]).toBe(screen.getByLabelText(/second change/));
  fireEvent.click(screen.getByRole("button", { name: "Review PR" }));
  await screen.findByTestId("plan-preview");
  expect(actions.previewEventPromotionAction).toHaveBeenCalledWith("e1", "p1", expect.objectContaining({ selectedCommits: ["a1", "b2"] }));
});

it("confirms once when Open PR is double-clicked", async () => {
  actions.listEventPromotionSourcesAction.mockResolvedValue({ success: true, data: sources({ commits: [commit("a1", "only")] }) });
  actions.confirmEventPromotionAction.mockReturnValue(new Promise(() => {}));
  render(<PromotionDialog {...props()} />);
  const open = await screen.findByRole("button", { name: "Open PR to staging" });
  fireEvent.click(open);
  fireEvent.click(open);
  expect(actions.confirmEventPromotionAction).toHaveBeenCalledTimes(1);
});

it("says nothing is written until confirming only for Git; a first registry promotion releases now", async () => {
  const git = render(<PromotionDialog {...props()} />);
  await screen.findByLabelText(/first change/);
  expect(screen.getByTestId("promotion-dialog").textContent).toContain("Nothing is written until you confirm.");
  git.unmount();
  render(<PromotionDialog {...props({ card: { ...card(), run: { method: "registry" } } })} />);
  const text = (await screen.findByTestId("promotion-dialog")).textContent;
  expect(text).toContain("Releasing writes the release now; delivery waits for your confirmation.");
  expect(text).not.toContain("Nothing is written until you confirm.");
});

it("registry: releases, previews, then delivers", async () => {
  const reg = { ...run, method: "registry" };
  promoteEventAction.mockResolvedValue({ success: true, data: { label: "1.2.0" } });
  actions.previewEventDeploymentAction.mockResolvedValue({ success: true, data: { run: reg, plan: {} } });
  actions.executeEventDeploymentAction.mockResolvedValue({ success: true, data: { ...reg, status: "SUCCEEDED" } });
  const p = props({ card: { ...card(), run: { method: "registry" } } });
  render(<PromotionDialog {...p} />);
  fireEvent.click(await screen.findByRole("button", { name: "Release 1.2.0_snapshot as 1.2.0" }));
  expect(await screen.findByTestId("plan-preview")).toBeTruthy();
  expect(promoteEventAction).toHaveBeenCalledWith("e1", "p1");
  expect(actions.previewEventDeploymentAction).toHaveBeenCalledWith("e1", "p1", expect.objectContaining({ version: 3, environment: "staging", workflowId: "w1", connectionId: "c1" }));
  fireEvent.click(screen.getByRole("button", { name: "Deliver to staging" }));
  await waitFor(() => expect(p.onPromoted).toHaveBeenCalled());
  expect(actions.executeEventDeploymentAction).toHaveBeenCalledWith("e1", "p1", { runId: "r1", planHash: run.planHash });
  expect(p.onClose).toHaveBeenCalled();
  expect(actions.listEventPromotionSourcesAction).not.toHaveBeenCalled();
});
