import type { ArtifactFile } from "./contracts";

export interface SourceCommit {
  sha: string; message: string; author: string; date: string; prNumber: number;
  files: { path: string; status: "added" | "modified" | "removed" | "renamed"; previousPath?: string }[];
}
export interface SquashPick { path: string; fromSha: string; deleted: boolean }

/**
 * Collapses the selected commits into one content set: every path comes from the newest selected commit that touched it, so a later fix
 * wins over the change it fixes. Commits arrive oldest to newest. Paths outside `owned` (the delivery's own layout) are not this event's
 * to promote and are reported instead of silently dropped, so the PR body can say what was left out.
 */
export function pickSquash(commits: SourceCommit[], selected: ReadonlySet<string>, owned: ReadonlySet<string>): { picks: SquashPick[]; skippedPaths: string[] } {
  const newest = new Map<string, SquashPick>();
  const skipped = new Set<string>();
  for (let i = commits.length - 1; i >= 0; i--) {
    const commit = commits[i];
    if (!selected.has(commit.sha)) continue;
    const touch = (path: string, deleted: boolean) => {
      if (!owned.has(path)) { skipped.add(path); return; }
      if (!newest.has(path)) newest.set(path, { path, fromSha: commit.sha, deleted });
    };
    for (const file of commit.files) {
      touch(file.path, file.status === "removed");
      // A rename leaves nothing at the old path, which must not survive in the target.
      if (file.status === "renamed" && file.previousPath) touch(file.previousPath, true);
    }
  }
  return { picks: [...newest.values()], skippedPaths: [...skipped].sort() };
}

/**
 * Rewrites the snapshot label to the released one in paths and contents. The label is replaced only where it is not the start of a longer
 * token (`1.2.0_snapshotx`), and its dots are literal.
 */
export function relabel(files: ArtifactFile[], deletions: string[], from: string, to: string): { files: ArtifactFile[]; deletions: string[] } {
  const pattern = new RegExp(`${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_])`, "g");
  const swap = (text: string) => text.replace(pattern, () => to);
  return { files: files.map((f) => ({ ...f, path: swap(f.path), content: swap(f.content) })), deletions: deletions.map(swap) };
}

/**
 * Paths someone edited in the target after the last promotion wrote them. With no earlier promotion there is nothing to compare against,
 * so nothing counts as a hot patch. A path the last promotion never wrote but the target now has counts too (`promoted` is "").
 */
export function hotPatches(paths: string[], targetNow: ReadonlyMap<string, string>, lastPromoted: ReadonlyMap<string, string> | null): { path: string; before: string; promoted: string }[] {
  if (!lastPromoted) return [];
  const out: { path: string; before: string; promoted: string }[] = [];
  for (const path of paths) {
    const now = targetNow.get(path), promoted = lastPromoted.get(path);
    if (now === undefined && promoted === undefined) continue;
    if (now !== promoted) out.push({ path, before: now ?? "", promoted: promoted ?? "" });
  }
  return out;
}
