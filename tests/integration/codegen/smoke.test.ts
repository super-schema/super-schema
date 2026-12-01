// Runs every catalog generator for real against an AsyncAPI 3.0 fixture. Skipped unless CODEGEN_TOOLKIT points at an
// installed toolkit (scripts/install-codegen-toolkit.sh). A generator that is not installed is reported, not failed:
// only installed generators must produce deterministic, non-empty output.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getCodegenCatalog } from "@/lib/codegen/catalog";
import { LocalGeneratorRunner } from "@/lib/codegen/local-runner";
import { applyDerivedPackages } from "@/lib/codegen/settings";
import { codegenInputFor } from "@/lib/codegen/document";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

const toolkit = process.env.CODEGEN_TOOLKIT;
const runner = new LocalGeneratorRunner(toolkit);
const asyncapiYaml = readFileSync(path.join(__dirname, "../../fixtures/codegen/account-changed.asyncapi.yaml"), "utf8");
const availability = toolkit ? await runner.availability(getCodegenCatalog().map((e) => e.id)) : {};
const defaults = (fields: { key: string; default: string | boolean }[]) => Object.fromEntries(fields.map((f) => [f.key, f.default]));

describe.skipIf(!toolkit)("code generator smoke tests", () => {
  for (const entry of getCodegenCatalog()) {
    it.runIf(availability[entry.id]?.available)(`${entry.id} generates deterministic output`, async () => {
      // Package options are derived in the real flow (applyDerivedPackages); derive them from a fixed package here.
      const packages = { java: "com.example.smoke", kotlin: "com.example.smoke", go: "smoke" };
      const { options } = applyDerivedPackages({ entry, options: entry.options.parse(defaults(entry.fields)) }, { event: packages, payload: packages });
      const run = () => runner.run({ entry, options, asyncapiYaml, sourceDateEpoch: 1700000000, deadline: Date.now() + 240_000 });
      const first = await run();
      expect(first.files.length).toBeGreaterThan(0);
      expect(await run()).toEqual(first);
    }, 600_000);
  }
});

// The published shape: inline multi-format payloads whose shared entities sit in $defs (src/lib/event-specs/assemble.ts).
const publishedShape = `asyncapi: 3.0.0
info: { title: OrderPlaced, version: 1.0.0 }
channels:
  orderPlaced:
    address: commerce.checkout.order-placed
    messages:
      OrderPlaced: { $ref: '#/components/messages/OrderPlaced' }
operations:
  publishOrderPlaced:
    action: send
    channel: { $ref: '#/channels/orderPlaced' }
    messages: [ { $ref: '#/channels/orderPlaced/messages/OrderPlaced' } ]
components:
  messages:
    OrderPlaced:
      name: OrderPlaced
      contentType: application/json
      payload:
        schemaFormat: application/schema+json;version=draft-07
        schema:
          title: OrderPlaced
          type: object
          properties:
            orderId: { type: string }
            total: { $ref: '#/$defs/Money' }
          $defs:
            Money:
              type: object
              properties:
                amount: { type: string }
                currency: { type: string }
`;

describe.skipIf(!availability["code"]?.available)("shared entities in their owner's package (code generator)", () => {
  it("generates each owned schema in its owner's package and the messaging code against them, in one run", async () => {
    const { prepareCodegenDocument } = await import("@/lib/codegen/document");
    const { codegenEntry } = await import("@/lib/codegen/catalog");
    const { yaml } = prepareCodegenDocument(publishedShape, { payloadNames: { OrderPlaced: "OrderPlaced" }, javaPackages: { OrderPlaced: "com.acme.commerce.checkout.orderplaced", Money: "com.acme.finance.billing.money" } });
    const code = codegenEntry("code")!;
    const out = await runner.run({ entry: code, options: code.options.parse({ apiPackage: "com.acme.commerce.checkout.orderplaced", modelPackage: "com.acme.commerce.checkout.orderplaced" }), asyncapiYaml: yaml, sourceDateEpoch: 1700000000, deadline: Date.now() + 240_000 });
    const paths = out.files.map((f) => f.path);
    // Models, from the first step.
    expect(paths).toEqual(expect.arrayContaining(["src/main/java/com/acme/commerce/checkout/orderplaced/OrderPlaced.java", "src/main/java/com/acme/finance/billing/money/Money.java"]));
    expect(out.files.find((f) => f.path.endsWith("/OrderPlaced.java"))!.content).toContain("import com.acme.finance.billing.money.Money;");
    // Messaging code, from the second step, importing those models.
    expect(out.files.some((f) => f.content.includes("import com.acme.commerce.checkout.orderplaced.*;"))).toBe(true);
    expect(paths.length).toBeGreaterThan(2);
  }, 600_000);
});

