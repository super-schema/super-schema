// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-deployment-actions", () => ({ saveCodegenPackageOverrideAction: h.save }));
import { CodegenPackagesPanel } from "@/components/custom/deployments/CodegenPackagesPanel";
import type { EventCodegenPackages } from "@/services/codegen-packages.service";

const pkg = (java: string, overridden = false) => ({ java: { value: java, overridden }, kotlin: { value: java, overridden: false }, csharp: { value: "Acme.X", overridden: false }, go: { value: "x", overridden: false }, php: { value: "Acme.X", overridden: false } });
const data: EventCodegenPackages = {
  payloadOwnerId: "order",
  owners: [
    { kind: "event", id: "event", name: "OrderPlaced", location: "Commerce / Checkout", canEdit: true, packages: pkg("com.acme.commerce.checkout.orderplaced") },
    { kind: "entity", id: "money", name: "Money", location: "Finance / Billing", canEdit: false, packages: pkg("com.legacy.money", true) },
  ],
};
beforeEach(() => { vi.clearAllMocks(); h.save.mockResolvedValue({ success: true, data: { saved: true } }); });
afterEach(cleanup);

it("lists each schema with its owner and package for the selected languages", () => {
  render(<CodegenPackagesPanel eventId="event" productId="checkout" data={data} languages={["java"]} onChanged={vi.fn()} />);
  const table = screen.getByRole("table", { name: "Packages of generated code" });
  const money = within(table).getByRole("row", { name: /Money/ });
  expect(money).toHaveTextContent("Finance / Billing");
  expect(money).toHaveTextContent("com.legacy.money");
  expect(within(money).getByText("Overridden")).toBeInTheDocument();
  expect(within(money).queryByRole("button", { name: /Override/ })).not.toBeInTheDocument();
  expect(within(table).queryByText("Acme.X")).not.toBeInTheDocument();
});

it("overrides a package for one schema and reloads", async () => {
  const onChanged = vi.fn();
  render(<CodegenPackagesPanel eventId="event" productId="checkout" data={data} languages={["java"]} onChanged={onChanged} />);
  fireEvent.click(screen.getByRole("button", { name: "Edit Java package of OrderPlaced" }));
  fireEvent.change(screen.getByLabelText("Java package of OrderPlaced"), { target: { value: "com.acme.orders" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(h.save).toHaveBeenCalledWith("event", "checkout", { subject: { kind: "event", id: "event" }, language: "java", packageName: "com.acme.orders" }));
  expect(onChanged).toHaveBeenCalled();
});

it("shows a save error", async () => {
  h.save.mockResolvedValue({ error: "Use a dotted package name like com.acme.events" });
  render(<CodegenPackagesPanel eventId="event" productId="checkout" data={data} languages={["java"]} onChanged={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Edit Java package of OrderPlaced" }));
  fireEvent.change(screen.getByLabelText("Java package of OrderPlaced"), { target: { value: "bad..x" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Use a dotted package name like com.acme.events");
});

it("explains when no selected generator uses packages", () => {
  render(<CodegenPackagesPanel eventId="event" productId="checkout" data={data} languages={[]} onChanged={vi.fn()} />);
  expect(screen.getByText(/None of the selected generators uses packages/)).toBeInTheDocument();
});
