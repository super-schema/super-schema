// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { FileDiffTable } from "@/components/custom/deployments/FileDiffTable";
import { fileDiff } from "@/lib/deployments/file-diff";

const rows = () => within(screen.getByTestId("git-file-diff")).getAllByRole("row");
const codeOf = (row: HTMLElement) => row.querySelector("pre")!;

afterEach(cleanup);

describe("FileDiffTable", () => {
  it("colours each row with the grammar of the file name: removed rows from the old file, the others from the new", async () => {
    const before = "public class A {\n  int a;\n}\n";
    const after = "public class A {\n  String b;\n}\n";
    render(<FileDiffTable path="src/A.java" before={before} after={after} diff={fileDiff(before, after)!} />);
    await waitFor(() => expect(screen.getByTestId("git-file-diff")).toHaveAttribute("data-highlighted", "true"));
    const [first, removed, added] = rows();
    expect(within(codeOf(first)).getByText("public")).toHaveClass("syntax-keyword");
    expect(codeOf(removed)).toHaveTextContent("int a;");
    expect(within(codeOf(removed)).getByText("int")).toHaveClass("syntax-type");
    expect(codeOf(added)).toHaveTextContent("String b;");
    expect(within(codeOf(added)).getByText("String")).toHaveClass("syntax-type");
  });

  it("shows plain text for a file no grammar fits, and TypeSpec with the code highlighter", async () => {
    const { unmount } = render(<FileDiffTable path="LICENSE" before="" after="MIT License" diff={fileDiff("", "MIT License")!} />);
    await waitFor(() => expect(screen.getByTestId("git-file-diff")).toHaveAttribute("data-highlighted", "false"));
    expect(codeOf(rows()[0]).querySelector("span")).toBeNull();
    expect(codeOf(rows()[0])).toHaveTextContent("MIT License");
    unmount();

    render(<FileDiffTable path="main.tsp" before="" after="model Order {}" diff={fileDiff("", "model Order {}")!} />);
    expect(within(codeOf(rows()[0])).getByText("model")).toHaveClass("syntax-keyword");
  });
});
