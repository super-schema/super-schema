import { expect, it } from "vitest";
import { fileDiff } from "@/lib/deployments/file-diff";
import { generatedGitPrTitle } from "@/lib/deployments/pr-title";
it("shows deleted and added text with independent old/new line numbers", () => {
  expect(fileDiff("same\nold\nend\n", "same\nnew\nend\n")).toEqual([
    { kind: "context", text: "same", oldLine: 1, newLine: 1 },
    { kind: "removed", text: "old", oldLine: 2 },
    { kind: "added", text: "new", newLine: 2 },
    { kind: "context", text: "end", oldLine: 3, newLine: 3 },
  ]);
});
it("represents new and removed files without inventing context", () => {
  expect(fileDiff("", "new\n")).toEqual([{ kind: "added", text: "new", newLine: 1 }]);
  expect(fileDiff("old\n", "")).toEqual([{ kind: "removed", text: "old", oldLine: 1 }]);
  expect(fileDiff("", "")).toEqual([]);
});
it("bounds work on large files", () => { expect(fileDiff("x".repeat(1_500_001), "")).toBeNull(); });
it("generates one bounded standard PR title", () => {
  expect(generatedGitPrTitle({ name: "Account", version: "1.0.0_snapshot", environment: "staging" })).toBe("Account: 1.0.0_snapshot → staging");
  expect(generatedGitPrTitle({ name: "x".repeat(400), version: "1.0.0", environment: "staging" }).length).toBe(250);
});
