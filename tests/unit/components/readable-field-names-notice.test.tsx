/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

afterEach(cleanup);

import { ReadableFieldNamesNotice } from "@/components/custom/ImportDialog/ReadableFieldNamesNotice";

describe("ReadableFieldNamesNotice", () => {
  it("is not shown when no field name is readable", () => {
    const { container } = render(<ReadableFieldNamesNotice count={0} onConvert={() => {}} />);
    expect(container.textContent).toBe("");
  });

  it("offers the converting styles and converts in the chosen one", () => {
    const onConvert = vi.fn();
    render(<ReadableFieldNamesNotice count={2} onConvert={onConvert} />);
    expect(screen.getByTestId("readable-field-names-notice").textContent).toContain("2 field names are written for people");
    const select = screen.getByTestId("readable-field-names-style") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["camel", "pascal", "snake", "kebab"]);
    fireEvent.change(select, { target: { value: "snake" } });
    fireEvent.click(screen.getByTestId("readable-field-names-convert"));
    expect(onConvert).toHaveBeenCalledWith("snake");
  });
});
