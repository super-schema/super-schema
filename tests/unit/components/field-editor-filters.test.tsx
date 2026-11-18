// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { FieldEditor } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/field-editor";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/components/FieldCard", () => ({
  FieldCard: ({ field }: { field: { name: string } }) => <div data-testid="filter-row">{field.name}</div>,
}));
afterEach(cleanup);

const fields = [
  { id: "id", name: "id", type: "int32", description: "Primary identifier", nullable: false, isKey: true, classification: null },
  { id: "email", name: "email", type: "string", description: "Contact address", nullable: false, isKey: false, classification: "PII" },
  { id: "nickname", name: "nickname", type: "string", description: "Display alias", nullable: true, isKey: false, classification: "PUBLIC" },
  { id: "balance", name: "balance", type: "Currency", description: "Account amount", nullable: false, isKey: false, classification: "INTERNAL" },
].map((field, sortOrder) => ({ precision: null, scale: null, fieldNumber: null, aliases: [], decorators: {}, sortOrder, ...field }));

function editor(overrides: Partial<ComponentProps<typeof FieldEditor>> = {}) {
  return <FieldEditor entityId="entity" domainSlug="identity" productSlug="accounts" fields={fields} domainPolicy={null} onAddField={async () => ({})} onUpdateField={async () => {}} onDeleteField={async () => {}} onReorderFields={async () => true} {...overrides} />;
}
const visible = () => screen.queryAllByTestId("filter-row").map((row) => row.textContent);

describe("FieldEditor filters", () => {
  it("searches names, descriptions and actual custom types without opening a panel", () => {
    render(editor());
    expect(screen.queryByLabelText("Filter by type")).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Search fields" }), { target: { value: "Contact" } });
    expect(visible()).toEqual(["email"]);
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Search fields" }), { target: { value: "Currency" } });
    expect(visible()).toEqual(["balance"]);
  });

  it("combines key and nullability filters and lets each active criterion be removed", () => {
    const onUpdateField = vi.fn();
    render(editor({ onUpdateField }));
    fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Key fields only" }));
    expect(visible()).toEqual(["id"]);
    fireEvent.change(screen.getByLabelText("Nullability"), { target: { value: "nullable" } });
    expect(visible()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Remove Key fields filter" }));
    expect(visible()).toEqual(["nickname"]);
    fireEvent.click(screen.getByRole("button", { name: "Remove Nullable filter" }));
    expect(visible()).toEqual(["id", "email", "nickname", "balance"]);
    expect(onUpdateField).not.toHaveBeenCalled();
  });

  it("offers the entity's real types and keeps active controls available after the field list shrinks", () => {
    const view = render(editor());
    fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    fireEvent.change(screen.getByLabelText("Filter by type"), { target: { value: "Currency" } });
    expect(visible()).toEqual(["balance"]);
    view.rerender(editor({ fields: fields.slice(1) }));
    expect(screen.getByTestId("field-filters")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(visible()).toEqual(["email", "nickname", "balance"]);
  });
});
