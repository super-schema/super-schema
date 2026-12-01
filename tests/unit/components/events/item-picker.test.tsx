// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ItemPicker, type PickerItem } from "@/features/events/builder/sections/ItemPicker";

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() { /* no layout */ } unobserve() { /* no layout */ } disconnect() { /* no layout */ } } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(cleanup);

const item = (key: string, extra: Partial<PickerItem> = {}): PickerItem => ({ key, subtitle: `payload of ${key}`, broken: false, ...extra });
const many = (n: number) => Array.from({ length: n }, (_, i) => item(`message-${i}`));

function setup(items: PickerItem[], extra: Partial<Parameters<typeof ItemPicker>[0]> = {}) {
  const onSelect = vi.fn();
  const onAdd = vi.fn();
  render(
    <ItemPicker
      label="Messages" prefix="message" items={items} activeIndex={0} onSelect={onSelect}
      onAdd={onAdd} addLabel="Add message" addTestId="message-add" {...extra}
    />,
  );
  return { onSelect, onAdd };
}
const picker = () => screen.getByTestId("message-picker");
async function openPanel() {
  fireEvent.click(picker());
  const panel = await screen.findByTestId("message-picker-panel");
  await waitFor(() => expect(panel.hidden).toBe(false));
  return panel;
}
const entries = (panel: HTMLElement) => Array.from(panel.querySelectorAll<HTMLButtonElement>("[data-option]"));

describe("ItemPicker: the trigger", () => {
  it("names the active item, its position and the list", () => {
    setup([item("OrderCreated"), item("RefundIssued")], { activeIndex: 1 });
    expect(picker().textContent).toContain("RefundIssued");
    expect(picker().textContent).toContain("2 of 2");
    expect(picker().getAttribute("aria-label")).toBe("Messages: RefundIssued");
    expect(picker().getAttribute("title")).toBe("RefundIssued — payload of RefundIssued");
  });

  it("leaves out the position for a single item and uses the label when the item has one", () => {
    setup([item("k1", { label: "Order created" })]);
    expect(picker().textContent).toBe("Order created");
  });

  it("shows (no key) for an item without one", () => {
    setup([item("")]);
    expect(picker().textContent).toBe("(no key)");
  });
});

