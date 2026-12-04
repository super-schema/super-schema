// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  refresh: vi.fn(), push: vi.fn(), invalidate: vi.fn(), toastSuccess: vi.fn(),
  update: vi.fn(), rename: vi.fn(), remove: vi.fn(), preview: vi.fn(),
  previewPublish: vi.fn(), publish: vi.fn(), prepare: vi.fn(), confirm: vi.fn(), listVersions: vi.fn(), readVersion: vi.fn(), listUsages: vi.fn(), status: vi.fn(), stopWaiting: vi.fn(),
}));
// The Publish tab lazy-loads EventDeployments, whose server actions pull in next-auth (unresolvable here); it has its own tests.
vi.mock("@/features/events/event-page/EventDeployments", () => ({ EventDeployments: () => <div data-testid="event-deployments" /> }));
vi.mock("@/features/events/event-page/deployments-board/DeploymentsBoard", () => ({ DeploymentsBoard: () => <div data-testid="deployments-board" /> }));
vi.mock("@/features/events/preview-requests", () => ({ requestEventPreview: h.preview }));
vi.mock("next/navigation", () => {
  const router = { refresh: h.refresh, push: h.push };
  return { useRouter: () => router };
});
vi.mock("sonner", () => ({ toast: { success: h.toastSuccess, error: vi.fn(), message: vi.fn() } }));
vi.mock("@/hooks/useDomainsTree", () => ({ useInvalidateDomainsTree: () => h.invalidate }));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions", () => ({
  updateEventDocumentAction: h.update, renameEventAction: h.rename, deleteEventAction: h.remove, previewEventDocumentAction: h.preview,
  previewEventPublishAction: h.previewPublish, publishAndDeployEventAction: h.publish, prepareEventPublishAction: h.prepare, confirmEventPublishAction: h.confirm, listEventVersionsAction: h.listVersions, readEventVersionAction: h.readVersion,
  getEventPublishStatusAction: h.status, stopWaitingEventDeliveryAction: h.stopWaiting,
}));
vi.mock("@/app/(dashboard)/schemas/usage-actions", () => ({ listUsagesAction: h.listUsages }));
vi.mock("@/features/events/event-specs/AsyncApiPreview", () => ({ AsyncApiPreview: () => <div data-testid="asyncapi-preview" /> }));

import { EventPage } from "@/features/events/event-page/EventPage";
import type { EventPageData } from "@/features/events/event-page/load-event-page";
import { assetHref } from "@/lib/navigation/asset-href";
import type { EventPublishAnalysis } from "@/lib/events/publish-plan";
import { ENTITY_OPTIONS, makeEvent } from "./builder-harness";
import { answerConfirm, findConfirm } from "../../../helpers/confirm-dialog";

// The dialog's bump control and the "+ Add" chooser measure and scroll; jsdom does neither.
globalThis.ResizeObserver ??= class { observe() { /* no layout */ } unobserve() { /* no layout */ } disconnect() { /* no layout */ } } as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => undefined;

const LIST_HREF = assetHref({ kind: "events", domainSlug: "payments", productSlug: "checkout" });
const EVENT_URL = assetHref({ kind: "event", slug: "orders", domainSlug: "payments", productSlug: "checkout" });

function pageData(over: Partial<EventPageData> = {}): EventPageData {
  return {
    event: makeEvent(), productId: "p1", domainId: "d1", tenantSlug: "acme", domainSlug: "payments", productSlug: "checkout", entityOptions: ENTITY_OPTIONS, libraryTraits: [],
    crumbs: [{ label: "Domains", href: "/schemas" }, { label: "Events", href: LIST_HREF }, { label: "orders" }],
    listHref: LIST_HREF, initialTab: "design", initialSection: "metadata", initialItem: null, initialVersion: null, ...over,
  };
}
const renderPage = (over: Partial<EventPageData> = {}) => render(<EventPage data={pageData(over)} />);
const published = (label: string, hasUnpublishedChanges = false) => ({ ...makeEvent(), latestVersionLabel: label, hasUnpublishedChanges });

const field = (testId: string) => screen.getByTestId(testId) as HTMLInputElement;
const button = (testId: string) => screen.getByTestId(testId) as HTMLButtonElement;
/** Delete lives in the "More actions" menu: open it, then choose Delete. */
const deleteEvent = () => {
  fireEvent.click(screen.getByTestId("event-actions"));
  fireEvent.click(screen.getByTestId("event-delete"));
};
const confirmDelete = async (confirmed = true) => {
  deleteEvent();
  await answerConfirm(confirmed);
};
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const openTab = (name: string) => fireEvent.click(screen.getByRole("tab", { name }));
const search = () => window.location.search;
const publishButton = () => button("event-publish");

