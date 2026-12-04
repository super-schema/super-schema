import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import type { ArtifactBundle } from "@/lib/deployments/contracts";
import type { JsonObject, ResolvedEventSpec, ResolvedMessage } from "@/lib/event-specs/types";
import { assembleAsyncApi3 } from "@/lib/event-specs/assemble";
import { buildEventInputs, isEventLayoutPath, renderSchemaLayout, validateEventVersions } from "@/lib/repository-layout";
import { BUNDLED_MARKER_KEY, BUNDLED_TRAITS } from "@/lib/events/bundled-traits";
import { splitHeaderSources } from "@/lib/events/header-sources";

const AVRO = "application/vnd.apache.avro+json;version=1.9.0";
const JSON2020 = "application/schema+json;version=2020-12";
const avro = (name: string) => ({ type: "record", name, fields: [{ name: "id", type: "string" }] });
const routing = { headers: { type: "object", required: ["ce_pyplcasetype"], properties: { ce_id: { type: "string" }, ce_pyplcasetype: { type: "string", description: "Case type.", enum: ["AML", "FRAUD"] } } } };

type Msg = { key: string; example?: JsonObject };
/** The Git files of one event version, rendered exactly as a deployment PR writes them. */
function version(label: string, messages: Msg[], options: { event?: string; format?: "avro" | "json-schema"; channels?: number } = {}) {
  const event = options.event ?? "account-lifecycle";
  const format = options.format ?? "avro";
  const json = { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: { id: { $ref: "#/$defs/Id" } }, $defs: { Id: { type: "string" } } };
  const embedded = (name: string) => (format === "avro" ? avro(name) : { ...json, properties: { id: { $ref: `#/components/messages/${name}/payload/schema/$defs/Id` } } });
  const document = {
    asyncapi: "3.0.0", info: { title: event, version: label },
    ...(options.channels ? { channels: Object.fromEntries(Array.from({ length: options.channels }, (_, i) => [`c${i}`, { address: `c${i}`, messages: Object.fromEntries(messages.map((m) => [m.key, { $ref: `#/components/messages/${m.key}` }])) }])) } : {}),
    components: {
      messages: Object.fromEntries(messages.map((m) => [m.key, { name: m.key, traits: [{ $ref: "#/components/messageTraits/Routing" }], payload: { schemaFormat: format === "avro" ? AVRO : JSON2020, schema: embedded(m.key) }, ...(m.example ? { examples: [m.example] } : {}) }])),
      messageTraits: { Routing: routing },
    },
  };
  const resolved: ResolvedEventSpec = {
    productSlug: "accounts", info: { title: event, version: label }, servers: [], operations: [], channels: [], components: {},
    traits: [{ id: "Routing", name: "Routing", kind: "MESSAGE", ownerSlug: "acme", spec: routing }],
    messages: messages.map((m): ResolvedMessage => ({ id: m.key, name: m.key, productSlug: "accounts", traitRefs: ["Routing"], payloads: [format === "avro" ? { format: "avro", schema: avro(m.key) } : { format: "json-schema", dialect: "2020-12", schema: json }] })),
  };
  // A two-channel document cannot be built by the preview; build it from a one-channel document, then add the second channel.
  const built = buildEventInputs({ event, yaml: stringify({ ...document, channels: options.channels ? { c0: document.channels!.c0 } : undefined }), resolved, entities: Object.fromEntries(messages.map((m) => [m.key, { id: `e-${m.key}`, name: `${m.key}Data`, version: label }])) });
  if (options.channels && options.channels > 1) {
    const generated = built.files.find((f) => f.path.startsWith("generated/"))!;
    generated.content = stringify({ ...(parse(generated.content) as JsonObject), channels: document.channels });
  }
  const bundle = { subjectKind: "event", versionLabel: label, entity: { id: "ev", name: event, tenant: "acme", domain: "identity", product: "accounts", schema: event }, format: "asyncapi", version: 1, sourceEntityVersion: 1, generatedAt: "2026-11-19", files: [{ path: "asyncapi.yaml", content: "asyncapi: 3.0.0\n" }], primaryFile: "asyncapi.yaml", contentHash: "x", referenceEntityIds: [], layout: { files: built.files } } as unknown as ArtifactBundle;
  return renderSchemaLayout(bundle, label, "schemas").files.filter((f) => isEventLayoutPath(f.path));
}
const V = (label: string, event = "account-lifecycle") => `schemas/acme/identity/accounts/${event}/${label}`;
const example = (casetype = "AML") => ({ headers: { ce_id: "evt-1", ce_pyplcasetype: casetype }, payload: { id: "1" } });
const edit = (files: { path: string; content: string }[], path: string, change: (content: string) => string) => files.map((f) => (f.path === path ? { ...f, content: change(f.content) } : f));
const messages = (issues: { path: string; message: string }[]) => issues.map((i) => `${i.path.replace(/^schemas\/acme\/identity\/accounts\//, "")}: ${i.message}`);