describe("ItemPicker: the menu", () => {
  it("lists every item with the old row test id, the subtitle on screen and the active mark", async () => {
    setup([item("OrderCreated", { subtitle: "Order entity" }), item("RefundIssued")]);
    const panel = await openPanel();
    expect(entries(panel).map((e) => e.getAttribute("data-testid"))).toEqual(["message-row-OrderCreated", "message-row-RefundIssued"]);
    expect(within(panel).getByText("Order entity")).toBeDefined();
    expect(entries(panel)[0].getAttribute("aria-current")).toBe("true");
    expect(entries(panel)[1].hasAttribute("aria-current")).toBe(false);
  });

  it("selects the item picked and closes", async () => {
    const { onSelect } = setup([item("a"), item("b")]);
    const panel = await openPanel();
    fireEvent.click(entries(panel)[1]);
    expect(onSelect).toHaveBeenCalledWith("b");
    // jsdom runs no exit animation, so the popup's hidden state lags; the trigger says the menu is closed.
    await waitFor(() => expect(picker().getAttribute("aria-expanded")).toBe("false"));
  });

  it("does not re-select the item that is already active", async () => {
    const { onSelect } = setup([item("a"), item("b")]);
    const panel = await openPanel();
    fireEvent.click(entries(panel)[0]);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("marks a broken item with a dot, on the trigger and in the menu, and says so to a screen reader", async () => {
    setup([item("a", { broken: true }), item("b")]);
    expect(picker().querySelector(".bg-destructive")).not.toBeNull();
    const panel = await openPanel();
    expect(within(entries(panel)[0]).getByText("has problems")).toBeDefined();
    expect(within(entries(panel)[1]).queryByText("has problems")).toBeNull();
  });

  it("shows the key beside the label when they differ", async () => {
    setup([item("a-key", { label: "A name" }), item("same")]);
    const panel = await openPanel();
    expect(entries(panel)[0].textContent).toContain("A name");
    expect(entries(panel)[0].textContent).toContain("a-key");
    expect(entries(panel)[1].textContent).not.toContain("samesame");
  });

  it("renders two items that share a key", async () => {
    setup([item("dup"), item("dup"), item("z")]);
    const panel = await openPanel();
    expect(within(panel).getAllByTestId("message-row-dup")).toHaveLength(2);
  });

  it("walks the entries with the arrow keys, Home and End", async () => {
    setup([item("a"), item("b"), item("c")]);
    const panel = await openPanel();
    const [a, b, c] = entries(panel);
    act(() => a.focus());
    fireEvent.keyDown(a, { key: "ArrowDown" });
    expect(document.activeElement).toBe(b);
    fireEvent.keyDown(b, { key: "End" });
    expect(document.activeElement).toBe(c);
    fireEvent.keyDown(c, { key: "Home" });
    expect(document.activeElement).toBe(a);
  });
});

describe("ItemPicker: search for many items", () => {
  it("is absent for six items or fewer", async () => {
    setup(many(6));
    await openPanel();
    expect(screen.queryByTestId("message-picker-search")).toBeNull();
  });

  it("finds one of 45 items by part of its key and selects it", async () => {
    const { onSelect } = setup(many(45));
    const panel = await openPanel();
    expect(entries(panel)).toHaveLength(45);
    fireEvent.change(screen.getByTestId("message-picker-search"), { target: { value: "-4" } });
    expect(entries(panel).map((e) => e.getAttribute("data-testid"))).toEqual(["message-row-message-4", "message-row-message-40", "message-row-message-41", "message-row-message-42", "message-row-message-43", "message-row-message-44"]);
    fireEvent.click(within(panel).getByTestId("message-row-message-42"));
    expect(onSelect).toHaveBeenCalledWith("message-42");
  });

  it("finds an item by its key even when it shows a name, and Enter picks the first match", async () => {
    const named = Array.from({ length: 10 }, (_, i) => item(`order-created-${i}`, { label: `Order created ${i}` }));
    const { onSelect } = setup(named);
    await openPanel();
    const search = screen.getByTestId("message-picker-search");
    fireEvent.change(search, { target: { value: "order-created-4" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("order-created-4");
  });

  it("says when nothing matches", async () => {
    setup(many(10));
    const panel = await openPanel();
    fireEvent.change(screen.getByTestId("message-picker-search"), { target: { value: "zzz" } });
    expect(entries(panel)).toHaveLength(0);
    expect(within(panel).getByText("No match")).toBeDefined();
  });
});

describe("ItemPicker: rename, focus and add", () => {
  const rename = { id: "message-key", label: "Identifier", actionLabel: "Rename message", taken: [], onCommit: vi.fn() };

  it("renames the active item with F2 on the picker or the pencil, and gives focus back on Escape", () => {
    setup([item("OrderCreated")], { rename });
    expect(screen.getByTestId("message-key-value").textContent).toBe("OrderCreated");
    fireEvent.keyDown(picker(), { key: "F2" });
    const input = screen.getByRole("textbox") as HTMLInputElement;
    expect(input.value).toBe("OrderCreated");
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(document.activeElement).toBe(picker());
    fireEvent.click(screen.getByRole("button", { name: "Rename message" }));
    expect(screen.getByRole("textbox")).toBeDefined();
  });

  it("moves focus to the picker when its focusSignal goes up, and not on first render", () => {
    const props = { label: "Messages", prefix: "message", onSelect: vi.fn(), items: [item("a"), item("b")], activeIndex: 1 } as const;
    const { rerender } = render(<ItemPicker {...props} focusSignal={0} />);
    expect(document.activeElement).toBe(document.body);
    rerender(<ItemPicker {...props} focusSignal={1} />);
    expect(document.activeElement).toBe(picker());
  });

  it("adds from a button outside the menu, which can be disabled with the reason in its title, or absent", () => {
    const { onAdd } = setup([item("a")]);
    const add = screen.getByTestId("message-add");
    expect(add.getAttribute("aria-label")).toBe("Add message");
    expect(picker().contains(add)).toBe(false);
    fireEvent.click(add);
    expect(onAdd).toHaveBeenCalledTimes(1);
    cleanup();
    setup([item("a")], { addDisabled: true, addTitle: "Add a channel first" });
    expect((screen.getByTestId("message-add") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("message-add").getAttribute("title")).toBe("Add a channel first");
    cleanup();
    setup([item("a")], { onAdd: undefined });
    expect(screen.queryByTestId("message-add")).toBeNull();
  });
});