const FIRST: EventPublishAnalysis = {
  isFirstPublish: true, latestLabel: null, openSnapshotLabel: null, suggestedBump: null, candidateLabels: null, initialLabel: "1.0", reasons: [], blockers: [],
  warnings: [], compatibility: null, payloadCompatibility: [],
};
const REPUBLISH: EventPublishAnalysis = {
  isFirstPublish: false, latestLabel: "1.0", openSnapshotLabel: null, suggestedBump: "MINOR", candidateLabels: { MAJOR: "2.0", MINOR: "1.1", PATCH: "1.0.1" },
  initialLabel: "1.0", reasons: ['Message "refund" added'], blockers: [],
  warnings: [], compatibility: null, payloadCompatibility: [],
};
const BREAKING: EventPublishAnalysis = { ...REPUBLISH, suggestedBump: "MAJOR", reasons: ["payload now references OrderCancelled instead of OrderCreated"] };
/** The change summary (the dialog also has the delivery's PR title input). */
const summaryBox = (dialog: HTMLElement) => dialog.querySelector("textarea") as HTMLTextAreaElement;
/** What publish = deploy answers: the version and its queued delivery. */
const delivered = (version: unknown) => ({ version, run: null, deliveryError: null });
/** A prepared (not yet delivered) delivery of `label`: what step 1 of a reviewed publish answers. */
const RUN = { id: "run-1", workflowId: "w1", method: "registry", format: "asyncapi", artifactVersion: 2, environment: "development", status: "PREVIEWED", createdAt: "2026-12-01T10:00:00.000Z", attemptCount: 0, error: null, receipt: null, planHash: `sha256:${"a".repeat(64)}`, expiresAt: "2026-12-01T10:30:00.000Z" };
const PLAN = { bundle: { format: "asyncapi", version: 2, versionLabel: "1.1.0_snapshot", contentHash: "sha256:b" }, connectionConfig: { url: "https://registry.example.com" }, validation: ["Schema is valid"], settings: { title: "Publish orders" } };
const prepared = (label: string, over: Record<string, unknown> = {}) => ({ version: null, label, preview: { run: RUN, plan: PLAN }, deliveryError: null, ...over });
/** The header's publish state of a draft with changes and a default workflow that has nothing on its first environment yet. */
const STATUS = {
  workflow: { id: "w1", name: "Dev registry", environment: "development" }, setupHref: "/schemas/payments/checkout?tab=workflows",
  nextLabel: "1.0.0", hasChanges: true, latestOnFirst: false, firstLabel: null, pending: null,
  environments: [{ environment: "development", label: null, source: null, via: null, prNumber: null, at: null, first: true, production: false }],
};
const SUMMARY = { id: "v1", major: 1, minor: 1, label: "1.1", sequence: 2, changeKind: "MINOR", changeSummary: null, publishedByName: "Ada", publishedAt: "2026-10-16T10:00:00.000Z" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.update.mockResolvedValue({ success: true, data: makeEvent() });
  h.rename.mockResolvedValue({ success: true, data: makeEvent() });
  h.remove.mockResolvedValue({ success: true, data: { id: "ev1" } });
  h.preview.mockResolvedValue({ success: true, data: { document: null, json: null, yaml: null, diagnostics: [] } });
  h.previewPublish.mockResolvedValue({ success: true, data: FIRST });
  h.publish.mockResolvedValue({ success: true, data: delivered({ ...SUMMARY, label: "1.0", sequence: 1, changeKind: "INITIAL" }) });
  h.prepare.mockResolvedValue({ success: true, data: prepared("1.0") });
  h.confirm.mockResolvedValue({ success: true, data: { ...RUN, status: "QUEUED" } });
  h.listVersions.mockResolvedValue({ success: true, data: [] });
  h.readVersion.mockImplementation(async (_e: string, _p: string, label: string) => ({ success: true, data: { yaml: `info:\n  version: ${label}\n`, json: `{"info":{"version":"${label}"}}` } }));
  h.listUsages.mockResolvedValue({ success: true, data: { rows: [], truncated: false } });
  h.status.mockResolvedValue({ success: true, data: STATUS });
  h.stopWaiting.mockResolvedValue({ success: true, data: undefined });
  window.history.replaceState(null, "", EVENT_URL);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("EventPage: the Publish button", () => {
  const enabled = () => waitFor(() => expect(publishButton().disabled).toBe(false));

  it("sits in the header next to Code and the more-actions menu", async () => {
    renderPage();
    await enabled();
    const header = publishButton().closest("div")!; // the toolbar: the split button's own wrapper is a span
    expect(within(header).getByTestId("event-code-toggle")).toBeDefined();
    expect(within(header).getByTestId("event-actions")).toBeDefined();
  });

  it("asks the server for the publish state and names the version publishing produces and where it goes", async () => {
    renderPage();
    await enabled();
    expect(h.status).toHaveBeenCalledWith("ev1", "p1");
    expect(publishButton().textContent).toContain("Publish 1.0.0");
    expect(publishButton().textContent).toContain("not on development yet");
  });

  it("is disabled while there are unsaved changes, says to save first, and is enabled again once saved", async () => {
    renderPage();
    await enabled();
    type(field("metadata-title"), "Orders v2");
    expect(publishButton().disabled).toBe(true);
    expect(publishButton().textContent).toContain("save first");
    fireEvent.click(button("builder-save"));
    await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
    await enabled();
    expect(h.status).toHaveBeenCalledTimes(2); // asked again after the save
  });

  it("keeps the newest publish state when an older request answers last", async () => {
    // Seen end to end: the refresh asked right after "Review delivery" answered after the one asked once the delivery was confirmed, the
    // header went back to "Publish 1.0.1 · development has 1.0.0" and, with nothing pending, never asked again.
    const STALE = { ...STATUS, nextLabel: "1.0.1", hasChanges: false, latestOnFirst: false, firstLabel: "1.0.0" };
    const FRESH = { ...STATUS, nextLabel: "1.0.2", hasChanges: false, latestOnFirst: true, firstLabel: "1.0.1" };
    renderPage();
    await enabled();
    const older = deferred<unknown>();
    const newer = deferred<unknown>();
    h.status.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    type(field("metadata-title"), "Orders v2");
    fireEvent.click(button("builder-save"));
    await waitFor(() => expect(h.status).toHaveBeenCalledTimes(2));
    type(field("metadata-title"), "Orders v3");
    fireEvent.click(button("builder-save"));
    await waitFor(() => expect(h.status).toHaveBeenCalledTimes(3));
    await act(async () => { newer.resolve({ success: true, data: FRESH }); });
    await waitFor(() => expect(publishButton().textContent).toContain("development has 1.0.1"));
    await act(async () => { older.resolve({ success: true, data: STALE }); });
    expect(publishButton().textContent).toContain("Up to date");
    expect(publishButton().textContent).toContain("development has 1.0.1");
  });

  it("is disabled while a save is in flight, and says it is saving (not to save)", async () => {
    const saving = deferred<unknown>();
    h.update.mockReturnValue(saving.promise);
    renderPage();
    await enabled();
    type(field("metadata-title"), "Orders v2");
    fireEvent.click(button("builder-save"));
    await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
    expect(publishButton().disabled).toBe(true);
    expect(publishButton().textContent).toContain("saving…");
    await act(async () => { saving.resolve({ success: true, data: makeEvent() }); });
    await enabled();
  });

  it("is disabled while the draft has problems, and says so (not to save: it cannot be saved)", async () => {
    renderPage();
    await enabled();
    type(field("metadata-title"), "");
    expect(screen.getByTestId("outline-problems-metadata")).toBeDefined();
    expect(publishButton().disabled).toBe(true);
    expect(publishButton().textContent).toMatch(/\d+ problems?/);
    type(field("metadata-title"), "Fixed");
    expect(publishButton().textContent).toContain("save first");
  });

  it("does nothing when pressed while disabled", async () => {
    renderPage();
    await enabled();
    type(field("metadata-title"), "Orders v2");
    fireEvent.click(publishButton());
    expect(h.previewPublish).not.toHaveBeenCalled();
    expect(screen.queryByTestId("confirm-publish")).toBeNull();
  });

  it("says when the publish state could not be loaded, and loads it again on retry", async () => {
    h.status.mockRejectedValueOnce(new Error("network down"));
    renderPage();
    const retry = await screen.findByRole("button", { name: /Retry/ });
    expect(retry.textContent).toContain("couldn't load publish status");
    fireEvent.click(retry);
    await enabled();
    expect(h.status).toHaveBeenCalledTimes(2);
  });

  it("links to the workflow setup when the product has no default workflow", async () => {
    h.status.mockResolvedValue({ success: true, data: { ...STATUS, workflow: null, environments: [] } });
    renderPage();
    const link = await screen.findByRole("link", { name: /Set up deployment/ });
    expect(link.getAttribute("href")).toBe("/schemas/payments/checkout?tab=workflows");
  });

  it("re-delivers the latest version without the dialog when nothing changed but it is not on the first environment", async () => {
    h.status.mockResolvedValue({ success: true, data: { ...STATUS, hasChanges: false, nextLabel: "1.0.0" } });
    h.publish.mockResolvedValue({ success: true, data: { version: null, run: { id: "r1" }, deliveryError: null } });
    renderPage({ event: published("1.0") });
    await enabled();
    fireEvent.click(publishButton());
    await waitFor(() => expect(h.publish).toHaveBeenCalledWith("ev1", "p1", {}));
    expect(h.previewPublish).not.toHaveBeenCalled();
  });
});

describe("EventPage: the Publish dialog", () => {
  const open = async () => {
    await waitFor(() => expect(publishButton().disabled).toBe(false));
    fireEvent.click(publishButton());
    return screen.findByRole("dialog");
  };

  it("asks the server what a publish would do, for this event and product, and offers the first version", async () => {
    renderPage();
    const dialog = await open();
    await within(dialog).findByTestId("confirm-publish");
    expect(h.previewPublish).toHaveBeenCalledTimes(1);
    expect(h.previewPublish).toHaveBeenCalledWith("ev1", "p1");
    expect(within(dialog).getByRole("heading", { name: "Publish Orders" })).toBeDefined();
    expect(within(dialog).getByText(/First publish of/).textContent).toContain("v1.0");
    expect(button("confirm-publish").textContent).toContain("Review delivery · v1.0");
    expect(button("confirm-publish").disabled).toBe(false);
  });

  it("lists the blockers, once each, and cannot be confirmed", async () => {
    h.previewPublish.mockResolvedValue({
      success: true,
      data: {
        ...FIRST,
        blockers: [
          { kind: "UNPUBLISHED_PIN", message: "OrderCreated has no published version pinned", pointer: "/messages/0/payload" },
          { kind: "UNRESOLVED_REFERENCE", message: "OrderCreated has no published version pinned", pointer: "/components/messages/order-created/payload" },
          { kind: "VALIDATION_ERROR", message: "OrderCreated has no published version pinned", pointer: "/channels/orders/messages/order-created/payload" },
          { kind: "MISSING_ENTITY", message: '"ver-9" is not a published version of OrderCancelled', pointer: "/messages/1/headers" },
        ],
      },
    });
    renderPage();
    const dialog = await open();
    await within(dialog).findByText("Cannot publish yet");
    const items = within(within(dialog).getByRole("alert")).getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual(["OrderCreated has no published version pinned", '"ver-9" is not a published version of OrderCancelled']);
    // Neutral: no pointer is shown as a path in either document.
    expect(dialog.textContent).not.toContain("/messages/0/payload");
    expect(dialog.textContent).not.toContain("/components/messages");
    expect(button("confirm-publish").disabled).toBe(true);
  });

  it("shows the server's reason when the preview cannot be loaded", async () => {
    h.previewPublish.mockResolvedValue({ success: false, error: 'Event "ev1" not found', code: "NOT_FOUND" });
    renderPage();
    const dialog = await open();
    expect((await within(dialog).findByRole("alert")).textContent).toBe('Event "ev1" not found');
    expect(screen.queryByTestId("confirm-publish")).toBeNull();
  });

  it("publishes the first version with the change summary the user typed", async () => {
    renderPage();
    const dialog = await open();
    await within(dialog).findByTestId("confirm-publish");
    fireEvent.change(summaryBox(dialog), { target: { value: "  First cut  " } });
    fireEvent.click(button("confirm-publish"));
    await waitFor(() => expect(h.prepare).toHaveBeenCalledTimes(1));
    expect(h.prepare).toHaveBeenCalledWith("ev1", "p1", { bump: undefined, changeSummary: "First cut", title: undefined });
  });

  it("publishes a republish with the suggested bump, and a raised one when the user raises it", async () => {
    h.previewPublish.mockResolvedValue({ success: true, data: REPUBLISH });
    h.prepare.mockResolvedValue({ success: true, data: prepared("1.1") });
    renderPage({ event: published("1.0", true) });
    let dialog = await open();
    await within(dialog).findByTestId("confirm-publish");
    expect(button("confirm-publish").textContent).toContain("Review delivery · v1.1");
    fireEvent.click(button("confirm-publish"));
    await waitFor(() => expect(h.prepare).toHaveBeenCalledTimes(1));
    expect(h.prepare).toHaveBeenLastCalledWith("ev1", "p1", { bump: "MINOR", changeSummary: undefined, title: undefined });

    h.prepare.mockResolvedValue({ success: false, error: "stop here", code: "CONFLICT" });
    dialog = await open();
    await waitFor(() => expect(button("confirm-publish").textContent).toContain("Review delivery · v1.1"));
    fireEvent.click(button("bump-major"));
    expect(button("confirm-publish").textContent).toContain("Review delivery · v2.0");
    fireEvent.change(summaryBox(dialog), { target: { value: "Breaking on purpose" } });
    fireEvent.click(button("confirm-publish"));
    await waitFor(() => expect(h.prepare).toHaveBeenCalledTimes(2));
    expect(h.prepare).toHaveBeenLastCalledWith("ev1", "p1", { bump: "MAJOR", changeSummary: "Breaking on purpose", title: undefined });
  });

  it("will not let a breaking change go out as a minor", async () => {
    h.previewPublish.mockResolvedValue({ success: true, data: BREAKING });
    renderPage({ event: published("1.0", true) });
    const dialog = await open();
    await within(dialog).findByTestId("confirm-publish");
    expect(button("bump-minor").disabled).toBe(true);
    expect(button("bump-major").getAttribute("aria-checked")).toBe("true");
    expect(button("confirm-publish").textContent).toContain("Review delivery · v2.0");
  });

  it("closes, toasts, and refreshes the page data after a successful publish", async () => {
    h.previewPublish.mockResolvedValue({ success: true, data: REPUBLISH });
    h.prepare.mockResolvedValue({ success: true, data: prepared("1.1") });
    renderPage({ event: published("1.0", true) });
    await open();
    await screen.findByTestId("confirm-publish");
    fireEvent.click(button("confirm-publish"));
    // Step 2: the prepared delivery, reviewed before anything is delivered.
    await screen.findByTestId("publish-review");
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.toastSuccess).not.toHaveBeenCalled();
    fireEvent.click(button("publish-deliver"));
    await waitFor(() => expect(h.confirm).toHaveBeenCalledWith("ev1", "p1", { runId: "run-1", planHash: RUN.planHash }));
    await waitFor(() => expect(h.toastSuccess).toHaveBeenCalledWith("Publishing Orders v1.1 to development"));
    expect(h.refresh).toHaveBeenCalledTimes(2); // the version was cut (step 1), then delivered (step 2)
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the dialog open and shows the error when the publish fails, so the user can try again", async () => {
    h.prepare.mockResolvedValue({ success: false, error: "The event changed while publishing.", code: "CONFLICT", suggestedFix: "Reload the event and publish again." });
    renderPage();
    const dialog = await open();
    await within(dialog).findByTestId("confirm-publish");
    fireEvent.click(button("confirm-publish"));
    expect((await within(dialog).findByText(/The event changed while publishing\./)).textContent).toContain("Reload the event and publish again.");
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(button("confirm-publish").disabled).toBe(false);
    expect(h.toastSuccess).not.toHaveBeenCalled();
    expect(h.refresh).not.toHaveBeenCalled();
    // A second try goes through.
    h.prepare.mockResolvedValue({ success: true, data: prepared("1.0") });
    fireEvent.click(button("confirm-publish"));
    await screen.findByTestId("publish-review");
    expect(h.prepare).toHaveBeenCalledTimes(2);
  });

  it("shows a refused publish's message when the plan is blocked at the server too", async () => {
    h.prepare.mockResolvedValue({ success: false, error: "OrderCreated has no published version pinned", code: "PUBLISH_BLOCKED", details: { blockers: [] } });
    renderPage();
    const dialog = await open();
    await within(dialog).findByTestId("confirm-publish");
    fireEvent.click(button("confirm-publish"));
    expect((await within(dialog).findByText("OrderCreated has no published version pinned")).textContent).toBe("OrderCreated has no published version pinned");
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(within(dialog).queryByTestId("publish-error-blockers")).toBeNull(); // nothing to list: just the message
  });

  it("lists every blocker of a publish refused at the server (a race), a message that came from several places once", async () => {
    h.prepare.mockResolvedValue({
      success: false, error: "Order has no published version pinned; Shipment has no published version pinned", code: "PUBLISH_BLOCKED",
      suggestedFix: "Resolve every blocker, then publish again.",
      details: {
        blockers: [
          { kind: "UNPUBLISHED_PIN", message: "Order has no published version pinned", pointer: "/messages/0/payload" },
          { kind: "UNRESOLVED_REFERENCE", message: "Order has no published version pinned", pointer: "/components/messages/m/payload" },
          { kind: "UNPUBLISHED_PIN", message: "Shipment has no published version pinned", pointer: "/messages/1/payload" },
        ],
      },
    });
    renderPage();
    const dialog = await open();
    await within(dialog).findByTestId("confirm-publish");
    fireEvent.click(button("confirm-publish"));
    const list = await within(dialog).findByTestId("publish-error-blockers");
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Order has no published version pinned", "Shipment has no published version pinned",
    ]);
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(button("confirm-publish").disabled).toBe(false);
    // The next attempt starts clean.
    h.prepare.mockResolvedValue({ success: true, data: prepared("1.0") });
    fireEvent.click(button("confirm-publish"));
    await screen.findByTestId("publish-review");
  });

  it("shows only the message for a refusal of another code, even if its details carry blockers", async () => {
    h.prepare.mockResolvedValue({
      success: false, error: "The event changed while publishing.", code: "CONFLICT", suggestedFix: "Reload the event and publish again.",
      details: { blockers: [{ kind: "VALIDATION_ERROR", message: "must not be listed" }] },
    });
    renderPage();
    const dialog = await open();
    await within(dialog).findByTestId("confirm-publish");
    fireEvent.click(button("confirm-publish"));
    expect((await within(dialog).findByText(/The event changed while publishing\./)).textContent).toContain("Reload the event and publish again.");
    expect(within(dialog).queryByTestId("publish-error-blockers")).toBeNull();
    expect(within(dialog).queryByText("must not be listed")).toBeNull();
  });
});

