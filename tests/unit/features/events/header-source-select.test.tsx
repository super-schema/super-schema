// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { HeaderSourceSelect } from "@/features/events/shared/HeaderSourceSelect";
import type { HeaderSource } from "@/lib/events/header-sources";

afterEach(() => cleanup());

const HINT = "default; the caller can override";
const FIELDS = ["/customer/id", "/orderId"];

function setup(value?: HeaderSource, extra: { disabled?: boolean; payloadFields?: string[] } = {}) {
  const onChange = vi.fn();
  const view = render(<HeaderSourceSelect header="tenant" value={value} payloadFields={extra.payloadFields ?? FIELDS} onChange={onChange} disabled={extra.disabled} />);
  return { onChange, ...view };
}
const kind = () => screen.getByLabelText("tenant source") as HTMLSelectElement;

describe("HeaderSourceSelect", () => {
  it("offers the five kinds by their labels", () => {
    setup();
    expect(Array.from(kind().options).map((o) => o.text)).toEqual(["Set by caller", "CloudEvents", "From payload", "Runtime supplier", "Fixed value"]);
    expect(kind().value).toBe("caller");
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
  });

  it.each<[string, HeaderSource]>([
    ["CloudEvents", { kind: "cloudevents", attribute: "id" }],
    ["From payload", { kind: "payload", pointer: "/orderId" }],
    ["Runtime supplier", { kind: "supplier", name: "tenantSupplier" }],
    ["Fixed value", { kind: "constant", value: "x" }],
  ])("shows the hint for %s", (_label, value) => {
    setup(value);
    expect(screen.getByText(HINT)).toBeInTheDocument();
  });

  it("emits the payload pointer once a field is chosen", () => {
    const { onChange } = setup();
    fireEvent.change(kind(), { target: { value: "payload" } });
    expect(onChange).not.toHaveBeenCalled(); // no field yet: nothing valid to store
    fireEvent.change(screen.getByLabelText("Payload field"), { target: { value: "/customer/id" } });
    expect(onChange).toHaveBeenCalledWith({ kind: "payload", pointer: "/customer/id" });
  });

  it("choosing Set by caller clears the source", () => {
    const { onChange } = setup({ kind: "constant", value: "x" });
    fireEvent.change(kind(), { target: { value: "caller" } });
    expect(onChange).toHaveBeenCalledWith(undefined);
  });

  it("emits a CloudEvents attribute, defaulting to the header's own name when it is one", () => {
    const onChange = vi.fn();
    render(<HeaderSourceSelect header="type" value={undefined} payloadFields={[]} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("type source"), { target: { value: "cloudevents" } });
    expect(onChange).toHaveBeenCalledWith({ kind: "cloudevents", attribute: "type" });
  });

  it("takes a free-text pointer without fields, and rejects an invalid one", () => {
    const { onChange } = setup(undefined, { payloadFields: [] });
    fireEvent.change(kind(), { target: { value: "payload" } });
    const input = screen.getByLabelText("Payload field");
    fireEvent.change(input, { target: { value: "customer" } });
    expect(onChange).not.toHaveBeenCalled();
    expect(input).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(input, { target: { value: "/a~1b" } });
    expect(onChange).toHaveBeenCalledWith({ kind: "payload", pointer: "/a~1b" });
  });

  it("validates a supplier name", () => {
    const { onChange } = setup();
    fireEvent.change(kind(), { target: { value: "supplier" } });
    const input = screen.getByLabelText("Supplier name");
    fireEvent.change(input, { target: { value: "1bad" } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "tenantSupplier" } });
    expect(onChange).toHaveBeenCalledWith({ kind: "supplier", name: "tenantSupplier" });
  });

  it("keeps a stored pointer that the payload no longer lists", () => {
    setup({ kind: "payload", pointer: "/gone" });
    expect(screen.getByLabelText("Payload field")).toHaveValue("/gone");
  });

  it("is read-only when disabled", () => {
    setup({ kind: "cloudevents", attribute: "id" }, { disabled: true });
    expect(kind()).toBeDisabled();
    expect(screen.getByLabelText("CloudEvents attribute")).toBeDisabled();
  });
});
