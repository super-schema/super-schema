import { describe, expect, it } from "vitest";
import { collectEventAlerts, countAlerts, type AlertContext } from "@/features/events/builder/alerts";
import { emptyEventDocument, type EventDocument } from "@/lib/events/document/types";

const pin = { entityId: "e1", entityVersionId: "v1" };
const ctx: AlertContext = { eventName: "OrderCreated", libraryTraits: [] };

/** A documented event with one channel, message and operation: no alerts. */
function cleanDoc(): EventDocument {
  return {
    ...emptyEventDocument("Orders", "Orders placed in the shop."),
    channels: [{ key: "orders", protocols: [{ address: "orders", protocol: "kafka", serverKeys: [] }], messageKeys: ["OrderCreated"] }],
    messages: [{ key: "OrderCreated", summary: "An order was placed.", payload: pin, traitKeys: [], examples: [{ payload: { id: "1" } }] }],
    operations: [{ key: "publishOrder", action: "send", channelKey: "orders", messageKeys: ["OrderCreated"], traitKeys: [], summary: "Publishes orders." }],
  };
}

describe("collectEventAlerts", () => {
  it("is empty for a clean, documented event", () => {
    expect(collectEventAlerts(cleanDoc(), [], ctx)).toEqual([]);
  });

  it("turns parser problems into errors located in the builder", () => {
    const alerts = collectEventAlerts(cleanDoc(), [
      { pointer: "/messages/0/payload", message: "Pick a payload." },
      { pointer: "/messages/0/payload", message: "Pick a payload." },
    ], ctx);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ severity: "error", category: "validation", section: "messages", item: "OrderCreated", where: "Messages › OrderCreated" });
  });

  it("suggests the missing documentation", () => {
    const doc = cleanDoc();
    doc.info = { title: "Orders" };
    doc.messages[0] = { key: "OrderCreated", payload: pin, traitKeys: [] };
    doc.operations[0] = { ...doc.operations[0], summary: undefined };
    const ids = collectEventAlerts(doc, [], ctx).map((a) => a.id);
    expect(ids).toEqual(["docs:info-description", "docs:message-description:0", "docs:message-examples:0", "docs:operation-description:0"]);
  });

  it("warns about message keys Git delivery would clash on", () => {
    const doc = cleanDoc();
    doc.messages.push({ ...doc.messages[0], key: "orderCreated" });
    const warnings = collectEventAlerts(doc, [], ctx).filter((a) => a.category === "git-delivery");
    expect(warnings.map((a) => a.item)).toEqual(["OrderCreated", "orderCreated"]);
  });

  it("warns about a library set the event can no longer use", () => {
    const doc = cleanDoc();
    doc.traits = [{ key: "audit", kind: "MESSAGE", libraryTraitId: "gone" }];
    const [alert] = collectEventAlerts(doc, [], ctx);
    expect(alert).toMatchObject({ severity: "warning", category: "references", section: "traits", item: "audit" });
  });

  it("warns about extra channels", () => {
    const doc = cleanDoc();
    doc.channels.push({ ...doc.channels[0], key: "legacy" });
    expect(collectEventAlerts(doc, [], ctx).map((a) => a.id)).toContain("ref:extra-channels");
  });

  it("orders errors before warnings before suggestions", () => {
    const doc = cleanDoc();
    doc.info = { title: "Orders" };
    doc.traits = [{ key: "audit", kind: "MESSAGE", libraryTraitId: "gone" }];
    const alerts = collectEventAlerts(doc, [{ pointer: "/info/title", message: "Required." }], ctx);
    expect(alerts.map((a) => a.severity)).toEqual(["error", "warning", "suggestion"]);
    expect(countAlerts(alerts)).toEqual({ error: 1, warning: 1, suggestion: 1 });
  });
});
