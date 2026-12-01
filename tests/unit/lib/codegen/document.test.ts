import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { codegenInputFor, prepareCodegenDocument } from "@/lib/codegen/document";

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
  it("rewrites the refs of a published payload, which point into the message (#/components/messages/<m>/payload/schema/$defs/X)", () => {
    const rebased = stringify({
      asyncapi: "3.1.0",
      info: { title: "OrderShipped", version: "1.0.0" },
      components: {
        messages: {
          OrderShipped: {
            name: "OrderShipped",
            payload: {
              schemaFormat: "application/schema+json;version=2020-12",
              schema: {
                type: "object",
                properties: {
                  customer: { $ref: "#/components/messages/OrderShipped/payload/schema/$defs/Customer" },
                  lines: { type: "array", items: { $ref: "#/components/messages/OrderShipped/payload/schema/$defs/OrderLine" } },
                },
                $defs: {
                  Customer: { type: "object", properties: { shippingAddress: { $ref: "#/components/messages/OrderShipped/payload/schema/$defs/Address" } } },
                  Address: { type: "object", properties: { city: { type: "string" } } },
                  OrderLine: { type: "object", properties: { sku: { type: "string" } } },
                },
              },
            },
          },
        },
      },
    });
    const doc = parse(prepareCodegenDocument(rebased, { payloadNames: { OrderShipped: "Order" } }).yaml);
    expect(doc.components.schemas.Order.properties.customer).toEqual({ $ref: "#/components/schemas/Customer" });
    expect(doc.components.schemas.Order.properties.lines.items).toEqual({ $ref: "#/components/schemas/OrderLine" });
    expect(doc.components.schemas.Customer.properties.shippingAddress).toEqual({ $ref: "#/components/schemas/Address" });
    // No ref is left pointing at the payload's former $defs (a generator would type the property as Object).
    expect(JSON.stringify(doc)).not.toContain("/payload/schema/$defs/");
  });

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

  it("points a recursive root's self-reference at its hoisted schema (#, or the rebased payload pointer)", () => {
    const yaml = stringify({ asyncapi: "3.0.0", components: { messages: { Cat: { name: "Cat", payload: { schemaFormat: "application/schema+json;version=2020-12", schema: {
      title: "Node", type: "object",
      properties: { root: { $ref: "#/components/messages/Cat/payload/schema" }, parent: { $ref: "#" }, kids: { type: "array", items: { $ref: "#/components/messages/Cat/payload/schema/$defs/Leaf" } } },
      $defs: { Leaf: { type: "object", properties: { up: { $ref: "#/components/messages/Cat/payload/schema" } } } },
    } } } } } });
    const schemas = (parse(prepareCodegenDocument(yaml, {}).yaml) as { components: { schemas: Record<string, { properties: Record<string, { $ref?: string; items?: { $ref: string } }> }> } }).components.schemas;
    expect(schemas.Node.properties.root.$ref).toBe("#/components/schemas/Node");
    expect(schemas.Node.properties.parent.$ref).toBe("#/components/schemas/Node");
    expect(schemas.Node.properties.kids.items!.$ref).toBe("#/components/schemas/Leaf");
    expect(schemas.Leaf.properties.up.$ref).toBe("#/components/schemas/Node");
  });

  it("keeps non-JSON-Schema payloads in their format", () => {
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

describe("codegenInputFor", () => {
  const published = `asyncapi: 3.1.0
info: { title: OrderPlaced, version: 1.0.0 }
components:
  messages:
    OrderPlaced:
      payload:
        schemaFormat: application/schema+json;version=draft-07
        schema: { title: OrderPlaced, type: object, properties: { orderId: { type: string } } }
`;
  it("gives Modelina named schemas declared as AsyncAPI 3.0.0, which is the newest it reads", () => {
    const doc = parse(codegenInputFor("modelina", published, {})!);
    expect(doc.asyncapi).toBe("3.0.0");
    expect(doc.components.schemas.OrderPlaced).toMatchObject({ type: "object" });
    expect(doc.components.messages.OrderPlaced.payload).toEqual({ $ref: "#/components/schemas/OrderPlaced" });
  });
  it("keeps the version for ZenWave and gives templates the published document", () => {
    expect(parse(codegenInputFor("zenwave", published, {})!).asyncapi).toBe("3.1.0");
    expect(codegenInputFor("asyncapi-template", published, {})).toBeUndefined();
  });
});
