import type { DeploymentMethod, DeploymentWorkspace, RunView } from "./contracts";
import { deliveryStatus, type DeliveryStatus } from "./delivery-status";

export type Promotable = { ok: true } | { ok: false; reason: string };
export interface BoardCard {
  /** `${sequence}:${environment}`: one card per version per environment. */
  key: string; environment: string; sequence: number;
  /** The label delivered to this environment, never the version row's current label. */
  label: string;
  /** The newest non-preview run behind the card. */
  run: RunView; status: DeliveryStatus;
  /** The newest merged card of its column: what the environment has now. */
  live: boolean; deadEnd: boolean; promotable: Promotable;
  /** What this version has on the next environment, when it has anything there ("promoted to staging"). */
  next: { environment: string; state: "merged" | "open" } | null;
}
export interface BoardColumn { environment: string; branch: string | null; cards: BoardCard[] }
export interface PromotionBoard { workflowId: string; method: DeploymentMethod; columns: BoardColumn[] }

const keyOf = (sequence: number, environment: string) => `${sequence}:${environment}`;

/**
 * Whether a run put its version on the environment. Only a PR merged into the environment's own branch does that, so a custom-base-branch
 * PR never counts and neither does a green "Ready to merge" chip; registry and HTTP deliveries have no PR and land when they succeed.
 */
function runMerged(run: RunView): boolean {
  if (run.receipt?.customBaseBranch) return false;
  if (run.method !== "git") return run.status === "SUCCEEDED";
  return run.receipt?.state === "merged";
}

/**
 * Turns the deployment workspace into the promotion board for one workflow: a column per environment of its pipeline and a card per
 * version delivered there. Pure, so the board UI only renders it and reads `promotable` to decide which drags may start.
 */
export function buildPromotionBoard(data: DeploymentWorkspace, workflowId: string): PromotionBoard {
  const pipeline = data.subjectKind === "event" ? data.pipelines?.[workflowId] ?? [] : [];
  // Environment records are per subject and environment, not per workflow: a version merged into an environment's branch is on that
  // environment whichever workflow delivered it, so recorded rows are matched without a workflow filter.
  const recorded = new Set(data.recorded.map((r) => keyOf(r.version, r.environment)));

  // The newest run per (version, environment) represents the card; an earlier merge of the same version is covered by its recorded row.
  const newest = new Map<string, RunView>();
  // The newest run whose delivery put the version there: its label and chip show when a later dead-end redelivery sits on top.
  const putThere = new Map<string, RunView>();
  for (const run of data.runs) {
    if (run.workflowId !== workflowId || run.status === "PREVIEWED") continue;
    const key = keyOf(run.artifactVersion, run.environment);
    const held = newest.get(key);
    if (!held || run.createdAt > held.createdAt) newest.set(key, run);
    const put = putThere.get(key);
    if (runMerged(run) && (!put || run.createdAt > put.createdAt)) putThere.set(key, run);
  }
  const mergedAt = (sequence: number, environment: string) => {
    const run = newest.get(keyOf(sequence, environment));
    return recorded.has(keyOf(sequence, environment)) || (run !== undefined && runMerged(run));
  };
  // A delivery still in flight, whatever its chip says: "Checks failed" and "Conflict" are red but the PR is open, so a second promotion
  // must not start. Closed PRs, failed runs, dead ends and stopped-waiting PRs free the version to be promoted again.
  const openAt = (sequence: number, environment: string) => {
    const run = newest.get(keyOf(sequence, environment));
    if (!run || mergedAt(sequence, environment) || run.receipt?.customBaseBranch || run.prState === "abandoned" || run.prState === "superseded" || run.status === "FAILED") return false;
    if (run.status === "QUEUED" || run.status === "RUNNING") return true;
    return run.method === "git" && (run.receipt?.state === "open" || run.receipt?.state === "draft");
  };

  const columns = pipeline.map((environment, index): BoardColumn => {
    const nextEnvironment = pipeline[index + 1] ?? null;
    const sequences = [...newest.values()].filter((r) => r.environment === environment).map((r) => r.artifactVersion).sort((a, b) => b - a);
    let liveSeen = false;
    const cards = sequences.map((sequence): BoardCard => {
      const run = newest.get(keyOf(sequence, environment))!;
      // A recorded row outranks a dead end or closed redelivery on top: the version did reach the environment.
      const merged = mergedAt(sequence, environment);
      const deadEnd = !merged && Boolean(run.receipt?.customBaseBranch);
      const put = putThere.get(keyOf(sequence, environment));
      const shown = merged && run.receipt?.customBaseBranch && put ? put : run;
      const live = merged && !liveSeen;
      if (live) liveSeen = true;
      const next = nextEnvironment === null ? null
        : mergedAt(sequence, nextEnvironment) ? { environment: nextEnvironment, state: "merged" as const }
        : openAt(sequence, nextEnvironment) ? { environment: nextEnvironment, state: "open" as const } : null;
      let promotable: Promotable = { ok: true };
      if (deadEnd) promotable = { ok: false, reason: `Dead end: PR into ${run.receipt!.customBaseBranch}` };
      else if (!merged) promotable = { ok: false, reason: "PR not merged yet" };
      else if (nextEnvironment === null) promotable = { ok: false, reason: "Last environment" };
      else if (next) promotable = { ok: false, reason: next.state === "merged" ? `Already on ${next.environment}` : `PR open on ${next.environment}` };
      return { key: keyOf(sequence, environment), environment, sequence, label: (put ?? run).artifactVersionLabel ?? `v${sequence}`, run, status: deliveryStatus(shown, { live }), live, deadEnd, promotable, next };
    });
    return { environment, branch: data.gitDestinations?.[workflowId]?.[environment]?.branch ?? null, cards };
  });

  const connectionId = data.workflows.find((w) => w.id === workflowId)?.connectionId;
  const method = data.connections.find((c) => c.id === connectionId)?.method ?? data.runs.find((r) => r.workflowId === workflowId)?.method ?? "git";
  return { workflowId, method, columns };
}
