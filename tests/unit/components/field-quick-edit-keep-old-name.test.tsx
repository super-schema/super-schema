/**
 * Renaming a field offers to keep the old name as an alias (a compatible rename): off by default until the entity has a released
 * version, sent explicitly on save, and never offered for an enum field.
 *
 * @vitest-environment jsdom
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { createElement } from "react";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

afterEach(cleanup);

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => createElement("a", { href }, children),
}));
vi.mock("@/components/ui/popover", () => ({
  Popover: ({ children }: { children: React.ReactNode }) => createElement("div", null, children),
  PopoverTrigger: ({ children }: { children: React.ReactNode }) => createElement("button", null, children),
  PopoverContent: ({ children }: { children: React.ReactNode }) => createElement("div", null, children),
}));
vi.mock("@/components/custom/TypePicker", () => ({
  TypePicker: ({ value }: { value: string }) => createElement("select", { value, onChange: () => undefined }),
}));

import { FieldQuickEditPanel } from "@/components/custom/FieldQuickEditPanel/FieldQuickEditPanel";

function fieldOfType(type: string) {
  return {
    id: "field-1", name: "count", type, precision: null, scale: null, nullable: false, isKey: false, fieldNumber: null,
    description: "How many", classification: null, aliases: [], decorators: { typespec: {} }, sortOrder: 1,
  };
}

function renderPanel(type: string, entityHasReleasedVersion?: boolean) {
  const onUpdateField = vi.fn().mockResolvedValue(undefined);
  render(createElement(FieldQuickEditPanel, {
    field: fieldOfType(type), entityId: "ent-1", domainSlug: "crm", onUpdateField,
    ...(entityHasReleasedVersion === undefined ? {} : { entityHasReleasedVersion }),
  }));
  return onUpdateField;
}

const rename = () => {
  fireEvent.click(screen.getByRole("button", { name: /count/ }));
  fireEvent.change(screen.getByLabelText("Field name"), { target: { value: "total" } });
};
const save = () => fireEvent.click(screen.getByTestId("field-save-btn"));
const sent = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls[0][1] as Record<string, unknown>;

describe("FieldQuickEditPanel keep the old name as an alias", () => {
  it("shows no checkbox until the name changes", () => {
    renderPanel("string");
    expect(screen.queryByTestId("keep-old-name-alias")).toBeNull();
    rename();
    expect(screen.getByText(/Keep the old name as an alias \(compatible rename\)/)).toBeInTheDocument();
  });

  it("defaults checked when the entity has a released version and sends true", async () => {
    const onUpdateField = renderPanel("string", true);
    rename();
    expect(screen.getByTestId("keep-old-name-alias")).toBeChecked();
    save();
    await waitFor(() => expect(onUpdateField).toHaveBeenCalledTimes(1));
    expect(sent(onUpdateField).keepOldNameAsAlias).toBe(true);
  });

  it("defaults unchecked without a released version and sends false explicitly", async () => {
    const onUpdateField = renderPanel("string", false);
    rename();
    expect(screen.getByTestId("keep-old-name-alias")).not.toBeChecked();
    save();
    await waitFor(() => expect(onUpdateField).toHaveBeenCalledTimes(1));
    expect(sent(onUpdateField)).toHaveProperty("keepOldNameAsAlias", false);
  });

  it("sends the steward's choice over the default", async () => {
    const onUpdateField = renderPanel("string", false);
    rename();
    fireEvent.click(screen.getByTestId("keep-old-name-alias"));
    save();
    await waitFor(() => expect(onUpdateField).toHaveBeenCalledTimes(1));
    expect(sent(onUpdateField).keepOldNameAsAlias).toBe(true);
  });

  it("offers nothing and sends no flag for an enum field", async () => {
    const onUpdateField = renderPanel("enum", true);
    rename();
    expect(screen.queryByTestId("keep-old-name-alias")).toBeNull();
    save();
    await waitFor(() => expect(onUpdateField).toHaveBeenCalledTimes(1));
    expect(sent(onUpdateField)).not.toHaveProperty("keepOldNameAsAlias");
  });
});