describe("EventPage: the Publish dialog reviews the delivery before it goes out", () => {
  const open = async () => {
    await waitFor(() => expect(publishButton().disabled).toBe(false));
    fireEvent.click(publishButton());
    return screen.findByRole("dialog");
  };
  const GIT_PLAN = {
    ...PLAN, connectionConfig: { url: "https://github.com/acme/schemas", baseBranch: "dev" }, branch: "superschema/orders-1.1.0", baseSha: "abc123",
    files: [{ path: "orders/asyncapi.yaml", content: "asyncapi: 3.0.0\n" }], fileChanges: [{ path: "orders/asyncapi.yaml", status: "modified", before: "asyncapi: 2.6.0\n" }],
  };

  it("a Git workflow: Review PR shows the PR's files, and the button opens the PR", async () => {
    h.status.mockResolvedValue({ success: true, data: { ...STATUS, workflow: { ...STATUS.workflow, method: "git" } } });
    h.prepare.mockResolvedValue({ success: true, data: prepared("1.0", { preview: { run: { ...RUN, method: "git" }, plan: GIT_PLAN } }) });
    renderPage();
    const dialog = await open();
    expect((await within(dialog).findByTestId("confirm-publish")).textContent).toContain("Review PR · v1.0");
    fireEvent.click(button("confirm-publish"));
    await within(dialog).findByTestId("git-pr-preview");
    expect(dialog.dataset.step).toBe("review");
    expect(within(dialog).getByRole("heading").textContent).toBe("Review PR · Orders v1.0");
    expect(within(dialog).getByTestId("git-preview-new")).toBeDefined();
    expect(button("publish-deliver").textContent).toContain("Open PR");
  });

  it("with an open PR and Add a commit chosen, the review names the PR and the button adds the commit to it", async () => {
    h.status.mockResolvedValue({ success: true, data: { ...STATUS, workflow: { ...STATUS.workflow, method: "git" }, pending: { stage: "pr", runId: "r0", label: "1.0.0", prNumber: 16, prUrl: "https://github.com/acme/schemas/pull/16" } } });
    h.prepare.mockResolvedValue({ success: true, data: prepared("1.0", { preview: { run: { ...RUN, method: "git" }, plan: { ...GIT_PLAN, pullRequest: { number: 16, headSha: "def456" } } } }) });
    renderPage();
    const dialog = await open();
    fireEvent.click(await within(dialog).findByTestId("confirm-publish"));
    await waitFor(() => expect(h.prepare).toHaveBeenCalledWith("ev1", "p1", expect.objectContaining({ pullRequest: "append" })));
    expect((await within(dialog).findByTestId("git-preview-append")).textContent).toContain("Commit to PR #16");
    expect(button("publish-deliver").textContent).toContain("Add commit to PR #16");
  });

  it("Cancel on the review delivers nothing", async () => {
    renderPage();
    const dialog = await open();
    fireEvent.click(await within(dialog).findByTestId("confirm-publish"));
    fireEvent.click(await within(dialog).findByTestId("publish-review-close"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(h.confirm).not.toHaveBeenCalled();
  });

  it("a delivery that could not be prepared says why, with no deliver button", async () => {
    h.prepare.mockResolvedValue({ success: true, data: prepared("1.0", { preview: null, deliveryError: "Rename this event before deploying" }) });
    renderPage();
    const dialog = await open();
    fireEvent.click(await within(dialog).findByTestId("confirm-publish"));
    expect((await within(dialog).findByTestId("publish-review-error")).textContent).toBe("Rename this event before deploying");
    expect(within(dialog).queryByTestId("publish-deliver")).toBeNull();
  });

  it("a refused delivery keeps the review open with the reason, so it can be tried again", async () => {
    h.confirm.mockResolvedValueOnce({ success: false, error: "This preview expired; create a new validated preview", code: "DELIVERY_FAILED" });
    renderPage();
    const dialog = await open();
    fireEvent.click(await within(dialog).findByTestId("confirm-publish"));
    fireEvent.click(await within(dialog).findByTestId("publish-deliver"));
    expect((await within(dialog).findByTestId("publish-deliver-error")).textContent).toContain("This preview expired");
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(h.toastSuccess).not.toHaveBeenCalled();
  });
});

describe("EventPage: after a publish", () => {
  it("shows Unpublished changes until the first environment has the latest version", async () => {
    renderPage({ event: published("1.0", true) });
    expect(await screen.findByTestId("event-unpublished")).toBeDefined();
    cleanup();
    h.status.mockResolvedValue({ success: true, data: { ...STATUS, hasChanges: false, latestOnFirst: true, firstLabel: "1.0.0" } });
    renderPage({ event: published("1.0", false) });
    await waitFor(() => expect(publishButton().textContent).toContain("Up to date"));
    expect(screen.queryByTestId("event-unpublished")).toBeNull();
  });

  it("reloads the Versions list when a publish from the header changes the latest version", async () => {
    h.previewPublish.mockResolvedValue({ success: true, data: REPUBLISH });
    h.prepare.mockResolvedValue({ success: true, data: prepared("1.1") });
    h.listVersions.mockResolvedValue({ success: true, data: [{ ...SUMMARY, label: "1.0", sequence: 1, changeKind: "INITIAL" }] });
    const { rerender } = renderPage({ event: published("1.0", true), initialTab: "versions" });
    await screen.findByTestId("event-version-list");
    expect(h.listVersions).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(publishButton().disabled).toBe(false));
    fireEvent.click(publishButton());
    fireEvent.click(await screen.findByTestId("confirm-publish"));
    fireEvent.click(await screen.findByTestId("publish-deliver"));
    await waitFor(() => expect(h.confirm).toHaveBeenCalled());
    await waitFor(() => expect(h.refresh).toHaveBeenCalled());
    h.listVersions.mockResolvedValue({ success: true, data: [SUMMARY, { ...SUMMARY, label: "1.0", sequence: 1, changeKind: "INITIAL" }] });
    rerender(<EventPage data={pageData({ event: published("1.1", false), initialTab: "versions" })} />);
    await waitFor(() => expect(within(screen.getByTestId("event-version-list")).getAllByRole("listitem")).toHaveLength(2));
    expect(h.listVersions).toHaveBeenCalledTimes(2);
  });
});

describe("EventPage: delete confirmation", () => {
  it("says only the draft goes for an event that was never published", async () => {
    renderPage();
    deleteEvent();
    expect(await findConfirm()).toEqual({ title: 'Delete event "Orders"?', description: "Its draft is removed with it." });
    await answerConfirm(false);
  });

  it("says the published versions go too once the event has one", async () => {
    renderPage({ event: published("1.0") });
    deleteEvent();
    expect(await findConfirm()).toEqual({ title: 'Delete event "Orders"?', description: "Its draft and its published versions are removed with it." });
    await answerConfirm(false);
  });

  it("shows the IN_USE refusal of an event other events reference, and stays on the page", async () => {
    h.remove.mockResolvedValue({ success: false, error: 'Event "orders" is referenced by "billing".', code: "IN_USE", suggestedFix: "Remove those references first." });
    renderPage({ event: published("1.0") });
    await confirmDelete();
    const error = await screen.findByTestId("event-delete-error");
    expect(error.textContent).toContain('Event "orders" is referenced by "billing".');
    expect(h.push).not.toHaveBeenCalled();
  });
});

describe("EventPage: the seven tabs", () => {
  it("has Design, Alerts, Docs, Versions, Publish, Deployments and Used by, in that order", () => {
    renderPage();
    // The Alerts tab carries its count after the label.
    expect(screen.getAllByRole("tab").map((t) => t.textContent?.replace(/\d.*$/, ""))).toEqual(["Design", "Alerts", "Docs", "Versions", "Publish", "Deployments", "Used by"]);
  });

  it("links every tab to its panel", () => {
    renderPage();
    for (const [name, panel] of [["Design", "event-panel-design"], [/^Alerts/, "event-panel-alerts"], ["Docs", "event-panel-docs"], ["Versions", "event-panel-versions"], ["Publish", "event-panel-publish"], ["Deployments", "event-panel-deployments"], ["Used by", "event-panel-used-by"]] as const) {
      const tab = screen.getByRole("tab", { name });
      const el = screen.getByTestId(panel);
      expect(tab.getAttribute("aria-controls")).toBe(el.id);
      expect(el.getAttribute("role")).toBe("tabpanel");
      expect(el.getAttribute("aria-labelledby")).toBe(tab.id);
    }
  });

  it("cycles through all seven with the arrow keys, wraps, and jumps with Home and End", async () => {
    renderPage();
    const tab = (name: string) => screen.getByRole("tab", { name: name === "Alerts" ? /^Alerts/ : name });
    const selected = () => within(screen.getByRole("tablist", { name: /sections$/ })).getAllByRole("tab").filter((t) => t.getAttribute("aria-selected") === "true").map((t) => t.textContent?.replace(/\d.*$/, ""));
    // Focuses the tab and presses the key; the tabs list moves focus and selection once the key press has been handled.
    const press = async (from: string, key: string, expected: string) => {
      act(() => tab(from).focus());
      fireEvent.keyDown(tab(from), { key });
      await waitFor(() => expect(selected()).toEqual([expected]));
    };
    await press("Design", "ArrowRight", "Alerts");
    await press("Alerts", "ArrowRight", "Docs");
    await press("Docs", "ArrowRight", "Versions");
    expect(document.activeElement).toBe(tab("Versions"));
    await press("Versions", "ArrowRight", "Publish");
    await press("Publish", "ArrowRight", "Deployments");
    await press("Deployments", "ArrowRight", "Used by");
    await press("Used by", "ArrowRight", "Design");
    await press("Design", "ArrowLeft", "Used by");
    await press("Used by", "Home", "Design");
    await press("Design", "End", "Used by");
    fireEvent.keyDown(tab("Used by"), { key: "a" });
    expect(selected()).toEqual(["Used by"]);
  });

  it("shows the promotion board under Deployments, and the publish workflows under Publish", async () => {
    renderPage();
    openTab("Deployments");
    expect(search()).toBe("?tab=deployments");
    const panel = within(screen.getByTestId("event-panel-deployments"));
    expect(await panel.findByTestId("deployments-board")).toBeDefined();
    expect(panel.queryByTestId("event-deployments")).toBeNull();
    openTab("Publish");
    expect(await within(screen.getByTestId("event-panel-publish")).findByTestId("event-deployments")).toBeDefined();
    expect(within(screen.getByTestId("event-panel-deployments")).queryByTestId("deployments-board")).toBeNull();
  });

  it("keeps the builder mounted behind Versions and Used by: an unsaved edit survives the trip", async () => {
    renderPage();
    const title = field("metadata-title");
    type(title, "Orders v2");
    openTab("Versions");
    await screen.findByTestId("event-versions");
    openTab("Used by");
    expect(screen.getByTestId("metadata-title")).toBe(title);
    openTab("Design");
    expect(field("metadata-title").value).toBe("Orders v2");
    expect(button("builder-save").disabled).toBe(false);
  });
});

describe("EventPage: the Versions tab", () => {
  const V11 = { ...SUMMARY, changeSummary: "Added refunds" };
  const V10 = { ...SUMMARY, id: "v0", label: "1.0", minor: 0, sequence: 1, changeKind: "INITIAL" };

  it("loads the versions when the tab opens (not before), and writes ?tab=versions", async () => {
    h.listVersions.mockResolvedValue({ success: true, data: [V11, V10] });
    renderPage({ event: published("1.1") });
    expect(h.listVersions).not.toHaveBeenCalled();
    openTab("Versions");
    expect(search()).toBe("?tab=versions");
    await screen.findByTestId("event-version-list");
    expect(h.listVersions).toHaveBeenCalledWith("ev1", "p1");
    expect(within(screen.getByTestId("event-version-list")).getAllByRole("listitem").map((li) => /v\d+\.\d+/.exec(li.textContent ?? "")?.[0])).toEqual(["v1.1", "v1.0"]);
  });

  it("View shows the stored code of that version and writes ?version= next to ?tab=", async () => {
    h.listVersions.mockResolvedValue({ success: true, data: [V11, V10] });
    renderPage({ event: published("1.1") });
    openTab("Versions");
    fireEvent.click(await screen.findByRole("button", { name: "View v1.0" }));
    await waitFor(() => expect((screen.getByTestId("event-version-code-text") as HTMLTextAreaElement).value).toContain("version: 1.0"));
    expect(h.readVersion).toHaveBeenCalledWith("ev1", "p1", "1.0");
    expect(search()).toBe("?tab=versions&version=1.0");
    fireEvent.click(screen.getByRole("button", { name: "View v1.1" }));
    await waitFor(() => expect((screen.getByTestId("event-version-code-text") as HTMLTextAreaElement).value).toContain("version: 1.1"));
    expect(search()).toBe("?tab=versions&version=1.1");
  });

  it("drops ?version= when another tab shows and brings the selected version back with the tab", async () => {
    h.listVersions.mockResolvedValue({ success: true, data: [V11, V10] });
    renderPage({ event: published("1.1") });
    openTab("Versions");
    fireEvent.click(await screen.findByRole("button", { name: "View v1.1" }));
    await waitFor(() => expect(search()).toBe("?tab=versions&version=1.1"));
    openTab("Design");
    expect(search()).toBe("");
    openTab("Versions");
    expect(search()).toBe("?tab=versions&version=1.1");
    await waitFor(() => expect((screen.getByTestId("event-version-code-text") as HTMLTextAreaElement).value).toContain("version: 1.1"));
  });

  it("opens straight on the version named by the page data (?tab=versions&version=1.0)", async () => {
    window.history.replaceState(null, "", `${EVENT_URL}?tab=versions&version=1.0`);
    h.listVersions.mockResolvedValue({ success: true, data: [V11, V10] });
    renderPage({ event: published("1.1"), initialTab: "versions", initialVersion: "1.0" });
    await waitFor(() => expect((screen.getByTestId("event-version-code-text") as HTMLTextAreaElement).value).toContain("version: 1.0"));
    expect(search()).toBe("?tab=versions&version=1.0");
  });

  it("keeps the list when a version cannot be loaded", async () => {
    h.listVersions.mockResolvedValue({ success: true, data: [V11, V10] });
    h.readVersion.mockResolvedValue({ success: false, error: "Stored document of version 1.1 is invalid", code: "DATA_CORRUPT" });
    renderPage({ event: published("1.1") });
    openTab("Versions");
    fireEvent.click(await screen.findByRole("button", { name: "View v1.1" }));
    expect((await screen.findByTestId("event-version-code-error")).textContent).toContain("Stored document of version 1.1 is invalid");
    expect(within(screen.getByTestId("event-version-list")).getAllByRole("listitem")).toHaveLength(2);
  });
});

describe("EventPage: the Used by tab", () => {
  it("looks up the event's referrers when the tab opens (not before) and writes ?tab=used-by", async () => {
    renderPage();
    expect(h.listUsages).not.toHaveBeenCalled();
    openTab("Used by");
    expect(search()).toBe("?tab=used-by");
    expect(await screen.findByText("No other event references this one.")).toBeDefined();
    expect(h.listUsages).toHaveBeenCalledTimes(1);
    expect(h.listUsages).toHaveBeenCalledWith({ kind: "event", eventId: "ev1" });
    expect(screen.getByTestId("used-by-panel").textContent).toContain("Used by");
  });

  it("lists the events that reference this one, and says when the list was cut", async () => {
    h.listUsages.mockResolvedValue({
      success: true,
      data: {
        rows: [{ id: "r1", fromKind: "EVENT_SPEC_VERSION", role: "CHANNEL", isDraft: false, target: "orders v1.0", label: "Event billing v1.2", href: "/schemas/payments/billing/events/ev9" }],
        truncated: true,
      },
    });
    renderPage({ initialTab: "used-by" });
    const link = await screen.findByRole("link", { name: "Event billing v1.2" });
    expect(link.getAttribute("href")).toBe("/schemas/payments/billing/events/ev9");
    // One row came back before the scan limit cut the list: the text counts what is shown, not the limit.
    expect(screen.getByText("Showing the first reference.")).toBeDefined();
  });

  it("shows the lookup's error and keeps the page usable", async () => {
    h.listUsages.mockResolvedValue({ success: false, error: "Could not load usages. Try again.", code: "DB_ERROR" });
    renderPage({ initialTab: "used-by" });
    const used = within(screen.getByTestId("event-panel-used-by"));
    expect((await used.findByRole("alert")).textContent).toBe("Could not load usages. Try again.");
    expect(publishButton().disabled).toBe(false);
  });
});
