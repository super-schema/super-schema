import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { codegenEntry } from "@/lib/codegen/catalog";
import { commandsFor } from "@/lib/codegen/commands";
import { headerHelperFiles, headerRules, renderInterceptor, withoutRuntimeExpressions } from "@/lib/codegen/header-helper";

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
    expect(headerHelperFiles({ asyncapiYaml: plain, pkg: "a.b", generated: [] })).toEqual([]);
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
    const [file] = headerHelperFiles({ asyncapiYaml: yaml, pkg: "a.b", generated });
    expect(file.path).toBe("src/main/java/a/b/OrderPlacedHeaderSourcesInterceptor.java");
    expect(file.content).toContain('patterns = { "custom-out-0" }');
    expect(file.content).toContain("if (headers.get(name) != null) {\n\t\t\treturn;");
    expect(file.content).toContain('throw new IllegalStateException("Missing required header " + name);');
  });
  it("falls back to ZenWave's naming for the binding, and writes to the source root without a package", () => {
    const [file] = headerHelperFiles({ asyncapiYaml: yaml, pkg: "", generated: [] });
    expect(file.path).toBe("src/main/java/OrderPlacedHeaderSourcesInterceptor.java");
    expect(file.content).toContain('patterns = { "publish-order-placed-out-0" }');
    expect(file.content.startsWith("package")).toBe(false);
  });
  it("escapes header names and values into Java literals", () => {
    const { source } = renderInterceptor({ pkg: "p", bindings: ["b"], rule: { message: "M", operations: [], headers: [{ name: 'x"y', required: false, fill: { kind: "value", java: '"a\\"b"', constant: false } }] } });
    expect(source).toContain('"x\\"y"');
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
