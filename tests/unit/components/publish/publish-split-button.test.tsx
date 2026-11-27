// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PublishSplitButton } from "@/components/custom/publish/PublishSplitButton";
import { publishButtonState, type PublishStatus } from "@/lib/publish/status";

afterEach(cleanup);
const status = (over: Partial<PublishStatus> = {}): PublishStatus => ({
  workflow: { id: "w", name: "Dev registry", environment: "development" }, setupHref: "/schemas/d/p?tab=workflows",
  nextLabel: "1.1.0", hasChanges: true, latestOnFirst: true, firstLabel: "1.0.0", pending: null,
  environments: [
    { environment: "development", label: "1.0.0", source: "RUN", via: "pr", prNumber: 41, at: new Date(Date.now() - 2 * 86400000).toISOString(), first: true, production: false },
    { environment: "staging", label: "1.0.0", source: "MANUAL", via: "recorded", prNumber: null, at: new Date(Date.now() - 86400000).toISOString(), first: false, production: false },
    { environment: "production", label: null, source: null, via: null, prNumber: null, at: null, first: false, production: true },
  ],
  ...over,
});
const clean = { dirty: false, saving: false, problems: 0 };
function renderButton(s: PublishStatus, handlers = { onPublish: vi.fn(), onStopWaiting: vi.fn(), onOpenDeployments: vi.fn() }) {
  render(<PublishSplitButton state={publishButtonState(s, clean)} status={s} testId="event-publish" {...handlers} />);
  return handlers;
}
const openMenu = async () => { fireEvent.click(screen.getByRole("button", { name: "Deployed versions" })); return screen.findByRole("menu"); };

describe("PublishSplitButton", () => {
  it("names the version publishing produces and what the first environment has, and publishes on click", () => {
    const h = renderButton(status());
    const main = screen.getByTestId("event-publish");
    expect(main).toHaveTextContent("Publish 1.1.0");
    expect(main).toHaveTextContent("development has 1.0.0");
    expect(main).toBeEnabled();
    fireEvent.click(main);
    expect(h.onPublish).toHaveBeenCalledOnce();
  });

  it("is disabled when there is nothing to publish", () => {
    renderButton(status({ hasChanges: false }));
    expect(screen.getByTestId("event-publish")).toHaveTextContent("Up to date");
    expect(screen.getByTestId("event-publish")).toBeDisabled();
  });

  it("links to the workflow setup when there is no default workflow", () => {
    renderButton(status({ workflow: null, environments: [] }));
    const link = screen.getByRole("link", { name: /Set up deployment/ });
    expect(link).toHaveAttribute("href", "/schemas/d/p?tab=workflows");
    expect(screen.queryByRole("button", { name: "Deployed versions" })).toBeNull();
  });

  it("while a PR is open: links the PR and offers Stop waiting in the menu", async () => {
    const h = renderButton(status({ hasChanges: false, pending: { runId: "run-1", stage: "pr" as const, label: "1.1.0", prNumber: 42, prUrl: "https://github.com/acme/x/pull/42", checkedAt: null, checkError: null } }));
    const main = screen.getByTestId("event-publish");
    expect(main).toHaveTextContent("Waiting for merge");
    expect(main).toHaveTextContent("PR #42 · 1.1.0 → development");
    expect(main.querySelector(".animate-spin")).toBeNull();
    expect(main).toHaveAttribute("href", "https://github.com/acme/x/pull/42");
    const menu = await openMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Stop waiting" }));
    expect(h.onStopWaiting).toHaveBeenCalledWith("run-1");
  });

  it("lists every environment in workflow order in the menu, the first marked, with how each version got there", async () => {
    const h = renderButton(status());
    const menu = await openMenu();
    expect(within(menu).getByText("Deployed versions · Dev registry")).toBeInTheDocument();
    const rows = within(menu).getAllByTestId(/^deployed-version-/).map((r) => r.textContent);
    expect(rows).toEqual([
      expect.stringMatching(/^development.*publishes here.*1\.0\.0.*PR #41 merged.*2d$/),
      expect.stringMatching(/^staging.*1\.0\.0.*recorded.*1d$/),
      expect.stringMatching(/^production.*—/),
    ]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Promote from the Deployments tab/ }));
    expect(h.onOpenDeployments).toHaveBeenCalledOnce();
  });
});
