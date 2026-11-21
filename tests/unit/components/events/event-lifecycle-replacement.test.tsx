// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const actions = vi.hoisted(() => ({ setEventLifecycleAction: vi.fn(), listExternalEventCandidatesAction: vi.fn() }));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { EventLifecycleBanner, EventLifecycleControl } from "@/features/events/shared/EventLifecycle";

afterEach(cleanup);

const candidate = { eventId: "evt-2", eventName: "OrderPlacedV2", domainName: "Sales", productName: "Checkout", latestVersionId: "v", latestLabel: "1.0.0" };

describe("event lifecycle: the replacement event", () => {
  it("picks a replacement from the published events and sends it with the deprecation", async () => {
    actions.listExternalEventCandidatesAction.mockResolvedValue({ success: true, data: [candidate] });
    actions.setEventLifecycleAction.mockResolvedValue({ success: true, data: { status: "DEPRECATED" } });
    render(<EventLifecycleControl eventId="evt-1" productId="p1" status="ACTIVE" deprecation={null} />);
    fireEvent.click(screen.getByTestId("event-lifecycle"));
    await waitFor(() => expect(screen.getByRole("option", { name: "OrderPlacedV2 (Sales / Checkout)" })).toBeInTheDocument());
    expect(actions.listExternalEventCandidatesAction).toHaveBeenCalledWith("p1", "evt-1", undefined);
    fireEvent.change(screen.getByTestId("event-lifecycle-sunset"), { target: { value: "2027-03-31" } });
    fireEvent.change(screen.getByTestId("event-lifecycle-replacement-select"), { target: { value: "evt-2" } });
    fireEvent.click(screen.getByTestId("event-lifecycle-save"));
    await waitFor(() => expect(actions.setEventLifecycleAction).toHaveBeenCalledWith("evt-1", "p1", { status: "DEPRECATED", sunset: "2027-03-31", reason: "", replacementEventId: "evt-2" }));
  });

  it("keeps the current replacement selectable and can clear it", async () => {
    actions.listExternalEventCandidatesAction.mockResolvedValue({ success: true, data: [] });
    actions.setEventLifecycleAction.mockResolvedValue({ success: true, data: { status: "DEPRECATED" } });
    render(<EventLifecycleControl eventId="evt-1" productId="p1" status="DEPRECATED" deprecation={{ since: "2026-11-01", sunset: "2027-01-31", replacementEventId: "evt-9" }} replacementName="Legacy Feed" />);
    fireEvent.click(screen.getByTestId("event-lifecycle"));
    expect(screen.getByTestId("event-lifecycle-replacement-select")).toHaveValue("evt-9");
    expect(screen.getByRole("option", { name: "Legacy Feed" })).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("event-lifecycle-replacement-select"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("event-lifecycle-save"));
    await waitFor(() => expect(actions.setEventLifecycleAction).toHaveBeenCalledWith("evt-1", "p1", expect.objectContaining({ replacementEventId: null })));
  });

  it("links the replacement in the banner when the page resolved it", () => {
    render(<EventLifecycleBanner status="DEPRECATED" deprecation={{ since: "2026-11-01", sunset: "2027-01-31", replacementEventId: "evt-2" }} replacement={{ name: "OrderPlacedV2", href: "/schemas/sales/checkout/events/evt-2" }} />);
    expect(screen.getByTestId("event-lifecycle-replacement")).toHaveAttribute("href", "/schemas/sales/checkout/events/evt-2");
  });
});
