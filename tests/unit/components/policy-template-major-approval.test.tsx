// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PolicyTemplateEditor } from "@/components/custom/admin/PolicyTemplateEditor";
import type { PolicyTemplate } from "@/types/schemas/domain-policy";

afterEach(cleanup);

function setup(value: PolicyTemplate | null = null) {
  const onChange = vi.fn();
  render(<PolicyTemplateEditor value={value} onChange={onChange} />);
  const select = screen.getByLabelText("Approval for MAJOR versions") as HTMLSelectElement;
  const save = () => fireEvent.click(screen.getByRole("button", { name: "Save Template" }));
  return { onChange, select, save };
}

describe("PolicyTemplateEditor: Approval for MAJOR versions", () => {
  it("inherits by default and saves no key", () => {
    const { onChange, select, save } = setup();
    expect(select).toHaveValue("");
    save();
    expect((onChange.mock.calls[0][0] as PolicyTemplate).requireMajorApproval).toBeUndefined();
  });

  it("saves true for required and false for not required", () => {
    const { onChange, select, save } = setup();
    fireEvent.change(select, { target: { value: "yes" } });
    save();
    expect((onChange.mock.calls[0][0] as PolicyTemplate).requireMajorApproval).toBe(true);
    fireEvent.change(select, { target: { value: "no" } });
    save();
    expect((onChange.mock.calls[1][0] as PolicyTemplate).requireMajorApproval).toBe(false);
  });

  it("shows a stored value and returns to inherit as undefined", () => {
    const { onChange, select } = setup({ requireMajorApproval: false });
    expect(select).toHaveValue("no");
    fireEvent.change(select, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Template" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect((onChange.mock.calls[0][0] as PolicyTemplate).requireMajorApproval).toBeUndefined();
  });
});
