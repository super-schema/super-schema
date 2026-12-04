import { describe, expect, it } from "vitest";
import { buildPromotionBoard } from "@/lib/deployments/promotion-board";
import type { DeliveryReceipt, DeploymentWorkspace, RunView } from "@/lib/deployments/contracts";

const WF = "wf1";
let n = 0;
function run(over: Partial<RunView> & { sequence?: number } = {}): RunView {
  const { sequence = 1, ...rest } = over;
  n += 1;
  return {
    id: `r${n}`, workflowId: WF, method: "git", format: "asyncapi", artifactVersion: sequence, artifactVersionLabel: `${sequence}.0.0`, environment: "dev",
    status: "SUCCEEDED", createdAt: new Date(2026, 0, 1, 0, n).toISOString(), attemptCount: 1, error: null, receipt: { outcome: "pr-opened", prNumber: n, state: "open" },
    planHash: "h", expiresAt: "2027-01-01T00:00:00Z", ...rest,
  };
}
const receipt = (r: Partial<DeliveryReceipt>): DeliveryReceipt => ({ outcome: "pr-opened", ...r });
const merged = (sequence: number, environment: string, label?: string) => run({ sequence, environment, artifactVersionLabel: label ?? `${sequence}.0.0`, receipt: receipt({ state: "merged", prNumber: 10 + sequence }) });

function workspace(runs: RunView[], recorded: DeploymentWorkspace["recorded"] = [], env: string[] = ["dev", "staging", "prod"]): DeploymentWorkspace {
  return {
    subjectKind: "event", connections: [], workflows: [], runs, formats: [], canConfigure: true, canRun: true, environments: env, targetMethods: {} as DeploymentWorkspace["targetMethods"],
    productWorkflowsHref: null, recorded, pipelines: { [WF]: env },
    gitDestinations: { [WF]: { dev: { url: "u", branch: "main", source: "environment-name" }, staging: { url: "u", branch: "release/staging", source: "environment-name" } } },
  };
}
const rec = (environment: string, version: number): DeploymentWorkspace["recorded"][number] => ({ target: "asyncapi", environment, version, sourceVersion: null });
const card = (data: DeploymentWorkspace, env: string, sequence: number) => buildPromotionBoard(data, WF).columns.find((c) => c.environment === env)!.cards.find((c) => c.sequence === sequence)!;