describe("validateEventVersions", () => {
  it("accepts what a deployment PR writes, for one and for several messages", () => {
    expect(validateEventVersions(version("1.0.0", [{ key: "AccountOpened", example: example() }], { event: "account-opened", format: "json-schema", channels: 1 }))).toEqual([]);
    expect(validateEventVersions(version("1.1.0", [{ key: "AccountOpened", example: example() }, { key: "AccountClosed" }]))).toEqual([]);
  });

  it("does not read payload- or supplier-filled trait headers as CloudEvents extensions", () => {
    const files = version("1.0.0", [{ key: "AccountOpened", example: example() }], { event: "account-opened", format: "json-schema", channels: 1 });
    const generated = `${V("1.0.0", "account-opened")}/generated/asyncapi/account-opened.event.yaml`;
    const withHeader = (property: JsonObject) => edit(files, generated, (c) => {
      const doc = parse(c) as { components: { messageTraits: { Routing: { headers: { properties: JsonObject } } } } };
      doc.components.messageTraits.Routing.headers.properties.tenantId = property;
      return stringify(doc);
    });
    expect(validateEventVersions(withHeader({ type: "string", "x-runtime-expression": "$message.payload#/id" }))).toEqual([]);
    expect(validateEventVersions(withHeader({ type: "string", "x-runtime-expression": "$tenantSupplier" }))).toEqual([]);
    expect(messages(validateEventVersions(withHeader({ type: "string" }))).join("\n")).toMatch(/header tenantId: a CloudEvents extension name/);
    expect(messages(validateEventVersions(withHeader({ type: "string", "x-runtime-expression": "$message.headers#/x" }))).join("\n")).toMatch(/header tenantId: a CloudEvents extension name/);
  });

  it("accepts an assembled event whose inline trait carries payload and supplier header sources", () => {
    const trait = {
      id: "t-in", name: "Tracing", kind: "MESSAGE" as const, ownerSlug: "acme",
      spec: { headers: { type: "object", properties: { traceparent: { type: "string" }, tenantId: { type: "string" } } } },
      headerSources: { traceparent: { kind: "supplier" as const, name: "traceSupplier" }, tenantId: { kind: "payload" as const, pointer: "/id" } },
    };
    const channel = { id: "c1", name: "c", productSlug: "accounts", address: "accounts.v1", protocol: "kafka", profile: { format: "json-schema" as const, dialect: "2020-12" as const } };
    const payload = { format: "json-schema" as const, dialect: "2020-12" as const, schema: { type: "object", properties: { id: { type: "string" } } } };
    const msg: ResolvedMessage = { id: "m1", name: "AccountOpened", productSlug: "accounts", traitRefs: [trait.id], payloads: [payload] };
    const resolved: ResolvedEventSpec = {
      productSlug: "accounts", info: { title: "account-opened", version: "1.0.0" }, servers: [],
      operations: [{ key: "o", action: "send", channelRef: channel.id, messageRefs: [msg.id], traitRefs: [] }],
      channels: [channel], components: {}, traits: [trait], messages: [msg],
    };
    const { document } = assembleAsyncApi3(resolved);
    const built = buildEventInputs({ event: "account-opened", yaml: stringify(document), resolved, entities: { [msg.name]: { id: "e1", name: "AccountOpenedData", version: "1.0.0" } } });
    const bundle = { subjectKind: "event", versionLabel: "1.0.0", entity: { id: "ev", name: "account-opened", tenant: "acme", domain: "identity", product: "accounts", schema: "account-opened" }, format: "asyncapi", version: 1, sourceEntityVersion: 1, generatedAt: "2026-11-19", files: [{ path: "asyncapi.yaml", content: "asyncapi: 3.0.0\n" }], primaryFile: "asyncapi.yaml", contentHash: "x", referenceEntityIds: [], layout: { files: built.files } } as unknown as ArtifactBundle;
    const files = renderSchemaLayout(bundle, "1.0.0", "schemas").files.filter((f) => isEventLayoutPath(f.path));
    expect(validateEventVersions(files)).toEqual([]);
  });

  it.each(["kafka", "http"])("accepts an assembled event on %s that uses the built-in CloudEvents trait (its headers carry the protocol's names)", (protocol) => {
    const builtIn = BUNDLED_TRAITS.find((t) => t.name === "CloudEvents")!;
    // what the resolver hands the assembler: the spec without its sources and built-in marker, the sources apart
    const { spec: withoutSources, sources } = splitHeaderSources(structuredClone(builtIn.spec) as JsonObject, "");
    const spec = Object.fromEntries(Object.entries(withoutSources).filter(([k]) => k !== BUNDLED_MARKER_KEY)) as JsonObject;
    const trait = { id: "t-ce", name: "CloudEvents", kind: "MESSAGE" as const, ownerSlug: "acme", spec, headerSources: sources };
    const channel = { id: "c1", name: "c", productSlug: "accounts", address: "accounts.v1", protocol, profile: { format: "json-schema" as const, dialect: "2020-12" as const } };
    const payload = { format: "json-schema" as const, dialect: "2020-12" as const, schema: { type: "object", properties: { id: { type: "string" } } } };
    const msg: ResolvedMessage = { id: "m1", name: "AccountOpened", productSlug: "accounts", traitRefs: [trait.id], payloads: [payload] };
    const resolved: ResolvedEventSpec = {
      productSlug: "accounts", info: { title: "account-opened", version: "1.0.0" }, servers: [],
      operations: [{ key: "o", action: "send", channelRef: channel.id, messageRefs: [msg.id], traitRefs: [] }],
      channels: [channel], components: {}, traits: [trait], messages: [msg],
    };
    const { document } = assembleAsyncApi3(resolved);
    const built = buildEventInputs({ event: "account-opened", yaml: stringify(document), resolved, entities: { [msg.name]: { id: "e1", name: "AccountOpenedData", version: "1.0.0" } } });
    const bundle = { subjectKind: "event", versionLabel: "1.0.0", entity: { id: "ev", name: "account-opened", tenant: "acme", domain: "identity", product: "accounts", schema: "account-opened" }, format: "asyncapi", version: 1, sourceEntityVersion: 1, generatedAt: "2026-11-19", files: [{ path: "asyncapi.yaml", content: "asyncapi: 3.0.0\n" }], primaryFile: "asyncapi.yaml", contentHash: "x", referenceEntityIds: [], layout: { files: built.files } } as unknown as ArtifactBundle;
    const files = renderSchemaLayout(bundle, "1.0.0", "schemas").files.filter((f) => isEventLayoutPath(f.path));
    expect(validateEventVersions(files)).toEqual([]);
  });

  it("selects only the event files it reads", () => {
    expect(["a/b/1.0.0/generated/asyncapi/b.event.yaml", "a/b/1.0.0/b.schema.avsc", "a/b/1.0.0/b.x.example.yaml", "a/b/1.0.0/b.metadata.yaml"].every(isEventLayoutPath)).toBe(true);
    expect(["a/b/1.0.0/generated/java/A.java", "a/b/b.yaml", "a/b/1.0.0/.superschema/b.tsp", "a/b/1.0.0/.superschema/codegen.manifest.json"].some(isEventLayoutPath)).toBe(false);
  });

  it("skips versions delivered before the input-file layout", () => {
    expect(validateEventVersions([{ path: `${V("1.0.0")}/generated/asyncapi/account-lifecycle.event.yaml`, content: "asyncapi: 3.0.0\ncomponents:\n  messages:\n    A:\n      payload: {}\n" }])).toEqual([]);
  });

  it("reports a payload input that drifted from the embedded payload, and an orphan payload file (rules 1 and 2)", () => {
    const files = version("1.0.0", [{ key: "AccountOpened", example: example() }]);
    const drifted = edit(files, `${V("1.0.0")}/account-lifecycle.schema.avsc`, () => JSON.stringify(avro("Other")));
    expect(messages(validateEventVersions([...drifted, { path: `${V("1.0.0")}/account-lifecycle.old.schema.avsc`, content: "{}" }]))).toEqual([
      "account-lifecycle/1.0.0/account-lifecycle.schema.avsc: differs from the payload embedded in generated/asyncapi/account-lifecycle.event.yaml for message AccountOpened",
      "account-lifecycle/1.0.0/account-lifecycle.old.schema.avsc: is a payload file no message names; remove it or name it in x-superschema-input",
    ]);
  });

  it("reports a missing input file", () => {
    const files = version("1.0.0", [{ key: "AccountOpened", example: example() }]).filter((f) => !f.path.endsWith(".example.yaml"));
    expect(messages(validateEventVersions(files))).toEqual([
      "account-lifecycle/1.0.0/account-lifecycle.example.yaml: is named by message AccountOpened (example) but missing",
    ]);
  });

  it("matches a renamed message by its x-superschema-key", () => {
    const one = version("1.0.0", [{ key: "AccountOpened", example: example() }]);
    const generated = `${V("1.0.1")}/generated/asyncapi/account-lifecycle.event.yaml`;
    const renamed = edit(version("1.0.1", [{ key: "AccountOpened", example: example() }]), generated, (c) => {
      const doc = parse(c) as { components: { messages: Record<string, JsonObject> } };
      doc.components.messages = { Opened: doc.components.messages.AccountOpened };
      return stringify(doc);
    });
    expect(messages(validateEventVersions([...one, ...renamed]))).toEqual([]);
  });

  it("reports envelope extensions that do not match the traits, and a missing message map (rule 3)", () => {
    const files = version("1.1.0", [{ key: "AccountOpened", example: example() }, { key: "AccountClosed" }]);
    const out = messages(validateEventVersions(edit(files, `${V("1.1.0")}/account-lifecycle.metadata.yaml`, () => "cloudEvents:\n  extensions: {}\n")));
    expect(out).toEqual([
      "account-lifecycle/1.1.0/account-lifecycle.metadata.yaml: cloudEvents.extensions (none) do not match the message traits' headers (pyplcasetype)",
      "account-lifecycle/1.1.0/account-lifecycle.metadata.yaml: messages must map each message segment to its message and input files",
    ]);
  });

  it("accepts one topic on several protocols: a channel per protocol, each carrying the event's messages (rule 4)", () => {
    expect(messages(validateEventVersions(version("1.0.0", [{ key: "AccountOpened", example: example() }], { channels: 2 })))).toEqual([]);
  });

  it("reports a channel that does not carry the event's messages (rule 4)", () => {
    const files = version("1.0.0", [{ key: "AccountOpened", example: example() }], { channels: 2 });
    const out = edit(files, `${V("1.0.0")}/generated/asyncapi/account-lifecycle.event.yaml`, (c) => { const d = parse(c) as JsonObject; (d.channels as JsonObject).c1 = { address: "c1" }; return stringify(d); });
    expect(messages(validateEventVersions(out))).toEqual([
      "account-lifecycle/1.0.0/generated/asyncapi/account-lifecycle.event.yaml: channel c1 carries no messages, not the event's messages AccountOpened",
    ]);
  });

  it("reports examples without required extensions or with values outside the enum (rule 6)", () => {
    const files = version("1.0.0", [{ key: "AccountOpened", example: example("SANCTIONS") }]);
    expect(messages(validateEventVersions(files))).toEqual(['account-lifecycle/1.0.0/account-lifecycle.example.yaml: extension pyplcasetype is "SANCTIONS", not one of AML, FRAUD']);
    const missing = edit(files, `${V("1.0.0")}/account-lifecycle.example.yaml`, (c) => c.replace(/pyplcasetype: .*\n/, ""));
    expect(messages(validateEventVersions(missing))).toEqual(["account-lifecycle/1.0.0/account-lifecycle.example.yaml: example of AccountOpened lacks the required extension pyplcasetype"]);
  });

  it("reports application headers with the ce_ prefix (rule 7)", () => {
    const files = version("1.0.0", [{ key: "AccountOpened", example: example() }]);
    const generated = `${V("1.0.0")}/generated/asyncapi/account-lifecycle.event.yaml`;
    const withHeaders = [...edit(files, generated, (c) => c.replace("payload: account-lifecycle.schema.avsc", "payload: account-lifecycle.schema.avsc\n        headers: account-lifecycle.headers.schema.json")),
      { path: `${V("1.0.0")}/account-lifecycle.headers.schema.json`, content: JSON.stringify({ type: "object", properties: { ce_region: { type: "string" } } }) }];
    expect(messages(validateEventVersions(withHeaders))).toEqual(["account-lifecycle/1.0.0/account-lifecycle.headers.schema.json: uses the ce_ prefix reserved for CloudEvents attributes: ce_region"]);
  });

  it("matches messages by key across 1 → 2 → 1 messages and classifies the change", () => {
    const one = version("1.0.0", [{ key: "AccountOpened", example: example() }]);
    const two = version("1.1.0", [{ key: "AccountOpened", example: example() }, { key: "AccountClosed", example: example() }]);
    const backToOne = version("2.0.0", [{ key: "AccountOpened", example: example() }]);
    expect(validateEventVersions([...one, ...two, ...backToOne])).toEqual([]);
    // Single-message files are renamed when a second message arrives, yet AccountOpened is still the same message.
    expect(two.some((f) => f.path.endsWith("account-lifecycle.AccountOpened.schema.avsc"))).toBe(true);
    const removedInMinor = version("1.2.0", [{ key: "AccountOpened", example: example() }]);
    const addedInPatch = version("1.0.1", [{ key: "AccountOpened", example: example() }, { key: "AccountMoved", example: example() }]);
    expect(messages(validateEventVersions([...one, ...addedInPatch, ...two, ...removedInMinor]))).toEqual([
      "account-lifecycle/1.0.1/generated/asyncapi/account-lifecycle.event.yaml: adds message AccountMoved to 1.0.0; adding a message needs at least a new minor version",
      "account-lifecycle/1.1.0/generated/asyncapi/account-lifecycle.event.yaml: removes message AccountMoved from 1.0.1; removing a message is breaking and needs a new major version",
      "account-lifecycle/1.2.0/generated/asyncapi/account-lifecycle.event.yaml: removes message AccountClosed from 1.1.0; removing a message is breaking and needs a new major version",
    ]);
  });
});
