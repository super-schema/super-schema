// Runs every catalog generator for real against an AsyncAPI 3.0 fixture. Skipped unless CODEGEN_TOOLKIT points at an
// installed toolkit (scripts/install-codegen-toolkit.sh). A generator that is not installed is reported, not failed:
// only installed generators must produce deterministic, non-empty output.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getCodegenCatalog } from "@/lib/codegen/catalog";
import { LocalGeneratorRunner } from "@/lib/codegen/local-runner";
import { applyDerivedPackages } from "@/lib/codegen/settings";

const toolkit = process.env.CODEGEN_TOOLKIT;
const runner = new LocalGeneratorRunner(toolkit);
const asyncapiYaml = readFileSync(path.join(__dirname, "../../fixtures/codegen/account-changed.asyncapi.yaml"), "utf8");
const availability = toolkit ? await runner.availability(getCodegenCatalog().map((e) => e.id)) : {};
const defaults = (fields: { key: string; default: string | boolean }[]) => Object.fromEntries(fields.map((f) => [f.key, f.default]));

describe.skipIf(!toolkit)("code generator smoke tests", () => {
  for (const entry of getCodegenCatalog()) {
    it.runIf(availability[entry.id]?.available)(`${entry.id} generates deterministic output`, async () => {
      // Package options are derived in the real flow (applyDerivedPackages); derive them from a fixed package here.
      const packages = { java: "com.example.smoke", kotlin: "com.example.smoke", csharp: "Example.Smoke", go: "smoke", php: "Example.Smoke" };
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
