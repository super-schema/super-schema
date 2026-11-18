// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { renderBuilder } from "./builder-harness";
import type { BuilderOptions } from "@/features/events/builder/EventBuilder";

// cmdk measures and scrolls its active entry; jsdom does neither.
globalThis.ResizeObserver ??= class { observe() { /* no layout */ } unobserve() { /* no layout */ } disconnect() { /* no layout */ } } as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= vi.fn();
afterEach(cleanup);

const options: BuilderOptions = { entityOptions: [], libraryTraits: [], eventAuthoring: { servers: false, channels: false } };

describe("tenant-controlled event editors", () => {
  it.each(["servers", "channels"] as const)("blocks the %s editor on a direct link and keeps the stored document", (section) => {
    const { probe } = renderBuilder({ options, section });
    const before = JSON.stringify(probe.draft.doc);
    expect(screen.getByTestId(`outline-${section}`)).toBeDisabled();
    expect(screen.getByTestId("section-disabled")).toHaveTextContent("Editing is disabled for this tenant");
    expect(screen.queryByTestId(`section-${section}`)).toBeNull();
    fireEvent.click(screen.getByTestId(`outline-${section}`));
    expect(JSON.stringify(probe.draft.doc)).toBe(before);
    expect(probe.draft.dirty).toBe(false);
  });
  it("allows server editing independently", () => {
    renderBuilder({ options: { ...options, eventAuthoring: { servers: true, channels: false } }, section: "servers" });
    expect(screen.getByTestId("outline-servers")).toBeEnabled();
    expect(screen.getByTestId("outline-channels")).toBeDisabled();
    expect(screen.getByTestId("section-servers")).toBeInTheDocument();
  });
  it("allows channel editing independently", () => {
    renderBuilder({ options: { ...options, eventAuthoring: { servers: false, channels: true } }, section: "channels" });
    expect(screen.getByTestId("outline-servers")).toBeDisabled();
    expect(screen.getByTestId("outline-channels")).toBeEnabled();
    expect(screen.getByTestId("section-channels")).toBeInTheDocument();
  });
  it("does not offer disabled sections or their items in quick navigation", () => {
    renderBuilder({ options });
    fireEvent.click(screen.getByTestId("jump-open"));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByText("Servers")).toBeNull();
    expect(within(dialog).queryByText("Channels")).toBeNull();
    expect(within(dialog).getByText("Metadata")).toBeInTheDocument();
  });
  it("uses tenant tooltips on disabled server and channel entries", () => {
    renderBuilder({ options: { ...options, eventAuthoring: { servers: false, channels: false, serversTooltip: "Assigned during deployment", channelsTooltip: "Managed by the platform" } } });
    expect(screen.getByTestId("outline-servers")).toHaveAttribute("title", "Assigned during deployment");
    expect(screen.getByTestId("outline-channels")).toHaveAttribute("title", "Managed by the platform");
  });
});
