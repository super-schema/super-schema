// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
const h = vi.hoisted(() => ({ save: vi.fn(), refresh: vi.fn(), toast: vi.fn(), invalidate: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("sonner", () => ({ toast: { success: h.toast } }));
vi.mock("@/hooks/useDomainsTree", () => ({ useInvalidateDomainsTree: () => h.invalidate }));
vi.mock("@/app/(dashboard)/admin/tenant/events/actions", () => ({ saveEventAuthoringAction: h.save }));
import { TenantEventSettings } from "@/components/custom/admin/TenantEventSettings";
afterEach(cleanup);
beforeEach(() => vi.resetAllMocks());
const initial = { servers: false, channels: false };

describe("TenantEventSettings", () => {
  it("saves API availability, custom tooltips and the schema prefix together", async () => {
    h.save.mockImplementation(async (input) => ({ success: true, data: input }));
    render(<TenantEventSettings initial={initial} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "APIs" }));
    fireEvent.change(screen.getByLabelText("Servers tooltip"), { target: { value: "Deployment managed" } });
    fireEvent.change(screen.getByLabelText("Channels tooltip"), { target: { value: "Platform topics" } });
    fireEvent.change(screen.getByLabelText("Schema base path"), { target: { value: "https://registry.example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Save event settings" }));
    await waitFor(() => expect(h.save).toHaveBeenCalledWith({ servers: false, channels: false, apis: true, serversTooltip: "Deployment managed", channelsTooltip: "Platform topics", schemaBasePath: "https://registry.example.com" }));
    await waitFor(() => expect(h.invalidate).toHaveBeenCalledOnce());
  });
  it("saves an independent switch and refreshes only after success", async () => {
    h.save.mockResolvedValue({ success: true, data: { servers: true, channels: false } });
    render(<TenantEventSettings initial={initial} />);
    expect(screen.getByRole("button", { name: "Save event settings" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Servers" }));
    fireEvent.click(screen.getByRole("button", { name: "Save event settings" }));
    await waitFor(() => expect(h.refresh).toHaveBeenCalledOnce());
    expect(h.save).toHaveBeenCalledWith({ servers: true, channels: false });
    expect(screen.getByRole("checkbox", { name: "Channels" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Save event settings" })).toBeDisabled();
  });
  it("preserves the unsaved choices when saving fails", async () => {
    h.save.mockResolvedValue({ error: "Could not save" });
    render(<TenantEventSettings initial={initial} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Channels" }));
    fireEvent.click(screen.getByRole("button", { name: "Save event settings" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save");
    expect(screen.getByRole("checkbox", { name: "Channels" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Save event settings" })).toBeEnabled();
    expect(h.refresh).not.toHaveBeenCalled();
  });
  it("restores the save action after a network error", async () => {
    h.save.mockRejectedValue(new Error("network"));
    render(<TenantEventSettings initial={initial} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Channels" }));
    fireEvent.click(screen.getByRole("button", { name: "Save event settings" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save event settings");
    expect(screen.getByRole("button", { name: "Save event settings" })).toBeEnabled();
  });
});
