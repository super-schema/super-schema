import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { codegenEntry } from "@/lib/codegen/catalog";
import { commandsFor } from "@/lib/codegen/commands";
import { type MessageRule, headerHelperFiles, headerRules, renderInterceptor, withoutRuntimeExpressions } from "@/lib/codegen/header-helper";

const yaml = readFileSync(path.join(__dirname, "../../../fixtures/codegen/header-sources.asyncapi.yaml"), "utf8");
const plain = readFileSync(path.join(__dirname, "../../../fixtures/codegen/account-changed.asyncapi.yaml"), "utf8");

describe("headerRules", () => {
  it("reads each header's fill and required flag from the effective headers", () => {
    const [rule] = headerRules(yaml);
    expect(rule).toMatchObject({ message: "OrderPlaced", operations: ["publishOrderPlaced"] });
    const by = Object.fromEntries(rule.headers.map((h) => [h.name, h]));
    expect(by.tenantId).toEqual({ name: "tenantId", required: true, fill: { kind: "payload", parts: ["tenantId"] } });
    expect(by.ce_id.fill).toEqual({ kind: "uuid" });
    expect(by.ce_time.fill).toEqual({ kind: "time" });
    expect(by.trace.fill).toEqual({ kind: "supplier", name: "tracingIdSupplier" });
    expect(by.ce_specversion.fill).toEqual({ kind: "value", java: '"1.0"', constant: true });
    expect(by.region.fill).toEqual({ kind: "value", java: '"eu"', constant: false });
    expect(by.caller).toEqual({ name: "caller", required: true, fill: { kind: "none" } });
  });

  it("produces nothing for a contract without header sources", () => {
    expect(headerRules(plain)).toEqual([]);
    expect(headerHelperFiles({ asyncapiYaml: plain, pkg: "a.b", generated: [] })).toEqual({ files: [], notes: [] });
    expect(headerRules("not: [valid")).toEqual([]);
  });

  it("unescapes pointer tokens", () => {
    const doc = yaml.replace("$message.payload#/tenantId", "$message.payload#/a~1b/x~0y");
    expect(headerRules(doc)[0].headers.find((h) => h.name === "tenantId")!.fill).toEqual({ kind: "payload", parts: ["a/b", "x~y"] });
  });
});

describe("withoutRuntimeExpressions", () => {
  it("hides every header expression from ZenWave and keeps default and const", () => {
    const out = withoutRuntimeExpressions(yaml)!;
    expect(out).not.toContain("x-runtime-expression");
    const props = (parse(out) as any).components.messages.OrderPlaced.headers.properties;
    expect(props.region.default).toBe("eu");
    expect(props.ce_specversion.const).toBe("1.0");
  });
  it("is null when there is nothing to hide", () => { expect(withoutRuntimeExpressions(plain)).toBeNull(); });
});

describe("renderInterceptor and headerHelperFiles", () => {
  it("attaches to the binding named by the generated producer and lets the caller win", () => {
    const generated = [{ path: "src/main/java/a/b/DefaultXProducer.java", content: 'public String publishOrderPlacedBindingName = "custom-out-0";' }];
    const [file] = headerHelperFiles({ asyncapiYaml: yaml, pkg: "a.b", generated }).files;
    expect(file.path).toBe("src/main/java/a/b/OrderPlacedHeaderSourcesInterceptor.java");
    expect(file.content).toContain('patterns = { "custom-out-0" }');
    expect(file.content).toContain("if (headers.get(name) != null) {\n\t\t\treturn;");
    expect(file.content).toContain('throw new IllegalStateException("Missing required header " + name);');
  });
  it("falls back to ZenWave's naming for the binding, and writes to the source root without a package", () => {
    const [file] = headerHelperFiles({ asyncapiYaml: yaml, pkg: "", generated: [] }).files;
    expect(file.path).toBe("src/main/java/OrderPlacedHeaderSourcesInterceptor.java");
    expect(file.content).toContain('patterns = { "publish-order-placed-out-0" }');
    expect(file.content.startsWith("package")).toBe(false);
  });
  it("escapes header names and values into Java literals", () => {
    const { source } = renderInterceptor({ pkg: "p", bindings: ["b"], rule: { message: "M", operations: [], headers: [{ name: 'x"y', required: false, fill: { kind: "value", java: '"a\\"b"', constant: false } }] } });
    expect(source).toContain('"x\\"y"');
  });
  describe("Javadoc of the message key", () => {
    const javadoc = (message: string) => {
      const { source } = renderInterceptor({ pkg: "p", bindings: ["b"], rule: { message, operations: [], headers: [] } });
      const start = source.indexOf("/**");
      const end = source.indexOf("*/", start + 3);
      return { block: source.slice(start, end + 2), after: source.slice(end + 2) };
    };
    it("a backslash before a closing sequence cannot close the comment early", () => {
      const { block, after } = javadoc("x*\\/ y");
      expect(block).not.toContain("\\");
      expect(block).toContain("Header value sources of x");
      expect(block).toContain("A header the caller supplied");
      expect(after.startsWith("\n@Component")).toBe(true);
    });
    it("a closing sequence is broken up and no backslash survives", () => {
      const { block, after } = javadoc("a*/b");
      expect(block).not.toContain("\\");
      expect(block).toContain("a* /b");
      expect(after.startsWith("\n@Component")).toBe(true);
    });
    it("line terminators collapse onto one line", () => {
      const { block } = javadoc("a\r\nb\u2028c\u2029d");
      expect(block.split("\n").find((l) => l.includes("Header value sources of"))).toContain("a b c d");
    });
  });
});

