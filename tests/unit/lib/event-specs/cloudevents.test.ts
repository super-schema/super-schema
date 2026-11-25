import { describe, expect, it } from "vitest";
import { cloudEventsDefaults, type CloudEventsContext } from "@/lib/event-specs/cloudevents";
import { emptyEventDocument, type DocMessage, type EventDocument } from "@/lib/events/document/types";

const message: DocMessage = { key: "OrderCreated", name: "Order Created", payload: { entityId: "e1", entityVersionId: "v1" }, traitKeys: [] };
const docWith = (extra: Partial<EventDocument> = {}): EventDocument => ({ ...emptyEventDocument("checkout"), messages: [message], ...extra });
const ctx = (extra: Partial<CloudEventsContext> = {}): CloudEventsContext => ({ tenantSlug: "acme", domainSlug: "payments", productSlug: "checkout", payloadLinks: new Map(), ...extra });

describe("cloudEventsDefaults", () => {
  it("derives type and source from the product scope and the message name", () => {
    const d = cloudEventsDefaults(docWith(), message, ctx());
    expect(d.type).toBe("acme.payments.checkout.order-created");
    expect(d.source).toBe("/acme/payments/checkout");
  });

  it("prefers the event's own source", () => {
    expect(cloudEventsDefaults(docWith({ cloudEventsSource: "/apps/x" }), message, ctx()).source).toBe("/apps/x");
  });

  it("links the pinned payload under the schema base path", () => {
    const links = new Map([["OrderCreated", { href: "/schemas/payments/checkout/e1", versionLabel: "2.1" }]]);
    const d = cloudEventsDefaults(docWith(), message, ctx({ schemaBasePath: "https://s.example.com/", payloadLinks: links }));
    expect(d.dataschema).toBe("https://s.example.com/schema/payments/checkout/e1?version=2.1");
  });

  it("omits dataschema without a payload link and takes the content type from the message, then the event default", () => {
    expect(cloudEventsDefaults(docWith(), message, ctx())).not.toHaveProperty("dataschema");
    expect(cloudEventsDefaults(docWith({ defaultContentType: "application/json" }), message, ctx()).datacontenttype).toBe("application/json");
    expect(cloudEventsDefaults(docWith(), { ...message, contentType: "avro/binary" }, ctx()).datacontenttype).toBe("avro/binary");
  });
});