describe.skipIf(!availability["code"]?.available)("header value sources (code generator)", () => {
  it("ships an interceptor that keeps caller values, fills absent headers from their sources and rejects a missing required one", async () => {
    const headerYaml = readFileSync(path.join(__dirname, "../../fixtures/codegen/header-sources.asyncapi.yaml"), "utf8");
    const { codegenEntry } = await import("@/lib/codegen/catalog");
    const code = codegenEntry("code")!;
    const out = await runner.run({ entry: code, options: code.options.parse({ apiPackage: "com.acme.orders", modelPackage: "com.acme.orders" }), asyncapiYaml: headerYaml, sourceDateEpoch: 1700000000, deadline: Date.now() + 240_000 });
    const file = (suffix: string) => out.files.find((f) => f.path.endsWith(suffix));
    const interceptor = file("/OrderPlacedHeaderSourcesInterceptor.java")?.content ?? "";
    expect(interceptor).toContain('@GlobalChannelInterceptor(patterns = { "publish-order-placed-out-0" })');
    // Payload expression, UUID and time suppliers, a named supplier bean, constants and defaults.
    expect(interceptor).toContain('fillAbsent(builder, headers, "tenantId", () -> fromPayload(message.getPayload(), "tenantId"));');
    expect(interceptor).toContain('"ce_id", () -> java.util.UUID.randomUUID().toString()');
    expect(interceptor).toContain("java.time.OffsetDateTime.now(java.time.ZoneOffset.UTC)");
    expect(interceptor).toContain('fromSupplier("tracingIdSupplier", "');
    expect(interceptor).toContain('"ce_type", () -> "com.acme.order-placed"');
    // A required header with no source is enforced.
    expect(interceptor).toContain('REQUIRED = { "tenantId", "ce_id", "caller" }');
    expect(interceptor).toContain('"Missing required header "');
    // ZenWave's own header code must not run for sources: it would overwrite a caller's value.
    const contract = file("/DefaultServiceEventsProducer.java")?.content ?? "";
    expect(contract).toContain("OrderPlacedHeaders tenantId(String tenantId)"); // every header stays an optional argument
    expect(contract).not.toContain("_runtimeheaders");
    expect(contract).not.toContain("$cloudEventsIdSupplier");
    expect(contract).not.toContain("$message.payload");
  }, 600_000);
});

// Avro payloads (formerly KD-048): two messages that embed the same record, no operations (models only), as an event is published.
const avroShape = `asyncapi: 3.1.0
info: { title: OrderPlaced, version: 1.1.0_snapshot }
components:
  messages:
    OrderPlaced:
      name: OrderPlaced
      payload:
        schemaFormat: application/vnd.apache.avro+json;version=1.9.0
        schema:
          type: record
          name: Order
          namespace: com.acme.orders.order
          fields:
            - { name: orderId, type: string }
            - { name: total, type: { type: bytes, logicalType: decimal, precision: 12, scale: 2 } }
            - name: customer
              type: { type: record, name: Customer, namespace: com.acme.orders.customer, fields: [ { name: email, type: string } ] }
            - name: lines
              type: { type: array, items: { type: record, name: OrderLine, fields: [ { name: sku, type: string } ] } }
    OrderLineAdded:
      name: OrderLineAdded
      payload:
        schemaFormat: application/vnd.apache.avro+json;version=1.9.0
        schema: { type: record, name: OrderLine, namespace: com.acme.orders.order, fields: [ { name: sku, type: string } ] }
`;