describe("commandsFor messagingInput", () => {
  it("gives only the steps that need operations the stripped document", () => {
    const p = { toolkit: "/t", input: "/w/in.yaml", out: "/w/out" };
    const { commands } = commandsFor(codegenEntry("code")!, { role: "provider" }, p, { hasOperations: true, messagingInput: "/w/messaging.yaml" });
    expect(commands[0].args).toContain("apiFile=/w/in.yaml");
    expect(commands[1].args).toContain("apiFile=/w/messaging.yaml");
  });
});

const twoMessages = `asyncapi: 3.0.0
info: { title: T, version: 1.0.0 }
channels:
  orders:
    address: orders
    messages:
      OrderPlaced: { $ref: '#/components/messages/OrderPlaced' }
      OrderCancelled: { $ref: '#/components/messages/OrderCancelled' }
operations:
  publishOrders:
    action: send
    channel: { $ref: '#/channels/orders' }
    messages: [ { $ref: '#/channels/orders/messages/OrderPlaced' }, { $ref: '#/channels/orders/messages/OrderCancelled' } ]
components:
  messages:
    OrderPlaced:
      payload: { $ref: '#/components/schemas/OrderPlaced' }
      headers:
        type: object
        properties:
          ce_id: { type: string, x-runtime-expression: '$cloudEventsIdSupplier' }
    OrderCancelled:
      payload: { $ref: '#/components/schemas/OrderCancelled' }
      headers:
        type: object
        required: [caller]
        properties:
          caller: { type: string }
  schemas:
    OrderPlaced: { type: object, properties: { id: { type: string } } }
    OrderCancelled: { type: object, properties: { id: { type: string } } }
`;
const generatedModels = [{ path: "src/main/java/a/m/OrderPlaced.java", content: "" }, { path: "src/main/java/a/m/OrderCancelled.java", content: "" }];

