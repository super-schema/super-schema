import { beforeEach, describe, expect, it, vi } from "vitest";
import { DeliveryError } from "@/lib/deployments/contracts";

const h = vi.hoisted(() => ({ guard: vi.fn(), context: { userId: "actor", tenantId: "active" }, load: vi.fn(), preview: vi.fn(), queue: vi.fn(), process: vi.fn(), receipt: vi.fn(), record: vi.fn(), remove: vi.fn(), after: vi.fn(), revalidate: vi.fn() }));
vi.mock("@/lib/action-context", () => ({ guardSubject: h.guard, contextOf: () => h.context }));
vi.mock("@/services/deployment-workflow.service", () => ({ getDeploymentWorkspace: h.load, previewDeployment: h.preview, queueDeployment: h.queue, processDeploymentRun: h.process, refreshDeploymentReceipt: h.receipt }));
vi.mock("@/services/events/event-deployment-records.service", () => ({ recordEventDeployment: h.record, removeEventDeploymentRecord: h.remove }));
vi.mock("next/server", () => ({ after: h.after }));
vi.mock("next/cache", () => ({ revalidatePath: h.revalidate }));
vi.mock("next/navigation", () => ({ unstable_rethrow: vi.fn() }));

import { getEventDeploymentWorkspaceAction, previewEventDeploymentAction, executeEventDeploymentAction, recordEventDeploymentAction, refreshEventDeploymentReceiptAction, removeEventDeploymentRecordAction } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-deployment-actions";

beforeEach(() => {
  vi.clearAllMocks();
  h.guard.mockResolvedValue({ allowed: true, principal: {} });
  h.load.mockResolvedValue({ formats: [] });
  h.preview.mockResolvedValue({ run: { id: "run" } });
  h.queue.mockResolvedValue({ id: "run", status: "QUEUED" });
});

describe("event deployment action boundary", () => {
  it("authorizes the active product before reading any event deployment data", async () => {
    await getEventDeploymentWorkspaceAction("event", "product");
    expect(h.guard).toHaveBeenCalledWith("deploy.read", { kind: "product", id: "product" }, { label: "Product" });
    expect(h.load).toHaveBeenCalledWith({ kind: "event", id: "event", productId: "product" }, h.context);
    h.guard.mockResolvedValue({ allowed: false, refusal: { error: "Product not found" } });
    expect(await getEventDeploymentWorkspaceAction("foreign-event", "foreign-product")).toEqual({ error: "Product not found" });
    expect(h.load).toHaveBeenCalledOnce();
  });
  it("requires deployment permission before previewing, recording or executing", async () => {
    h.guard.mockResolvedValue({ allowed: false, refusal: { error: "Access denied" } });
    for (const run of [() => previewEventDeploymentAction("e", "p", {}), () => executeEventDeploymentAction("e", "p", {}), () => recordEventDeploymentAction("e", "p", {}), () => removeEventDeploymentRecordAction("e", "p", "staging")]) {
      expect(await run()).toEqual({ error: "Access denied" });
    }
    expect(h.preview).not.toHaveBeenCalled(); expect(h.queue).not.toHaveBeenCalled(); expect(h.record).not.toHaveBeenCalled(); expect(h.remove).not.toHaveBeenCalled();
    expect(h.guard.mock.calls.every(([action]) => action === "deploy.run")).toBe(true);
  });
  it("passes the exact event subject to preview, execution and receipt refresh", async () => {
    await previewEventDeploymentAction("e", "p", { version: 7 });
    expect(h.preview).toHaveBeenCalledWith({ kind: "event", id: "e", productId: "p" }, { version: 7 }, h.context);
    await executeEventDeploymentAction("e", "p", { runId: "run", planHash: "hash" });
    expect(h.queue).toHaveBeenCalledWith({ kind: "event", id: "e", productId: "p" }, { runId: "run", planHash: "hash" }, h.context);
    expect(h.after).toHaveBeenCalledOnce(); expect(h.process).not.toHaveBeenCalled();
    await refreshEventDeploymentReceiptAction("e", "p", "run");
    expect(h.receipt).toHaveBeenCalledWith({ kind: "event", id: "e", productId: "p" }, "run", h.context);
  });
  it("returns actionable delivery errors and hides unexpected internal failures", async () => {
    h.preview.mockRejectedValueOnce(new DeliveryError("Choose a released event version"));
    expect(await previewEventDeploymentAction("e", "p", {})).toEqual({ error: "Choose a released event version" });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      h.load.mockRejectedValueOnce(new Error("internal database details"));
      const result = await getEventDeploymentWorkspaceAction("e", "p");
      expect(result).toEqual({ error: "The event deployment request failed. Check the connection and workflow settings." });
    } finally { logged.mockRestore(); }
  });
});
