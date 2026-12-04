import { describe, expect, it } from "vitest";
import { deliveryStatus } from "@/lib/deployments/delivery-status";
import type { DeliveryReceipt, RunView } from "@/lib/deployments/contracts";

const run = (over: Partial<RunView> = {}, receipt: Partial<DeliveryReceipt> | null = {}): RunView => ({
  id: "r1", workflowId: "w1", method: "git", format: "avro", artifactVersion: 1, environment: "dev", status: "SUCCEEDED",
  createdAt: "2026-12-03T00:00:00Z", attemptCount: 1, error: null, planHash: "h", expiresAt: "2026-12-04T00:00:00Z",
  receipt: receipt === null ? null : { outcome: "pr-opened", state: "open", ...receipt }, ...over,
});
const passed = { passed: 1, failed: 0, pending: 0, overall: "passed" as const };

const cases: [string, RunView, boolean, string, string][] = [
  ["merged", run({}, { state: "merged" }), false, "green", "Merged"],
  ["merged live", run({}, { state: "merged" }), true, "green", "Live"],
  ["ready", run({}, { checks: passed, mergeableState: "clean" }), false, "green", "Ready to merge"],
  ["ready, no checks", run({}, { checks: { ...passed, passed: 0, overall: "none" }, mergeableState: "clean" }), false, "green", "Ready to merge"],
  ["awaiting review", run({}, { checks: passed, mergeableState: "blocked" }), false, "yellow", "Awaiting review"],
  ["open, pending", run({}, { checks: { ...passed, pending: 1, overall: "pending" } }), false, "yellow", "Open"],
  ["open, unknown", run({}, { checks: { ...passed, overall: "unknown" } }), false, "yellow", "Open"],
  ["draft, pending", run({}, { state: "draft", checks: { ...passed, overall: "pending" } }), false, "yellow", "Draft"],
  ["queued", run({ status: "QUEUED" }, null), false, "yellow", "Delivering"],
  ["running", run({ status: "RUNNING" }, null), false, "yellow", "Delivering"],
  ["checks failed", run({}, { checks: { ...passed, failed: 1, overall: "failed" } }), false, "red", "Checks failed"],
  ["conflict, mergeable false", run({}, { mergeable: false }), false, "red", "Conflict"],
  ["conflict, dirty", run({}, { mergeableState: "dirty" }), false, "red", "Conflict"],
  ["closed", run({}, { state: "closed" }), false, "red", "Closed"],
  ["failed", run({ status: "FAILED" }, null), false, "red", "Failed"],
  ["dead end beats merged", run({}, { state: "merged", customBaseBranch: "main" }), false, "grey", "Dead end"],
  ["stopped waiting", run({ prState: "abandoned" }), false, "grey", "Stopped waiting"],
  ["abandoned but merged later", run({ prState: "abandoned" }, { state: "merged" }), false, "green", "Merged"],
  ["abandoned but merged later, live", run({ prState: "abandoned" }, { state: "merged" }), true, "green", "Live"],
  ["abandoned then closed", run({ prState: "abandoned" }, { state: "closed" }), false, "red", "Closed"],
  ["superseded by a newer PR", run({ prState: "superseded" }), false, "grey", "Superseded"],
  ["superseded but merged", run({ prState: "superseded" }, { state: "merged" }), false, "green", "Merged"],
  ["failed beats merged receipt", run({ status: "FAILED" }, { state: "merged" }), false, "red", "Failed"],
  ["queued beats stale open receipt", run({ status: "QUEUED" }, { state: "open", checks: passed, mergeableState: "clean" }), false, "yellow", "Delivering"],
  ["checks failed beats conflict", run({}, { mergeable: false, checks: { ...passed, failed: 1, overall: "failed" } }), false, "red", "Checks failed"],
  ["registry queued", run({ method: "registry", status: "QUEUED" }, null), false, "yellow", "Delivering"],
  ["registry delivered", run({ method: "registry" }, { outcome: "registered" }), false, "green", "Delivered"],
  ["http live", run({ method: "http" }, { outcome: "delivered" }), true, "green", "Live"],
];

describe("deliveryStatus", () => {
  it.each(cases)("%s", (_name, r, live, tone, word) => {
    expect(deliveryStatus(r, { live })).toMatchObject({ tone, word });
  });
});
