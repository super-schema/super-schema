// src/lib/publish/status.ts
// Publish is deploy (spec docs/superpowers/specs/2026-11-26-publish-is-deploy-design.md): the subject a Publish versions and delivers.
// Pure and client-safe.

/** An event (always owned by a product) or a schema (a product's, or the tenant's). */
export type PublishSubject = { kind: "event"; id: string; productId: string } | { kind: "entity"; id: string };

/** One environment of the default workflow and the version on it (the header's environment menu). */
export type EnvironmentVersion = {
  environment: string;
  label: string | null;
  source: "RUN" | "MANUAL" | null;
  /** How it got there: a merged PR, a registry delivery, a manual record. */
  via: "pr" | "registry" | "recorded" | null;
  prNumber: number | null;
  /** ISO time it was recorded. */
  at: string | null;
  /** The first environment: where a version counts as published. */
  first: boolean;
  /** Takes released versions only (marked by the tenant, or named production/prod): promoting a snapshot there releases it. */
  production: boolean;
};

/** Publishing while a delivery's PR is still open: add a commit to that PR, or open a new one. */
export type PullRequestChoice = "append" | "new";

/**
 * A delivery to the first environment not finished yet: `queued` (waiting for a worker or a retry; Stop waiting cancels it), `running`
 * (under way), or `pr` (a Git delivery waiting for its PR to merge).
 */
export type PendingDelivery = { runId: string; stage: "queued" | "running" | "pr"; label: string; prNumber: number | null; prUrl: string | null; checkedAt: string | null; checkError: string | null };

export type PublishStatus = {
  /** The default workflow; null = publishing is impossible until one is set up. */
  workflow: { id: string; name: string; environment: string; /** How it delivers: `git` opens a PR (the publish dialog reviews it first). */ method?: string; /** Why this workflow, when it is not the obvious one (a product default that cannot deliver events). */ note?: string } | null;
  /** Where to set up a default workflow (the product's workflows tab, or Admin › Workflows › Default workflow). */
  setupHref: string;
  /** What publishing now would produce, without the `_snapshot` suffix; null when unknown. */
  nextLabel: string | null;
  /** The draft differs from the latest version. */
  hasChanges: boolean;
  /** The latest version is on the first environment (false also when there is no version yet). */
  latestOnFirst: boolean;
  /** The version on the first environment, without the suffix. */
  firstLabel: string | null;
  environments: EnvironmentVersion[];
  pending: PendingDelivery | null;
};

export type ButtonState = {
  kind: "publish" | "redeliver" | "pending" | "upToDate" | "blocked" | "setup";
  label: string;
  sub: string;
  enabled: boolean;
  href?: string;
  /** The app is delivering (queued or running): the button shows a spinner. A PR waiting for a person shows none. */
  working?: boolean;
};

/** "1.1.0_snapshot" → "1.1.0": the button shows the version number, the snapshot state is implied. */
export const displayLabel = (label: string) => label.replace(/_snapshot$/, "");

/** The split Publish button's main part, from the spec's state table; `local` is the editor's unsaved state. */
export function publishButtonState(status: PublishStatus, local: { dirty: boolean; saving: boolean; problems: number }): ButtonState {
  if (!status.workflow) return { kind: "setup", label: "Set up deployment", sub: "needed to publish", enabled: true, href: status.setupHref };
  const env = status.workflow.environment;
  const onFirst = status.firstLabel ? `${env} has ${status.firstLabel}` : `not on ${env} yet`;
  const pending = status.pending;
  // A delivery queued or running: the app is at work, and Publish refuses another until it ends (event-publish-deploy `inFlight`).
  if (pending && pending.stage !== "pr") return { kind: "pending", label: `Publishing ${displayLabel(pending.label)}`, sub: `delivering to ${env}`, enabled: false, working: true };
  const prPending = pending?.stage === "pr" ? pending : null;
  const prName = prPending?.prNumber != null ? `PR #${prPending.prNumber}` : "PR";
  // Waiting on a person, not on the app: no spinner. New changes can still be published (into that PR or a new one, chosen in the dialog).
  if (prPending && !status.hasChanges && !local.dirty) {
    const sub = prPending.checkError ? `couldn't check ${prName}` : `${prName} · ${displayLabel(prPending.label)} → ${env}`;
    return { kind: "pending", label: "Waiting for merge", sub, enabled: false, ...(prPending.prUrl ? { href: prPending.prUrl } : {}) };
  }
  const publishLabel = `Publish ${status.nextLabel ?? ""}`.trim();
  // Problems first: a draft with problems cannot be saved, so "save first" would send the user in a circle.
  const reason = local.problems > 0 ? `${local.problems} problem${local.problems === 1 ? "" : "s"}` : local.saving ? "saving…" : local.dirty ? "save first" : null;
  if (reason && (status.hasChanges || local.dirty)) return { kind: "blocked", label: publishLabel, sub: reason, enabled: false };
  if (status.hasChanges) return { kind: "publish", label: publishLabel, sub: prPending ? `${prName} open · ${onFirst}` : onFirst, enabled: true };
  if (!status.latestOnFirst && status.nextLabel) return { kind: "redeliver", label: publishLabel, sub: onFirst, enabled: true };
  return { kind: "upToDate", label: "Up to date", sub: onFirst, enabled: false };
}