describe.skipIf(!availability["code"]?.available)("Avro payloads (code generator)", () => {
  it("compiles each Avro record once, in its Avro namespace, with String and BigDecimal fields", async () => {
    const { prepareCodegenDocument } = await import("@/lib/codegen/document");
    const { codegenEntry } = await import("@/lib/codegen/catalog");
    const code = codegenEntry("code")!;
    const { yaml } = prepareCodegenDocument(avroShape, {});
    const run = () => runner.run({ entry: code, options: code.options.parse({ modelPackage: "com.acme.orders" }), asyncapiYaml: yaml, sourceDateEpoch: 1700000000, deadline: Date.now() + 240_000 });
    const out = await run();
    expect(out.files.map((f) => f.path).sort()).toEqual([
      "src/main/java/com/acme/orders/customer/Customer.java",
      "src/main/java/com/acme/orders/order/Order.java",
      "src/main/java/com/acme/orders/order/OrderLine.java",
    ]);
    const order = out.files.find((f) => f.path.endsWith("/Order.java"))!.content;
    expect(order).toContain("private java.lang.String orderId;");
    expect(order).toContain("private java.math.BigDecimal total;");
    expect(order).toContain("private com.acme.orders.customer.Customer customer;");
    expect(await run()).toEqual(out);
  }, 600_000);
});

// Every offered generator on the contract shapes previews hand it, prepared exactly as a preview prepares them (codegenInputFor).
// Messages-only contracts and Avro payloads are what "Validate and preview" failed on for Modelina (no models: the whole step failed).
const messagesOnly = (yaml: string) => { const doc = parseYaml(yaml) as Record<string, unknown>; delete doc.channels; delete doc.operations; return stringifyYaml(doc); };
// Published event documents are AsyncAPI 3.1.0 (docs/specification-versions.md), with a payload's local refs rebased onto its message.
const published31 = publishedShape.replace(/^asyncapi: 3\.0\.0$/m, "asyncapi: 3.1.0").replace("'#/$defs/Money'", "'#/components/messages/OrderPlaced/payload/schema/$defs/Money'");
const shapes: Record<string, string> = {
  "JSON Schema payload with operations": published31,
  "JSON Schema payload, messages only": messagesOnly(published31),
  "Avro payload, messages only": readFileSync(path.join(__dirname, "../../fixtures/codegen/avro-messages-only.asyncapi.yaml"), "utf8"),
};
describe.skipIf(!toolkit)("every verified generator on the published contract shapes", () => {
  const packages = { java: "com.example.smoke", kotlin: "com.example.smoke", go: "smoke" };
  for (const entry of getCodegenCatalog().filter((e) => e.verified)) for (const [shape, yaml] of Object.entries(shapes)) {
    it.runIf(availability[entry.id]?.available)(`${entry.id}: ${shape}`, async () => {
      const { options } = applyDerivedPackages({ entry, options: entry.options.parse(defaults(entry.fields)) }, { event: packages, payload: packages });
      const out = await runner.run({ entry, options, asyncapiYaml: codegenInputFor(entry.engine, yaml, {}) ?? yaml, sourceDateEpoch: 1700000000, deadline: Date.now() + 240_000 });
      expect(out.files.length).toBeGreaterThan(0);
      if (entry.engine === "modelina") {
        expect(out.files.map((f) => f.path).join(" ")).not.toMatch(/anonymous/i);
        expect(out.files.every((f) => f.content.trim().length > 40), "no empty models").toBe(true);
      }
    }, 600_000);
  }
});