describe("buildPromotionBoard", () => {
  it("one column per pipeline environment, in order, with its branch", () => {
    const board = buildPromotionBoard(workspace([]), WF);
    expect(board.columns.map((c) => [c.environment, c.branch])).toEqual([["dev", "main"], ["staging", "release/staging"], ["prod", null]]);
    expect(board.workflowId).toBe(WF);
  });

  it("one card per (version, environment) from the newest non-PREVIEWED run; newest version on top", () => {
    const older = run({ sequence: 1, createdAt: "2026-01-01T00:00:00Z" });
    const newer = run({ sequence: 1, createdAt: "2026-01-02T00:00:00Z" });
    const previewed = run({ sequence: 1, status: "PREVIEWED", createdAt: "2026-01-03T00:00:00Z" });
    const v2 = run({ sequence: 2, createdAt: "2026-01-01T00:00:00Z" });
    const other = run({ sequence: 3, workflowId: "other" });
    const dev = buildPromotionBoard(workspace([older, previewed, newer, v2, other]), WF).columns[0];
    expect(dev.cards.map((c) => c.sequence)).toEqual([2, 1]);
    expect(dev.cards[1].run.id).toBe(newer.id);
    expect(dev.cards[1].key).toBe("1:dev");
  });

  it("card label is the delivered label: dev keeps 1.2.0_snapshot after release, staging shows 1.2.0", () => {
    const data = workspace([merged(2, "dev", "1.2.0_snapshot"), merged(2, "staging", "1.2.0")]);
    expect(card(data, "dev", 2).label).toBe("1.2.0_snapshot");
    expect(card(data, "staging", 2).label).toBe("1.2.0");
  });

  it("marks the newest merged card in each column live", () => {
    const data = workspace([merged(1, "dev"), merged(2, "dev"), run({ sequence: 3, environment: "dev" })]);
    expect(card(data, "dev", 2).live).toBe(true);
    expect(card(data, "dev", 1).live).toBe(false);
    expect(card(data, "dev", 3).live).toBe(false);
    expect(card(data, "dev", 2).status.word).toBe("Live");
  });

  it("a recorded row marks the card merged even when its run reads open", () => {
    const data = workspace([run({ sequence: 1 })], [rec("dev", 1)]);
    expect(card(data, "dev", 1).promotable).toEqual({ ok: true });
  });

  it("a Ready to merge (green) card is not merged and not promotable", () => {
    const ready = run({ sequence: 1, receipt: receipt({ state: "open", checks: { passed: 1, failed: 0, pending: 0, overall: "passed" }, mergeableState: "clean" }) });
    const c = card(workspace([ready]), "dev", 1);
    expect(c.status.word).toBe("Ready to merge");
    expect(c.live).toBe(false);
    expect(c.promotable).toEqual({ ok: false, reason: "PR not merged yet" });
  });

  it("a non-git run that succeeded counts as merged", () => {
    const http = run({ sequence: 1, method: "http", receipt: receipt({ outcome: "delivered" }) });
    expect(card(workspace([http]), "dev", 1).promotable).toEqual({ ok: true });
  });

  it("merged card on dev is promotable when staging lacks the version", () => {
    const c = card(workspace([merged(1, "dev")]), "dev", 1);
    expect(c.promotable).toEqual({ ok: true });
    expect(c.next).toBeNull();
  });

  it("open PR card is not promotable: reason 'PR not merged yet'", () => {
    expect(card(workspace([run({ sequence: 1 })]), "dev", 1).promotable).toEqual({ ok: false, reason: "PR not merged yet" });
  });

  it("dead end card is not promotable: reason 'Dead end: PR into feature/x'", () => {
    const dead = run({ sequence: 1, receipt: receipt({ state: "merged", customBaseBranch: "feature/x" }) });
    const c = card(workspace([dead]), "dev", 1);
    expect(c.deadEnd).toBe(true);
    expect(c.live).toBe(false);
    expect(c.promotable).toEqual({ ok: false, reason: "Dead end: PR into feature/x" });
  });

  it("card whose version is open on staging: not promotable, next = { environment: 'staging', state: 'open' }, reason 'PR open on staging'", () => {
    const data = workspace([merged(1, "dev"), run({ sequence: 1, environment: "staging" })]);
    const c = card(data, "dev", 1);
    expect(c.next).toEqual({ environment: "staging", state: "open" });
    expect(c.promotable).toEqual({ ok: false, reason: "PR open on staging" });
  });

  it("card whose version is merged on staging: next.state 'merged', reason 'Already on staging'", () => {
    const data = workspace([merged(1, "dev"), merged(1, "staging")]);
    const c = card(data, "dev", 1);
    expect(c.next).toEqual({ environment: "staging", state: "merged" });
    expect(c.promotable).toEqual({ ok: false, reason: "Already on staging" });
  });

  it("a staging recorded row alone also reads Already on staging", () => {
    const data = workspace([merged(1, "dev")], [rec("staging", 1)]);
    expect(card(data, "dev", 1).promotable).toEqual({ ok: false, reason: "Already on staging" });
  });

  it("last column cards: reason 'Last environment'", () => {
    expect(card(workspace([merged(1, "prod")]), "prod", 1).promotable).toEqual({ ok: false, reason: "Last environment" });
  });

  it("a closed promotion PR on staging leaves the dev card promotable again", () => {
    const closed = run({ sequence: 1, environment: "staging", receipt: receipt({ state: "closed" }) });
    const c = card(workspace([merged(1, "dev"), closed]), "dev", 1);
    expect(c.next).toBeNull();
    expect(c.promotable).toEqual({ ok: true });
  });

  it("a stopped-waiting promotion PR on staging does not block promoting again", () => {
    const stopped = run({ sequence: 1, environment: "staging", prState: "abandoned" });
    expect(card(workspace([merged(1, "dev"), stopped]), "dev", 1).promotable).toEqual({ ok: true });
  });

  it("a failed or superseded run on staging does not block promoting again", () => {
    const failed = run({ sequence: 1, environment: "staging", status: "FAILED" });
    expect(card(workspace([merged(1, "dev"), failed]), "dev", 1).promotable).toEqual({ ok: true });
    const superseded = run({ sequence: 1, environment: "staging", prState: "superseded" });
    expect(card(workspace([merged(1, "dev"), superseded]), "dev", 1).promotable).toEqual({ ok: true });
  });

  it("Checks failed on staging: PR open on staging", () => {
    const failing = run({ sequence: 1, environment: "staging", receipt: receipt({ state: "open", checks: { passed: 0, failed: 1, pending: 0, overall: "failed" } }) });
    const c = card(workspace([merged(1, "dev"), failing]), "dev", 1);
    expect(c.next).toEqual({ environment: "staging", state: "open" });
    expect(c.promotable).toEqual({ ok: false, reason: "PR open on staging" });
  });

  it("Conflict on staging: PR open on staging", () => {
    const conflict = run({ sequence: 1, environment: "staging", receipt: receipt({ state: "open", mergeable: false, mergeableState: "dirty" }) });
    expect(card(workspace([merged(1, "dev"), conflict]), "dev", 1).promotable).toEqual({ ok: false, reason: "PR open on staging" });
  });

  it("a dead-end run on staging does not block dev", () => {
    const dead = run({ sequence: 1, environment: "staging", receipt: receipt({ state: "open", customBaseBranch: "feature/x" }) });
    expect(card(workspace([merged(1, "dev"), dead]), "dev", 1).promotable).toEqual({ ok: true });
  });

  it("a recorded row with a dead-end run on top: merged and promotable, label from the delivery that put it there", () => {
    const put = run({ sequence: 1, artifactVersionLabel: "1.0.0_snapshot", receipt: receipt({ state: "merged" }), createdAt: "2026-01-01T00:00:00Z" });
    const dead = run({ sequence: 1, artifactVersionLabel: "1.0.0_x", receipt: receipt({ state: "merged", customBaseBranch: "feature/x" }), createdAt: "2026-01-02T00:00:00Z" });
    const c = card(workspace([put, dead], [rec("dev", 1)]), "dev", 1);
    expect(c.deadEnd).toBe(false);
    expect(c.promotable).toEqual({ ok: true });
    expect(c.label).toBe("1.0.0_snapshot");
  });

  it("a workspace that is not an event has no board", () => {
    const entity = { ...workspace([merged(1, "dev")]), subjectKind: "entity" as const };
    expect(buildPromotionBoard(entity, WF).columns).toEqual([]);
  });
});
