import { describe, expect, it } from "vitest";
import { hotPatches, pickSquash, relabel, type SourceCommit } from "@/lib/deployments/promotion-squash";

const commit = (sha: string, files: SourceCommit["files"]): SourceCommit => ({ sha, message: sha, author: "a", date: "2026-01-01T00:00:00Z", prNumber: 1, files });
const mod = (path: string) => ({ path, status: "modified" as const });

describe("pickSquash", () => {
  it("takes each path from the newest selected commit that touched it", () => {
    const r = pickSquash([commit("c1", [mod("a"), mod("b")]), commit("c2", [mod("a")])], new Set(["c1", "c2"]), new Set(["a", "b"]));
    expect(r.picks).toEqual(expect.arrayContaining([{ path: "a", fromSha: "c2", deleted: false }, { path: "b", fromSha: "c1", deleted: false }]));
    expect(r.picks).toHaveLength(2);
  });
  it("an unselected newer commit falls back to the newest selected one for that path", () => {
    const r = pickSquash([commit("c1", [mod("a")]), commit("c2", [mod("a")])], new Set(["c1"]), new Set(["a"]));
    expect(r.picks).toEqual([{ path: "a", fromSha: "c1", deleted: false }]);
  });
  it("a path removed by its newest selected commit is a deletion; a rename deletes previousPath", () => {
    const r = pickSquash([
      commit("c1", [mod("gone"), mod("old")]),
      commit("c2", [{ path: "gone", status: "removed" }, { path: "new", status: "renamed", previousPath: "old" }]),
    ], new Set(["c1", "c2"]), new Set(["gone", "old", "new"]));
    expect(r.picks).toEqual(expect.arrayContaining([
      { path: "gone", fromSha: "c2", deleted: true }, { path: "old", fromSha: "c2", deleted: true }, { path: "new", fromSha: "c2", deleted: false },
    ]));
    expect(r.picks).toHaveLength(3);
  });
  it("skips paths the event does not own and lists them", () => {
    const r = pickSquash([commit("c1", [mod("z"), mod("a"), mod("m")]), commit("c2", [mod("z")]), commit("c3", [mod("q")])], new Set(["c1", "c2"]), new Set(["a"]));
    expect(r.picks).toEqual([{ path: "a", fromSha: "c1", deleted: false }]);
    expect(r.skippedPaths).toEqual(["m", "z"]);
  });
});

describe("relabel", () => {
  it("relabel replaces the exact snapshot label in paths and contents only", () => {
    const r = relabel([{ path: "orders/1.2.0_snapshot/a.yaml", content: "version: 1.2.0_snapshot\nother: 1.2.0_snapshotx\n" }], ["orders/1.2.0_snapshot/old.yaml"], "1.2.0_snapshot", "1.2.0");
    expect(r.files[0]).toEqual({ path: "orders/1.2.0/a.yaml", content: "version: 1.2.0\nother: 1.2.0_snapshotx\n" });
    expect(r.deletions).toEqual(["orders/1.2.0/old.yaml"]);
  });
  it("treats the dots in a label literally", () => {
    expect(relabel([{ path: "p", content: "1x2x0" }], [], "1.2.0", "9").files[0].content).toBe("1x2x0");
  });
});

describe("hotPatches", () => {
  const now = new Map([["a", "new"], ["b", "same"], ["c", "extra"]]);
  const last = new Map([["a", "old"], ["b", "same"]]);
  it("lists paths whose target content differs from what the last promotion wrote; none without a last promotion", () => {
    expect(hotPatches(["a", "b", "c", "d"], now, last)).toEqual([{ path: "a", before: "new", promoted: "old" }, { path: "c", before: "extra", promoted: "" }]);
    expect(hotPatches(["a", "b"], now, null)).toEqual([]);
  });
});
