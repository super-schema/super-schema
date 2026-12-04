import type { RunView } from "./contracts";

export type StatusTone = "green" | "yellow" | "red" | "grey";
export interface DeliveryStatus { tone: StatusTone; word: string; icon: "check" | "clock" | "x" | "alert" | "minus" }

/**
 * The one chip every PR/delivery card shows. Rows are checked in the spec's order so the first match wins: a dead-end PR stays grey even
 * once merged (its merge never puts a version on the environment), and a still-delivering run never shows a stale PR state.
 * Checks "unknown" (GitHub could not be read) is treated like pending: we never paint a PR red on a lookup failure.
 */
export function deliveryStatus(run: RunView, opts: { live?: boolean } = {}): DeliveryStatus {
  const receipt = run.receipt;
  const green = (word: string): DeliveryStatus => ({ tone: "green", word, icon: "check" });
  const yellow = (word: string): DeliveryStatus => ({ tone: "yellow", word, icon: "clock" });
  const red = (word: string, icon: "x" | "alert" = "x"): DeliveryStatus => ({ tone: "red", word, icon });

  if (receipt?.customBaseBranch) return { tone: "grey", word: "Dead end", icon: "minus" };
  if (run.status === "FAILED") return red("Failed");
  if (run.status === "QUEUED" || run.status === "RUNNING") return yellow("Delivering");
  if (receipt?.state === "closed") return red("Closed");
  if (run.method !== "git") return run.status === "SUCCEEDED" ? green(opts.live ? "Live" : "Delivered") : yellow("Delivering");
  if (receipt?.state === "merged") return green(opts.live ? "Live" : "Merged");
  // Only while unmerged: pr-confirmation still checks abandoned PRs, so one that merges later is a real delivery.
  if (run.prState === "abandoned") return { tone: "grey", word: "Stopped waiting", icon: "minus" };
  // A newer PR replaced this one and nothing re-checks it; showing it as open would keep the board polling for a state that never changes.
  if (run.prState === "superseded") return { tone: "grey", word: "Superseded", icon: "minus" };

  const overall = receipt?.checks?.overall;
  if (overall === "failed") return red("Checks failed");
  if (receipt?.mergeable === false || receipt?.mergeableState === "dirty") return red("Conflict", "alert");
  const checksDone = overall === "passed" || overall === "none";
  if (checksDone && receipt?.mergeableState === "clean") return green("Ready to merge");
  if (checksDone && receipt?.mergeableState === "blocked") return yellow("Awaiting review");
  return yellow(receipt?.state === "draft" ? "Draft" : "Open");
}
