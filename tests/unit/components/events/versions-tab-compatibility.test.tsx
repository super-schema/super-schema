// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ list: vi.fn(), update: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions", () => ({
  listEventVersionsAction: h.list, readEventVersionAction: vi.fn(), promoteEventAction: vi.fn(), updateEventCompatibilityAction: h.update,
}));

import { VersionsTab } from "@/features/events/event-page/VersionsTab";
import type { CompatibilityMode } from "@/lib/compatibility/types";

function renderTab(compatibility?: { own: CompatibilityMode | null; effective: string }) {
  render(<VersionsTab eventId="ev1" productId="p1" latestLabel={null} version={null} onVersionChange={() => undefined} compatibility={compatibility} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.list.mockResolvedValue({ success: true, data: [] });
  h.update.mockResolvedValue({ success: true });
});
afterEach(cleanup);

describe("VersionsTab: event compatibility setting", () => {
  it("is hidden when the page passes no compatibility", () => {
    renderTab();
    expect(screen.queryByTestId("event-compatibility")).toBeNull();
  });

  it("saves the chosen mode through the event action", async () => {
    renderTab({ own: null, effective: "None set (advisory)" });
    fireEvent.change(screen.getByTestId("event-compatibility"), { target: { value: "FULL" } });
    fireEvent.click(screen.getByTestId("event-compatibility-save"));
    await waitFor(() => expect(h.update).toHaveBeenCalledWith("ev1", "p1", "FULL"));
  });

  it("sends null when the steward goes back to inherit", async () => {
    renderTab({ own: "BACKWARD", effective: "BACKWARD" });
    expect(screen.getByTestId("event-compatibility")).toHaveValue("BACKWARD");
    fireEvent.change(screen.getByTestId("event-compatibility"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("event-compatibility-save"));
    await waitFor(() => expect(h.update).toHaveBeenCalledWith("ev1", "p1", null));
  });

  it("shows the action's error", async () => {
    h.update.mockResolvedValue({ success: false, error: "Not allowed" });
    renderTab({ own: null, effective: "x" });
    fireEvent.change(screen.getByTestId("event-compatibility"), { target: { value: "NONE" } });
    fireEvent.click(screen.getByTestId("event-compatibility-save"));
    expect(await screen.findByText("Not allowed")).toBeInTheDocument();
  });
});
