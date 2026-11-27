import { describe, expect, it } from "vitest";
import { publishButtonState, type PublishStatus } from "@/lib/publish/status";

// The spec's state table (docs/superpowers/specs/2026-11-26-publish-is-deploy-design.md §Header).
const status = (over: Partial<PublishStatus> = {}): PublishStatus => ({
  workflow: { id: "w", name: "Dev registry", environment: "dev" }, setupHref: "/setup",
  nextLabel: "1.1.0", hasChanges: false, latestOnFirst: true, firstLabel: "1.0.0", environments: [], pending: null, ...over,
});
const clean = { dirty: false, saving: false, problems: 0 };

describe("publishButtonState", () => {
  it("draft has changes: Publish the next version", () => {
    expect(publishButtonState(status({ hasChanges: true }), clean)).toEqual({ kind: "publish", label: "Publish 1.1.0", sub: "dev has 1.0.0", enabled: true });
  });
  it("draft has changes, nothing on the first environment yet", () => {
    expect(publishButtonState(status({ hasChanges: true, nextLabel: "1.0.0", firstLabel: null, latestOnFirst: false }), clean)).toEqual({ kind: "publish", label: "Publish 1.0.0", sub: "not on dev yet", enabled: true });
  });
  it("latest snapshot not on the first environment, no changes: re-deliver it", () => {
    expect(publishButtonState(status({ latestOnFirst: false, nextLabel: "1.0.0", firstLabel: null }), clean)).toEqual({ kind: "redeliver", label: "Publish 1.0.0", sub: "not on dev yet", enabled: true });
    // The first environment has an older version: say which.
    expect(publishButtonState(status({ latestOnFirst: false, nextLabel: "1.1.0" }), clean)).toEqual({ kind: "redeliver", label: "Publish 1.1.0", sub: "dev has 1.0.0", enabled: true });
  });
  it("PR open, nothing new: Waiting for merge, linked to the PR (a person merges it; the app is not busy)", () => {
    expect(publishButtonState(status({ pending: { runId: "r", stage: "pr" as const, label: "1.1.0_snapshot", prNumber: 42, prUrl: "https://pr/42", checkedAt: null, checkError: null } }), clean))
      .toEqual({ kind: "pending", label: "Waiting for merge", sub: "PR #42 · 1.1.0 → dev", enabled: false, href: "https://pr/42" });
  });
  it("PR open and its status could not be checked", () => {
    expect(publishButtonState(status({ firstLabel: null, pending: { runId: "r", stage: "pr" as const, label: "1.1.0", prNumber: 42, prUrl: null, checkedAt: "t", checkError: "x" } }), clean))
      .toMatchObject({ kind: "pending", label: "Waiting for merge", sub: "couldn't check PR #42" });
  });
  it("PR open with new changes: Publish again (the dialog asks: a commit on that PR or a new PR)", () => {
    const pending = { runId: "r", stage: "pr" as const, label: "1.1.0", prNumber: 42, prUrl: "https://pr/42", checkedAt: null, checkError: null };
    expect(publishButtonState(status({ hasChanges: true, nextLabel: "1.2.0", pending }), clean)).toEqual({ kind: "publish", label: "Publish 1.2.0", sub: "PR #42 open · dev has 1.0.0", enabled: true });
    expect(publishButtonState(status({ hasChanges: true, nextLabel: "1.2.0", pending }), { dirty: true, saving: false, problems: 0 })).toMatchObject({ kind: "blocked", sub: "save first" });
    // Unsaved edits on a draft whose saved state matches the PR: not the waiting state, the edits come first.
    expect(publishButtonState(status({ pending }), { dirty: true, saving: false, problems: 0 })).toMatchObject({ kind: "blocked", sub: "save first" });
  });
  it("delivery queued or running: Publishing, disabled, says it is delivering", () => {
    expect(publishButtonState(status({ pending: { runId: "r", stage: "queued", label: "1.1.0", prNumber: null, prUrl: null, checkedAt: null, checkError: null } }), clean))
      .toEqual({ kind: "pending", label: "Publishing 1.1.0", sub: "delivering to dev", enabled: false, working: true });
  });
  it("nothing to publish: Up to date", () => {
    expect(publishButtonState(status(), clean)).toEqual({ kind: "upToDate", label: "Up to date", sub: "dev has 1.0.0", enabled: false });
  });
  it("unsaved edits or problems: disabled with the reason", () => {
    expect(publishButtonState(status({ hasChanges: true }), { dirty: true, saving: false, problems: 0 })).toEqual({ kind: "blocked", label: "Publish 1.1.0", sub: "save first", enabled: false });
    expect(publishButtonState(status({ hasChanges: true }), { dirty: false, saving: false, problems: 2 })).toMatchObject({ kind: "blocked", sub: "2 problems", enabled: false });
    expect(publishButtonState(status({ hasChanges: true }), { dirty: false, saving: false, problems: 1 })).toMatchObject({ sub: "1 problem" });
    expect(publishButtonState(status({ hasChanges: true }), { dirty: true, saving: true, problems: 0 })).toMatchObject({ kind: "blocked", sub: "saving…" });
    // A draft with problems cannot be saved: the problems are the reason, not "save first".
    expect(publishButtonState(status({ hasChanges: true }), { dirty: true, saving: false, problems: 1 })).toMatchObject({ kind: "blocked", sub: "1 problem" });
  });
  it("no default workflow: Set up deployment, enabled, linking to the setup", () => {
    expect(publishButtonState(status({ workflow: null }), clean)).toEqual({ kind: "setup", label: "Set up deployment", sub: "needed to publish", enabled: true, href: "/setup" });
  });
});
