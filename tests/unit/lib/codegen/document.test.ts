import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { prepareCodegenDocument } from "@/lib/codegen/document";

const published = stringify({
  asyncapi: "3.0.0",
  info: { title: "OrderPlaced", version: "1.0.0" },
  channels: { orderPlaced: { address: "commerce.checkout.order-placed", messages: { OrderPlaced: { $ref: "#/components/messages/OrderPlaced" } } } },
  operations: { publish: { action: "send", channel: { $ref: "#/channels/orderPlaced" }, messages: [{ $ref: "#/channels/orderPlaced/messages/OrderPlaced" }] } },
  components: {
    messages: {
      OrderPlaced: {
        name: "OrderPlaced", contentType: "application/json",
        payload: {
          schemaFormat: "application/schema+json;version=draft-07",
          schema: {
            title: "OrderPlaced", type: "object",
            properties: { orderId: { type: "string" }, total: { $ref: "#/$defs/Money" }, lines: { type: "array", items: { $ref: "#/$defs/OrderLine" } } },
            $defs: {
              Money: { type: "object", properties: { amount: { type: "string" } } },
              OrderLine: { type: "object", properties: { price: { $ref: "#/$defs/Money" } } },
            },
          },
        },
      },
      Legacy: { name: "Legacy", payload: { schemaFormat: "application/vnd.apache.avro+json;version=1.9.0", schema: { type: "record", name: "Legacy", fields: [] } } },
    },
  },
});

describe("prepareCodegenDocument", () => {
  it("hoists JSON Schema payloads and their $defs into components.schemas and rewrites refs", () => {
    const { yaml, payloadSchemas } = prepareCodegenDocument(published, { payloadNames: { OrderPlaced: "OrderPlaced" } });
    const doc = parse(yaml);
    expect(doc.components.messages.OrderPlaced.payload).toEqual({ $ref: "#/components/schemas/OrderPlaced" });
    expect(Object.keys(doc.components.schemas).sort()).toEqual(["Money", "OrderLine", "OrderPlaced"]);
    expect(doc.components.schemas.OrderPlaced.properties.total).toEqual({ $ref: "#/components/schemas/Money" });
    expect(doc.components.schemas.OrderLine.properties.price).toEqual({ $ref: "#/components/schemas/Money" });
    expect(doc.components.schemas.OrderPlaced.$defs).toBeUndefined();
    expect(payloadSchemas).toEqual({ OrderPlaced: "OrderPlaced" });
  });

  it("leaves non-JSON-Schema payloads alone", () => {
    const doc = parse(prepareCodegenDocument(published, {}).yaml);
    expect(doc.components.messages.Legacy.payload.schemaFormat).toMatch(/avro/);
  });

  it("puts each owned schema in its owner's Java package", () => {
    const doc = parse(prepareCodegenDocument(published, { javaPackages: { OrderPlaced: "com.acme.commerce.checkout.orderplaced", Money: "com.acme.finance.billing.money" } }).yaml);
    expect(doc.components.schemas.OrderPlaced.javaType).toBe("com.acme.commerce.checkout.orderplaced.OrderPlaced");
    expect(doc.components.schemas.Money.javaType).toBe("com.acme.finance.billing.money.Money");
    expect(doc.components.schemas.OrderLine.javaType).toBeUndefined();
  });

  it("keeps a nested definition in place when its name collides with a different hoisted schema", () => {
    const colliding = parse(published);
    colliding.components.schemas = { Money: { type: "string" } };
    const doc = parse(prepareCodegenDocument(stringify(colliding), {}).yaml);
    expect(doc.components.schemas.Money).toEqual({ type: "string" });
    expect(doc.components.schemas.OrderPlaced.$defs.Money).toBeDefined();
    expect(doc.components.schemas.OrderPlaced.properties.total).toEqual({ $ref: "#/components/schemas/OrderPlaced/$defs/Money" });
  });

  it("hoists a definition shared by two messages once", () => {
    const two = parse(published);
    two.components.messages.Refund = { name: "Refund", payload: { schemaFormat: "application/schema+json;version=draft-07", schema: { title: "Refund", type: "object", properties: { amount: { $ref: "#/$defs/Money" } }, $defs: { Money: two.components.messages.OrderPlaced.payload.schema.$defs.Money } } } };
    const doc = parse(prepareCodegenDocument(stringify(two), {}).yaml);
    expect(doc.components.schemas.Refund.properties.amount).toEqual({ $ref: "#/components/schemas/Money" });
    expect(doc.components.schemas.Refund.$defs).toBeUndefined();
  });

  it("is deterministic", () => {
    expect(prepareCodegenDocument(published, {}).yaml).toBe(prepareCodegenDocument(published, {}).yaml);
  });
});
