import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { avroNamedTypeFiles, avroPayloads } from "@/lib/codegen/avro-files";

const orderLine = { type: "record", name: "OrderLine", fields: [{ name: "sku", type: "string" }] };
const order = {
  type: "record", name: "Order", namespace: "com.acme.orders.order",
  fields: [
    { name: "orderId", type: "string" },
    { name: "customer", type: { type: "record", name: "Customer", namespace: "com.acme.orders.customer", fields: [
      { name: "tier", type: { type: "enum", name: "Tier", symbols: ["Bronze", "Gold"] } },
      { name: "previousTier", type: ["null", "Tier"], default: null },
    ] } },
    { name: "lines", type: { type: "array", items: orderLine } },
    { name: "amounts", type: { type: "map", values: { type: "bytes", logicalType: "decimal", precision: 12, scale: 2 } } },
  ],
};
const files = (payloads: Array<{ message: string; schema: unknown }>) => Object.fromEntries([...avroNamedTypeFiles(payloads)].map(([k, v]) => [k, JSON.parse(v)]));

describe("avroNamedTypeFiles", () => {
  it("writes every named type once, in its namespace, and refers to nested ones by full name", () => {
    const out = files([{ message: "OrderPlaced", schema: order }]);
    expect(Object.keys(out).sort()).toEqual(["com.acme.orders.customer.Customer.avsc", "com.acme.orders.customer.Tier.avsc", "com.acme.orders.order.Order.avsc", "com.acme.orders.order.OrderLine.avsc"]);
    expect(out["com.acme.orders.order.Order.avsc"].fields.map((f: { type: unknown }) => f.type)).toEqual([
      "string", "com.acme.orders.customer.Customer", { type: "array", items: "com.acme.orders.order.OrderLine" }, { type: "map", values: { type: "bytes", logicalType: "decimal", precision: 12, scale: 2 } },
    ]);
    // A bare name inside a record means the record's namespace (Avro's rule); a nested type without a namespace inherits it.
    expect(out["com.acme.orders.customer.Customer.avsc"].fields[1].type).toEqual(["null", "com.acme.orders.customer.Tier"]);
    expect(out["com.acme.orders.customer.Tier.avsc"]).toMatchObject({ type: "enum", name: "Tier", namespace: "com.acme.orders.customer" });
  });

  it("keeps one file when two messages embed the same type (the compiler refuses a redefinition)", () => {
    const out = files([{ message: "OrderPlaced", schema: order }, { message: "OrderLineAdded", schema: { ...orderLine, namespace: "com.acme.orders.order" } }]);
    expect(Object.keys(out).filter((k) => k.endsWith("OrderLine.avsc"))).toEqual(["com.acme.orders.order.OrderLine.avsc"]);
  });

  it("treats copies that differ only in doc as one type and keeps the documented one (an embedded record carries no doc)", () => {
    const documented = { ...orderLine, namespace: "com.acme.orders.order", doc: "One product line on an order." };
    for (const payloads of [
      [{ message: "OrderPlaced", schema: order }, { message: "OrderLineAdded", schema: documented }],
      [{ message: "OrderLineAdded", schema: documented }, { message: "OrderPlaced", schema: order }],
    ]) {
      expect(files(payloads)["com.acme.orders.order.OrderLine.avsc"].doc).toBe("One product line on an order.");
    }
  });

  it("refuses one full name defined two ways, naming both messages", () => {
    const other = { ...orderLine, namespace: "com.acme.orders.order", fields: [{ name: "sku", type: "string" }, { name: "qty", type: "int" }] };
    expect(() => avroNamedTypeFiles([{ message: "OrderPlaced", schema: order }, { message: "OrderLineAdded", schema: other }])).toThrow(/com\.acme\.orders\.order\.OrderLine is defined differently by messages OrderPlaced and OrderLineAdded/);
  });
});

describe("avroPayloads", () => {
  it("reads the Avro payloads of the document (object or JSON text) and leaves the others", () => {
    const yaml = stringify({ asyncapi: "3.1.0", components: { messages: {
      A: { payload: { schemaFormat: "application/vnd.apache.avro+json;version=1.9.0", schema: orderLine } },
      B: { payload: { schemaFormat: "application/vnd.apache.avro+json;version=1.9.0", schema: JSON.stringify(orderLine) } },
      C: { payload: { schemaFormat: "application/schema+json;version=2020-12", schema: { type: "object" } } },
    } } });
    expect(avroPayloads(yaml)).toEqual([{ message: "A", schema: orderLine }, { message: "B", schema: orderLine }]);
  });
});
