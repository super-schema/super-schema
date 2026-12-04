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

const escapeLabel = (label: string) => label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Rewrites the snapshot label to the released one in paths and contents. The label is replaced only where it is a whole token: not the
 * start of a longer one (`1.2.0_snapshotx`) and not the tail of one (`x1.2.0_snapshot`, `11.2.0_snapshot`, `a.1.2.0_snapshot`); its dots
 * are literal.
 */
export function relabel(files: ArtifactFile[], deletions: string[], from: string, to: string): { files: ArtifactFile[]; deletions: string[] } {
  const pattern = new RegExp(`(?<![A-Za-z0-9_.])${escapeLabel(from)}(?![A-Za-z0-9_])`, "g");
  const swap = (text: string) => text.replace(pattern, () => to);
  return { files: files.map((f) => ({ ...f, path: swap(f.path), content: swap(f.content) })), deletions: deletions.map(swap) };
}

/**
 * The first planned path or content that still mentions the snapshot label after `relabel`, or null. The squash may differ from its
 * source only by the label replacements, so a leftover mention (a form `relabel` leaves alone) means the released content would still
 * point at the snapshot.
 */
export function leftoverLabel(files: ArtifactFile[], deletions: string[], from: string): string | null {
  const pattern = new RegExp(`${escapeLabel(from)}(?![A-Za-z0-9_])`);
  for (const path of deletions) if (pattern.test(path)) return path;
  for (const f of files) if (pattern.test(f.path) || pattern.test(f.content)) return f.path;
  return null;
}

/**
 * What each path held when the target's promotions last wrote it. `plans` are the recorded runs' plans, newest first; a path takes its
 * content from the newest plan that wrote it and has no entry when that plan deleted it, so an older plan cannot resurrect it. Null with
 * no recorded promotion at all, where there is nothing to compare against.
 */
export function promotedBaseline(plans: { files?: ArtifactFile[]; fileChanges?: { path: string; status: string }[] }[]): Map<string, string> | null {
  if (!plans.length) return null;
  const baseline = new Map<string, string>();
  const settled = new Set<string>();
  for (const plan of plans) {
    for (const f of plan.files ?? []) if (!settled.has(f.path)) { settled.add(f.path); baseline.set(f.path, f.content); }
    for (const c of plan.fileChanges ?? []) if (c.status === "deleted") settled.add(c.path);
  }
  return baseline;
}

/**
 * Paths someone edited in the target after a promotion last wrote them (`lastPromoted`, see `promotedBaseline`). With no earlier
 * promotion there is nothing to compare against, so nothing counts as a hot patch. A path no promotion ever wrote but the target now has
 * counts too (`promoted` is "").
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
