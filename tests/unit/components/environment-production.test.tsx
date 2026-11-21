// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { EnvironmentPipelineEditor, toDefinitions, toRows } from "@/components/custom/deployments/EnvironmentPipelineEditor";

afterEach(cleanup);

// A production environment takes released versions only; the tenant marks which ones are production (unmarked: by name).
describe("environment editor: production", () => {
  it("shows production by name until marked, and saves an explicit mark", () => {
    const rows = toRows(["development", "staging", "production"], {});
    const onChange = vi.fn();
    render(<EnvironmentPipelineEditor rows={rows} onChange={onChange} />);
    const boxes = screen.getAllByTestId("environment-production");
    expect(boxes.map((b) => (b as HTMLInputElement).checked)).toEqual([false, false, true]);
    fireEvent.click(boxes[1]);
    const changed = onChange.mock.calls[0][0];
    expect(toDefinitions(changed).map((d) => d.production)).toEqual([undefined, true, undefined]);
  });

  it("loads a saved mark", () => {
    render(<EnvironmentPipelineEditor rows={toRows(["live", "production"], { live: { production: true }, production: { production: false } })} onChange={vi.fn()} />);
    expect(screen.getAllByTestId("environment-production").map((b) => (b as HTMLInputElement).checked)).toEqual([true, false]);
  });
});
