// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { PublishEntityDialog } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/components/PublishEntityDialog";
import type { PullRequestChoice } from "@/lib/publish/status";

afterEach(cleanup);

function renderDialog(value: PullRequestChoice, onChange = vi.fn(), withChoice = true) {
  render(
    <PublishEntityDialog
      open entityName="orders" preview={null} loadError={null} isPublishing={false} publishError={null}
      onOpenChange={vi.fn()} onConfirm={vi.fn()} deliversTo={{ workflow: "Dev", environment: "dev" }}
      pullRequestChoice={withChoice ? { prNumber: 14, prUrl: "https://github.com/acme/x/pull/14", value, onChange } : undefined}
    />,
  );
  return onChange;
}

describe("Publish dialog while a PR is open", () => {
  it("offers a commit on that PR (chosen) or a new PR, and links the open PR", () => {
    renderDialog("append");
    expect(screen.getByTestId("publish-pr-choice")).toHaveTextContent("PR #14 is still open");
    expect(screen.getByRole("link", { name: "PR #14" })).toHaveAttribute("href", "https://github.com/acme/x/pull/14");
    expect(screen.getByTestId("publish-pr-choice-append")).toBeChecked();
    expect(screen.getByLabelText(/Add a commit to PR #14/)).toBeChecked();
    expect(screen.getByLabelText(/Open a new PR/)).not.toBeChecked();
    expect(screen.getByText(/PR #14 stays open on GitHub/)).toBeInTheDocument();
  });

  it("reports the other choice", () => {
    const onChange = renderDialog("append");
    fireEvent.click(screen.getByTestId("publish-pr-choice-new"));
    expect(onChange).toHaveBeenCalledWith("new");
  });

  it("asks nothing when no PR is open", () => {
    renderDialog("append", vi.fn(), false);
    expect(screen.queryByTestId("publish-pr-choice")).toBeNull();
  });
});