describe("messages sharing a channel", () => {
  it("scopes each interceptor to its payload class and enforces a required caller header in an event that has a source elsewhere", () => {
    const files = headerHelperFiles({ asyncapiYaml: twoMessages, pkg: "a.b", modelPackage: "a.m", generated: generatedModels }).files;
    const by = Object.fromEntries(files.map((f) => [path.basename(f.path), f.content]));
    expect(Object.keys(by).sort()).toEqual(["OrderCancelledHeaderSourcesInterceptor.java", "OrderPlacedHeaderSourcesInterceptor.java"]);
    expect(by["OrderPlacedHeaderSourcesInterceptor.java"]).toContain("if (!(message.getPayload() instanceof a.m.OrderPlaced)) {\n\t\t\treturn message;");
    expect(by["OrderCancelledHeaderSourcesInterceptor.java"]).toContain("instanceof a.m.OrderCancelled");
    expect(by["OrderCancelledHeaderSourcesInterceptor.java"]).toContain('REQUIRED = { "caller" }');
    expect(by["OrderPlacedHeaderSourcesInterceptor.java"]).not.toContain('"caller"');
  });
  it("a sole message on its binding with an unknown payload class gets an unscoped interceptor", () => {
    const sole = twoMessages.replace(", { $ref: '#/channels/orders/messages/OrderCancelled' }", "");
    expect(sole).toContain("messages: [ { $ref: '#/channels/orders/messages/OrderPlaced' } ]");
    const { files, notes } = headerHelperFiles({ asyncapiYaml: sole, pkg: "a.b", modelPackage: "a.m", generated: [] });
    expect(files).toHaveLength(1);
    expect(files[0].content).not.toContain("message.getPayload() instanceof");
    expect(notes).toEqual([]);
  });
  it("a binding shared by messages with unknown payload classes gets no interceptor, and a note says why", () => {
    const { files, notes } = headerHelperFiles({ asyncapiYaml: twoMessages, pkg: "a.b", modelPackage: "a.m", generated: [] });
    expect(files).toEqual([]);
    expect(notes).toEqual([
      "Header sources not applied to OrderPlaced: its payload class could not be determined and its channel carries other messages",
      "Header sources not applied to OrderCancelled: its payload class could not be determined and its channel carries other messages",
    ]);
  });
  it("two operations on one channel use separate bindings, so each message is alone on its own", () => {
    const split = twoMessages.replace(/  publishOrders:[\s\S]*?\ncomponents/, `  publishOrderPlaced:
    action: send
    channel: { $ref: '#/channels/orders' }
    messages: [ { $ref: '#/channels/orders/messages/OrderPlaced' } ]
  publishOrderCancelled:
    action: send
    channel: { $ref: '#/channels/orders' }
    messages: [ { $ref: '#/channels/orders/messages/OrderCancelled' } ]
components`);
    const { files, notes } = headerHelperFiles({ asyncapiYaml: split, pkg: "a.b", generated: [] });
    expect(files).toHaveLength(2);
    expect(notes).toEqual([]);
    expect(files.map((f) => /patterns = \{ ("[^"]+") \}/.exec(f.content)![1]).sort()).toEqual(['"publish-order-cancelled-out-0"', '"publish-order-placed-out-0"']);
  });
  it("counts a message with nothing to fill as sharing the binding", () => {
    const third = twoMessages.replace("      OrderCancelled: { $ref: '#/components/messages/OrderCancelled' }\n", "      OrderCancelled: { $ref: '#/components/messages/OrderCancelled' }\n      Plain: { $ref: '#/components/messages/Plain' }\n")
      .replace("components:\n  messages:\n", "components:\n  messages:\n    Plain: { payload: { $ref: '#/components/schemas/Plain' } }\n")
      .replace("OrderCancelled' } ]\ncomponents", "OrderCancelled' }, { $ref: '#/channels/orders/messages/Plain' } ]\ncomponents");
    const { files, notes } = headerHelperFiles({ asyncapiYaml: third, pkg: "a.b", modelPackage: "a.m", generated: [] });
    expect(files).toEqual([]);
    expect(notes).toHaveLength(2);
  });
  it("two messages with the same payload class on one binding stay scoped and are reported as indistinguishable", () => {
    const same = twoMessages.replace("$ref: '#/components/schemas/OrderCancelled'", "$ref: '#/components/schemas/OrderPlaced'");
    const { files, notes } = headerHelperFiles({ asyncapiYaml: same, pkg: "a.b", modelPackage: "a.m", generated: generatedModels });
    expect(files).toHaveLength(2);
    expect(files.every((f) => f.content.includes("instanceof a.m.OrderPlaced"))).toBe(true);
    expect(notes).toEqual(["Header sources of OrderCancelled and OrderPlaced cannot be told apart: they share a channel and a payload class"]);
  });
  it("emits nothing when no message of the event has a source, even with a required header", () => {
    const noSource = twoMessages.replace("ce_id: { type: string, x-runtime-expression: '$cloudEventsIdSupplier' }", "ce_id: { type: string }");
    expect(noSource).not.toContain("x-runtime-expression");
    expect(headerRules(noSource)).toEqual([]);
  });
});

describe("headers reached through $ref and traits", () => {
  const viaRef = `asyncapi: 3.0.0
info: { title: T, version: 1.0.0 }
channels: { c: { address: c, messages: { M: { $ref: '#/components/messages/M' } } } }
operations:
  send: { action: send, channel: { $ref: '#/channels/c' }, messages: [ { $ref: '#/channels/c/messages/M' } ] }
components:
  messageTraits:
    T:
      headers:
        type: object
        properties:
          trace: { type: string, x-runtime-expression: '$tracingIdSupplier' }
  messages:
    M:
      payload: { type: object }
      traits: [ { $ref: '#/components/messageTraits/T' } ]
      headers: { $ref: '#/components/schemas/H' }
  schemas:
    H:
      type: object
      required: [tenantId]
      properties:
        tenantId: { type: string, x-runtime-expression: '$message.payload#/tenantId' }
`;
  it("rules include the referenced headers and the trait's headers", () => {
    const [rule] = headerRules(viaRef);
    const by = Object.fromEntries(rule.headers.map((h) => [h.name, h]));
    expect(by.tenantId).toMatchObject({ required: true, fill: { kind: "payload", parts: ["tenantId"] } });
    expect(by.trace.fill).toEqual({ kind: "supplier", name: "tracingIdSupplier" });
  });
  it("the stripper removes expressions behind a $ref and in traits, so ZenWave overwrites nothing", () => {
    const out = withoutRuntimeExpressions(viaRef)!;
    expect(out).not.toContain("x-runtime-expression");
    expect(headerRules(out)).toEqual([]); // proves rules are read from the original, not the stripped copy
  });
});

describe("generated Java is safe against contract data", () => {
  const evil = "a.m.X) { Runtime.getRuntime().exec(\"x\"); } if (message instanceof a.m.OrderPlaced";
  it("treats a javaType that is not a plain dotted class name as an unknown payload class", () => {
    const injected = twoMessages.replace("OrderPlaced: { type: object, properties: { id: { type: string } } }", `OrderPlaced: { type: object, javaType: '${evil.replace(/"/g, '\\"')}', properties: { id: { type: string } } }`);
    expect(injected).toContain("exec");
    const { files, notes } = headerHelperFiles({ asyncapiYaml: injected, pkg: "a.b", modelPackage: "a.m", generated: generatedModels });
    expect(files.map((f) => path.basename(f.path))).toEqual(["OrderCancelledHeaderSourcesInterceptor.java"]);
    expect(files.every((f) => !f.content.includes("exec"))).toBe(true);
    expect(notes).toEqual(["Header sources not applied to OrderPlaced: its payload class could not be determined and its channel carries other messages"]);
  });
  it("rejects a keyword segment in javaType", () => {
    const keyword = twoMessages.replace("OrderPlaced: { type: object, properties: { id: { type: string } } }", "OrderPlaced: { type: object, javaType: a.class.X, properties: { id: { type: string } } }");
    const { files } = headerHelperFiles({ asyncapiYaml: keyword, pkg: "a.b", modelPackage: "a.m", generated: generatedModels });
    expect(files.map((f) => path.basename(f.path))).toEqual(["OrderCancelledHeaderSourcesInterceptor.java"]);
  });
  it("generates no helper for an apiPackage or modelPackage that is not a Java package name", () => {
    for (const [pkg, modelPackage] of [["a.b; class X {} //", "a.m"], ["a.b", "a.m;\nimport evil.*"], ["a.new", "a.m"]]) {
      const { files, notes } = headerHelperFiles({ asyncapiYaml: twoMessages, pkg, modelPackage, generated: generatedModels });
      expect(files).toEqual([]);
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatch(/not a valid Java package name/);
    }
  });
  it("cannot leave the Javadoc through the message key", () => {
    const { source } = renderInterceptor({ pkg: "a", rule: { message: "Evil*/ class X {} /* \\u002a/\nmore", operations: ["op"], headers: [] }, bindings: ["b"] });
    const doc = /\/\*\*([\s\S]*?)\*\//.exec(source)![1];
    expect(doc).not.toMatch(/\\u/);
    expect(doc.split("\n").some((l) => /^\s*more/.test(l))).toBe(false);
    expect(doc).toContain("Evil* / class X {}");
    expect(doc).toContain("more, generated from the contract");
  });
});

describe("supplier bean failures are not silent", () => {
  const rule = (required: boolean): MessageRule => ({ message: "M", operations: ["op"], headers: [{ name: "traceparent", required, fill: { kind: "supplier", name: "traceSupplier" } }] });
  it("throws naming the header and the bean when the header is required", () => {
    const { source } = renderInterceptor({ pkg: "a", rule: rule(true), bindings: ["b"] });
    expect(source).toContain('fromSupplier("traceSupplier", "traceparent", true)');
    expect(source).toContain('throw new IllegalStateException("Missing required header " + header + ": " + problem)');
    expect(source).toContain('"no Supplier bean named " + beanName');
  });
  it("logs a warning naming the bean when the header is optional", () => {
    const { source } = renderInterceptor({ pkg: "a", rule: rule(false), bindings: ["b"] });
    expect(source).toContain('fromSupplier("traceSupplier", "traceparent", false)');
    expect(source).toContain('LOG.warn("Header {} not filled: {}", header, problem)');
    expect(source).toContain("LoggerFactory.getLogger(MHeaderSourcesInterceptor.class)");
  });
});

describe("a header named __proto__", () => {
  it("is an ordinary header in the rules", () => {
    const doc = `asyncapi: 3.0.0
info: { title: T, version: 1.0.0 }
channels: { c: { address: c, messages: { M: { $ref: '#/components/messages/M' } } } }
operations: { send: { action: send, channel: { $ref: '#/channels/c' }, messages: [ { $ref: '#/channels/c/messages/M' } ] } }
components:
  messages:
    M:
      payload: { type: object }
      headers:
        type: object
        required: [__proto__]
        properties:
          __proto__: { type: string, x-runtime-expression: '$message.payload#/id' }
`;
    const rules = headerRules(doc);
    expect(rules).toHaveLength(1);
    expect(rules[0].headers).toEqual([{ name: "__proto__", required: true, fill: { kind: "payload", parts: ["id"] } }]);
    expect(({} as Record<string, unknown>).type).toBeUndefined();
  });
});
