import { describe, expect, it } from "vitest";
import { codegenEntry } from "@/lib/codegen/catalog";
import { stringify as stringifyDoc } from "yaml";
import { commandFor, commandsFor, hasAsyncApiOperations, hasJsonSchemaPayloads } from "@/lib/codegen/commands";

const p = { toolkit: "/opt/codegen", input: "/tmp/w/asyncapi.yaml", out: "/tmp/w/out" };

describe("commandFor", () => {
  it("runs official templates through the pinned AsyncAPI CLI with -p parameters", () => {
    const cmd = commandFor(codegenEntry("asyncapi-java-spring")!, { javaPackage: "com.acme" }, p);
    expect(cmd.executable).toBe("/opt/codegen/node_modules/.bin/asyncapi");
    expect(cmd.args.slice(0, 8)).toEqual(["generate", "fromTemplate", p.input, "/opt/codegen/node_modules/@asyncapi/java-spring-template", "-o", p.out, "--force-write", "--no-interactive"]);
    expect(cmd.args.slice(8)).toEqual(["-p", "javaPackage=com.acme"]);
  });

  it("omits empty text options and passes booleans as true/false", () => {
    expect(commandFor(codegenEntry("asyncapi-nodejs")!, { server: "" }, p).args).not.toContain("-p");
    expect(commandFor(codegenEntry("asyncapi-html")!, { singleFile: true }, p).args.slice(-2)).toEqual(["-p", "singleFile=true"]);
  });

  it("runs the code generator as models then messaging code, each step with only its own options", () => {
    const options = { role: "client", style: "imperative", apiPackage: "a.b", modelPackage: "a.b.m", "jsonschema2pojo.includeToString": false };
    const { commands: cmds, skipped } = commandsFor(codegenEntry("code")!, options, p);
    expect(skipped).toEqual([]);
    const head = (plugin: string) => ["-cp", "/opt/codegen/zenwave/lib/*", "io.zenwave360.sdk.Main", "-p", `io.zenwave360.sdk.plugins.${plugin}`, `apiFile=${p.input}`, `targetFolder=${p.out}`];
    expect(cmds.map((c) => c.executable)).toEqual(["java", "java"]);
    expect(cmds[0].args).toEqual([...head("AsyncApiJsonSchema2PojoPlugin"), "modelPackage=a.b.m", "jsonschema2pojo.includeToString=false"]);
    expect(cmds[1].args).toEqual([...head("SpringCloudStreams3Plugin"), "role=client", "style=imperative", "apiPackage=a.b", "modelPackage=a.b.m"]);
    expect(commandsFor(codegenEntry("asyncapi-html")!, {}, p).commands).toHaveLength(1);
  });

  it("runs only the models step for a contract without operations", () => {
    const { commands, skipped } = commandsFor(codegenEntry("code")!, { modelPackage: "a.b.m" }, p, { hasOperations: hasAsyncApiOperations("asyncapi: 3.0.0\nchannels: {}\n") });
    expect(commands.map((c) => c.args[4].split(".").pop())).toEqual(["AsyncApiJsonSchema2PojoPlugin"]);
    expect(skipped).toEqual(["messaging code"]);
    expect(hasAsyncApiOperations("asyncapi: 3.0.0\noperations:\n  send: { action: send }\n")).toBe(true);
    expect(hasAsyncApiOperations("asyncapi: 3.0.0\noperations: {}\n")).toBe(false);
  });

  it("runs Modelina through the toolkit script", () => {
    const cmd = commandFor(codegenEntry("modelina-java")!, { packageName: "a.b" }, p);
    expect(cmd.executable).toBe(process.execPath);
    expect(cmd.args).toEqual(["/opt/codegen/modelina.mjs", "--language", "java", "--input", p.input, "--out", p.out, "--packageName", "a.b"]);
  });
});

describe("hasJsonSchemaPayloads", () => {
  const doc = (payload: unknown) => stringifyDoc({ asyncapi: "3.1.0", components: { messages: { M: { payload } } } });
  it("is true for a plain schema, a JSON Schema schemaFormat and a hoisted $ref; false for Avro or Protobuf only", () => {
    expect(hasJsonSchemaPayloads(doc({ type: "object" }))).toBe(true);
    expect(hasJsonSchemaPayloads(doc({ schemaFormat: "application/schema+json;version=2020-12", schema: { type: "object" } }))).toBe(true);
    expect(hasJsonSchemaPayloads(doc({ $ref: "#/components/schemas/Order" }))).toBe(true);
    expect(hasJsonSchemaPayloads(doc({ schemaFormat: "application/vnd.apache.avro+json;version=1.9.0", schema: { type: "record", name: "Order", fields: [] } }))).toBe(false);
    expect(hasJsonSchemaPayloads(doc({ schemaFormat: "application/vnd.google.protobuf;version=3", schema: "syntax = \"proto3\";" }))).toBe(false);
    expect(hasJsonSchemaPayloads("asyncapi: 3.1.0\n")).toBe(false);
  });
});

describe("the code generator's Avro models step", () => {
  it("compiles the .avsc folder into src/main/java when the contract has Avro payloads, and skips the JSON Schema step when it has none", () => {
    const { commands, skipped } = commandsFor(codegenEntry("code")!, { modelPackage: "a.b.m" }, p, { hasOperations: false, hasJsonSchema: false, avroDir: "/tmp/w/avro" });
    expect(commands).toHaveLength(1);
    expect(commands[0].args).toContain("io.zenwave360.sdk.plugins.AvroSchemaGeneratorPlugin");
    expect(commands[0].args).toEqual(expect.arrayContaining(["avroCompilerProperties.sourceDirectory=/tmp/w/avro", "targetFolder=/tmp/w/out/src/main/java", "avroCompilerProperties.stringType=String", "avroCompilerProperties.enableDecimalLogicalType=true"]));
    expect(commands[0].args.some((a) => a.startsWith("apiFile="))).toBe(false);
    expect(commands[0].args.some((a) => a.startsWith("modelPackage="))).toBe(false);
    // Only missing operations are reported; an unused payload format is not.
    expect(skipped).toEqual(["messaging code"]);
  });

  it("runs no Avro step for a JSON Schema contract", () => {
    const { commands } = commandsFor(codegenEntry("code")!, {}, p, { hasOperations: true, hasJsonSchema: true });
    expect(commands.map((c) => c.args[4].split(".").pop())).toEqual(["AsyncApiJsonSchema2PojoPlugin", "SpringCloudStreams3Plugin"]);
  });
});

