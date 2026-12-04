import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { avroNamedTypeFiles, avroPayloads, withJavaPackages } from "@/lib/codegen/avro-files";
import { createAsyncApiParser } from "@/lib/event-specs/validation/parser-core";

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

  it("honours an explicit empty (null) namespace and qualifies { type: Name } references", () => {
    const files = avroNamedTypeFiles([{ message: "M", schema: { type: "record", name: "Outer", namespace: "x.y", fields: [
      { name: "plain", type: { type: "record", name: "Plain", namespace: "", fields: [] } },
      { name: "again", type: { type: "Outer" } },
    ] } }]);
    expect([...files.keys()].sort()).toEqual(["Plain.avsc", "x.y.Outer.avsc"]);
    const outer = JSON.parse(files.get("x.y.Outer.avsc")!);
    expect(outer.fields).toEqual([{ name: "plain", type: "Plain" }, { name: "again", type: { type: "x.y.Outer" } }]);
    expect(JSON.parse(files.get("Plain.avsc")!)).not.toHaveProperty("namespace");
  });

  it("refuses a type name that is not an Avro name (it would become a file path)", () => {
    expect(() => avroNamedTypeFiles([{ message: "M", schema: { type: "record", name: "Evil", namespace: "../../tmp", fields: [] } }])).toThrow(/not a valid Avro full name/);
  });

  it("moves each entity's records to its Java package, nested types with it, without aliasing the old name", () => {
    const schema = { type: "record", name: "Order", namespace: "Acme.Payments.Checkout", fields: [
      { name: "line", type: { type: "record", name: "OrderLine", fields: [{ name: "tier", type: { type: "enum", name: "Tier", symbols: ["A"] } }] } },
      { name: "again", type: ["null", "OrderLine"] },
      { name: "money", type: { type: "record", name: "Money", namespace: "Acme.Shared", fields: [] } },
      { name: "other", type: { type: "record", name: "Unowned", namespace: "org.ext", fields: [] } },
    ] };
    const packages: Record<string, string> = { Order: "com.acme.payments.checkout.order", Money: "com.acme.shared.money" };
    const { schema: out, renamed } = withJavaPackages(schema, (n) => packages[n]);
    const files = avroNamedTypeFiles([{ message: "M", schema: out }]);
    expect([...files.keys()].sort()).toEqual(["com.acme.payments.checkout.order.Order.avsc", "com.acme.payments.checkout.order.OrderLine.avsc", "com.acme.payments.checkout.order.Tier.avsc", "com.acme.shared.money.Money.avsc", "org.ext.Unowned.avsc"]);
    const order = JSON.parse(files.get("com.acme.payments.checkout.order.Order.avsc")!);
    expect(order).not.toHaveProperty("aliases");
    expect(order.fields[1].type).toEqual(["null", "com.acme.payments.checkout.order.OrderLine"]);
    expect(renamed).toContainEqual(["Acme.Shared.Money", "com.acme.shared.money.Money"]);
    expect(renamed.some(([from]) => from === "org.ext.Unowned")).toBe(false);
  });

  it("writes a schema the AsyncAPI parser accepts (its Avro meta-schema allows only simple names in aliases)", async () => {
    const schema = { type: "record", name: "AccountActivationDecisionData", namespace: "Acme.Policy", fields: [
      { name: "new_decision", type: { type: "enum", name: "NewDecision", symbols: ["APPROVED", "DECLINED"] } },
      { name: "old_decision", type: ["null", { type: "enum", name: "OldDecision", symbols: ["APPROVED", "DECLINED"] }], default: null },
    ] };
    const { schema: out, renamed } = withJavaPackages(schema, (n) => (n === "AccountActivationDecisionData" ? "com.acme.policy" : undefined));
    expect(renamed.length).toBeGreaterThan(0);
    const document = JSON.stringify({
      asyncapi: "3.0.0", info: { title: "t", version: "1" },
      components: { messages: { AccountActivationDecisionEvent: { payload: { schemaFormat: "application/vnd.apache.avro;version=1.9.0", schema: out } } } },
    });
    const { diagnostics } = await createAsyncApiParser().parse(document);
    expect(diagnostics.filter((d) => d.severity === 0).map((d) => `${d.path.join("/")}: ${d.message}`)).toEqual([]);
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
