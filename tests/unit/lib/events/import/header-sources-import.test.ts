// Header value sources read back from an AsyncAPI document (design: 2026-11-20-header-value-sources §3, Importer).
import { describe, expect, it } from "vitest";
import { BUNDLED_TRAITS } from "@/lib/events/bundled-traits";
import { extractPayloads } from "@/lib/events/import/payloads";
import { mapAsyncApiToEventDocument } from "@/lib/events/import/map-document";
import type { MapContext, RawAsyncApi3 } from "@/lib/events/import/types";

function run(raw: RawAsyncApi3, builtInTraitIds: MapContext["builtInTraitIds"] = {}) {
  const extracted = extractPayloads(raw);
  if (!extracted.success) throw new Error(extracted.error.message);
  const ctx: MapContext = {
    payloadPins: new Map(extracted.data.map((p) => [`${p.messageKey}:${p.role}`, { entityId: `ent-${p.messageKey}-${p.role}`, entityVersionId: null }])),
    builtInTraitIds,
  };
  const result = mapAsyncApiToEventDocument(raw, ctx);
  if (!result.success) throw new Error(`${result.error.code}: ${result.error.message}`);
  return { ...result.data, extracted: extracted.data };
}
const doc = (o: { protocol?: string; message?: object; traits?: Record<string, object> } = {}): RawAsyncApi3 => ({
  asyncapi: "3.0.0", info: { title: "T", version: "1" },
  servers: { s: { host: "h:1", protocol: o.protocol ?? "kafka" } },
  channels: { c: { address: "a", servers: [{ $ref: "#/servers/s" }], messages: { m: { $ref: "#/components/messages/m" } } } },
  operations: { o: { action: "send", channel: { $ref: "#/channels/c" }, messages: [{ $ref: "#/channels/c/messages/m" }] } },
  components: { messages: { m: { payload: { type: "object" }, ...o.message } }, ...(o.traits ? { messageTraits: o.traits } : {}) },
});
const headersEntity = (r: ReturnType<typeof run>) => r.extracted.find((p) => p.role === "headers")?.raw as Record<string, unknown> | undefined;
const traitSpec = (r: ReturnType<typeof run>, key: string) => (r.document.traits.find((t) => t.key === key) as { spec: Record<string, unknown> }).spec;
const str = { type: "string" };

describe("trait headers", () => {
  const traits = {
    tenant: { headers: { type: "object", properties: {
      tenantId: { ...str, "x-runtime-expression": "$message.payload#/tenantId" },
      trace: { ...str, "x-runtime-expression": "$tracingIdSupplier" },
      plain: str,
    } } },
  };
  it("reads payload and supplier expressions into x-header-sources and strips the key", () => {
    const r = run(doc({ traits, message: { traits: [{ $ref: "#/components/messageTraits/tenant" }] } }));
    const spec = traitSpec(r, "tenant");
    expect(spec["x-header-sources"]).toEqual({ tenantId: { kind: "payload", pointer: "/tenantId" }, trace: { kind: "supplier", name: "tracingIdSupplier" } });
    expect(JSON.stringify(spec.headers)).not.toContain("x-runtime-expression");
  });
  it("a trait without sources has no x-header-sources", () => {
    const r = run(doc({ traits: { t: { headers: { type: "object", properties: { a: str } } } }, message: { traits: [{ $ref: "#/components/messageTraits/t" }] } }));
    expect("x-header-sources" in traitSpec(r, "t")).toBe(false);
  });
});

describe("message headers", () => {
  it("$cloudEventsIdSupplier on ce_id is a cloudevents source under the unprefixed name; default on a non-CE header is a constant", () => {
    const r = run(doc({ message: { headers: { type: "object", required: ["ce_id", "env"], properties: {
      ce_id: { ...str, "x-runtime-expression": "$cloudEventsIdSupplier" },
      env: { ...str, default: "prod" },
      keep: { ...str, "x-runtime-expression": "$tracingIdSupplier" },
    } } } }));
    expect(r.document.messages[0].headerSources).toEqual({
      id: { kind: "cloudevents", attribute: "id" }, env: { kind: "constant", value: "prod" }, keep: { kind: "supplier", name: "tracingIdSupplier" },
    });
    const entity = headersEntity(r) as { properties: Record<string, unknown>; required: string[] };
    expect(Object.keys(entity.properties)).toEqual(["id", "env", "keep"]);
    expect(entity.required).toEqual(["id", "env"]);
    expect(JSON.stringify(entity)).not.toContain("x-runtime-expression");
    expect(JSON.stringify(entity)).not.toContain("prod");
  });
  it.each([["ce_", "kafka"], ["ce-", "http"], ["cloudEvents_", "amqp"]])("strips the %s prefix", (prefix, protocol) => {
    const r = run(doc({ protocol, message: { headers: { type: "object", properties: { [`${prefix}time`]: { ...str, "x-runtime-expression": "$cloudEventsTimeSupplier" } } } } }));
    expect(r.document.messages[0].headerSources).toEqual({ time: { kind: "cloudevents", attribute: "time" } });
    expect(Object.keys((headersEntity(r) as { properties: object }).properties)).toEqual(["time"]);
  });
  it("default on type/source/datacontenttype/dataschema is cloudevents (no derivation context at import); const 1.0 on specversion too", () => {
    const r = run(doc({ message: { headers: { type: "object", properties: {
      ce_type: { ...str, default: "a.b" }, ce_source: { ...str, default: "/x" }, ce_datacontenttype: { ...str, default: "application/json" },
      ce_dataschema: { ...str, default: "/schema/x" }, ce_specversion: { ...str, const: "1.0" }, ce_subject: { ...str, default: "s" },
    } } } }));
    expect(r.document.messages[0].headerSources).toEqual({
      type: { kind: "cloudevents", attribute: "type" }, source: { kind: "cloudevents", attribute: "source" },
      datacontenttype: { kind: "cloudevents", attribute: "datacontenttype" }, dataschema: { kind: "cloudevents", attribute: "dataschema" },
      specversion: { kind: "cloudevents", attribute: "specversion" }, subject: { kind: "constant", value: "s" },
    });
    const props = (headersEntity(r) as { properties: Record<string, Record<string, unknown>> }).properties;
    expect(props.type).not.toHaveProperty("default");
    // in a CloudEvents envelope ce_subject is the subject attribute: it comes back under its own name
    expect(props.subject).not.toHaveProperty("default");
    expect(props).not.toHaveProperty("ce_subject");
  });
  it.each([["content-type", "kafka"], ["Content-Type", "http"]])("reads %s in a CloudEvents envelope back to datacontenttype", (name, protocol) => {
    const prefix = protocol === "http" ? "ce-" : "ce_";
    const r = run(doc({ protocol, message: { headers: { type: "object", properties: {
      [`${prefix}specversion`]: { ...str, const: "1.0" }, [name]: { ...str, default: "avro/binary" }, [`${prefix}subject`]: { ...str },
    } } } }));
    expect(r.document.messages[0].headerSources).toMatchObject({ datacontenttype: { kind: "cloudevents", attribute: "datacontenttype" } });
    expect(Object.keys((headersEntity(r) as { properties: object }).properties).sort()).toEqual(["datacontenttype", "specversion", "subject"]);
  });
  it("leaves a content-type header alone when the headers are no CloudEvents envelope", () => {
    const r = run(doc({ message: { headers: { type: "object", properties: { "content-type": { ...str, default: "avro/binary" } } } } }));
    expect(r.document.messages[0].headerSources).toEqual({ "content-type": { kind: "constant", value: "avro/binary" } });
  });
  it("a message without traits and without sources keeps its headers entity unchanged", () => {
    const headers = { type: "object", required: ["a"], properties: { a: { ...str, description: "x" } } };
    const r = run(doc({ message: { headers } }));
    expect(headersEntity(r)).toEqual(headers);
    expect(r.document.messages[0].headerSources).toBeUndefined();
  });
});

describe("de-flattening effective headers", () => {
  const traits = {
    tenant: { headers: { type: "object", required: ["tenantId"], properties: { tenantId: { ...str, "x-runtime-expression": "$message.payload#/tenantId" }, region: str } } },
  };
  const use = [{ $ref: "#/components/messageTraits/tenant" }];
  it("removes what traits contribute, keeps the message's own headers and required", () => {
    const r = run(doc({ traits, message: { traits: use, headers: { type: "object", required: ["tenantId", "own"], properties: {
      tenantId: { ...str, "x-runtime-expression": "$message.payload#/tenantId" }, region: str, own: str } } } }));
    expect(headersEntity(r)).toEqual({ type: "object", required: ["own"], properties: { own: str } });
    expect(r.document.messages[0].headerSources).toBeUndefined(); // equals the trait default
  });
  it("no headers pin when everything came from traits", () => {
    const r = run(doc({ traits, message: { traits: use, headers: { type: "object", required: ["tenantId"], properties: {
      tenantId: { ...str, "x-runtime-expression": "$message.payload#/tenantId" }, region: str } } } }));
    expect(r.extracted.some((p) => p.role === "headers")).toBe(false);
    expect(r.document.messages[0].headers).toBeUndefined();
    expect(r.warnings.filter((w) => w.pointer.endsWith("/headers"))).toEqual([]);
  });
  it("a message source that differs from the trait's becomes an override", () => {
    const r = run(doc({ traits, message: { traits: use, headers: { type: "object", properties: {
      tenantId: { ...str, "x-runtime-expression": "$message.payload#/other" }, region: { ...str, default: "eu" } } } } }));
    expect(r.document.messages[0].headerSources).toEqual({ tenantId: { kind: "payload", pointer: "/other" }, region: { kind: "constant", value: "eu" } });
  });
  it("a prefixed CloudEvents header of the built-in trait is removed and its equal source dropped", () => {
    const ce = BUNDLED_TRAITS.find((t) => t.name === "CloudEvents");
    const headers = structuredClone(ce?.spec.headers) as { properties: Record<string, Record<string, unknown>>; required: string[] };
    const eff = { type: "object", required: headers.required.map((n) => `ce_${n}`), properties: Object.fromEntries(Object.entries(headers.properties).map(([n, d]) => [`ce_${n}`, d])) } as { properties: Record<string, Record<string, unknown>> };
    eff.properties.ce_id["x-runtime-expression"] = "$cloudEventsIdSupplier";
    eff.properties.ce_type.default = "t.e.p.m";
    // `time` carries its expression as the emitter writes it; source / datacontenttype / dataschema stay bare (no derivable default)
    eff.properties.ce_time["x-runtime-expression"] = "$cloudEventsTimeSupplier";
    const r = run(doc({ traits: { cloudevents: { headers } }, message: { traits: [{ $ref: "#/components/messageTraits/cloudevents" }], headers: eff } }), { cloudEvents: "lib-ce" });
    expect(r.document.messages[0].headers).toBeUndefined();
    expect(r.document.messages[0].headerSources).toBeUndefined(); // bare type/source/... are the emitter's output, not a choice of "caller"
    expect(r.document.traits[0]).toEqual({ key: "cloudevents", kind: "MESSAGE", libraryTraitId: "lib-ce" });
  });
});

describe("protocol-aware CloudEvents names", () => {
  it("mqtt (no prefix): a bare type default and specversion const are cloudevents", () => {
    const r = run(doc({ protocol: "mqtt", message: { headers: { type: "object", properties: {
      type: { ...str, default: "a.b" }, specversion: { ...str, const: "1.0" }, other: { ...str, default: "x" },
    } } } }));
    expect(r.document.messages[0].headerSources).toEqual({
      type: { kind: "cloudevents", attribute: "type" }, specversion: { kind: "cloudevents", attribute: "specversion" }, other: { kind: "constant", value: "x" },
    });
  });
  it("on kafka a bare type default is a plain constant, not a CloudEvents attribute", () => {
    const r = run(doc({ message: { headers: { type: "object", properties: { type: { ...str, default: "a" } } } } }));
    expect(r.document.messages[0].headerSources).toEqual({ type: { kind: "constant", value: "a" } });
  });
  it("a ce_foo header with no expression or default stays ce_foo and has no source", () => {
    const r = run(doc({ message: { headers: { type: "object", properties: { ce_foo: str } } } }));
    expect(r.document.messages[0].headerSources).toBeUndefined();
    expect(Object.keys((headersEntity(r) as { properties: object }).properties)).toEqual(["ce_foo"]);
  });
  it("only the channel's prefix counts: ce_ on an http channel is not stripped", () => {
    const r = run(doc({ protocol: "http", message: { headers: { type: "object", properties: { ce_type: { ...str, default: "a" } } } } }));
    expect(r.document.messages[0].headerSources).toEqual({ ce_type: { kind: "constant", value: "a" } });
  });
});

describe("message redefinitions of trait headers are kept", () => {
  const traits = { t: { headers: { type: "object", properties: { a: str, b: { ...str, description: "trait b" } } } } };
  const use = [{ $ref: "#/components/messageTraits/t" }];
  it("differing in type", () => {
    const r = run(doc({ traits, message: { traits: use, headers: { type: "object", properties: { a: { type: "integer" }, b: { ...str, description: "trait b" } } } } }));
    expect(headersEntity(r)).toEqual({ type: "object", properties: { a: { type: "integer" } } });
  });
  it("differing in description", () => {
    const r = run(doc({ traits, message: { traits: use, headers: { type: "object", properties: { a: str, b: { ...str, description: "mine" } } } } }));
    expect(headersEntity(r)).toEqual({ type: "object", properties: { b: { ...str, description: "mine" } } });
  });
  it("making an optional trait header required keeps that required entry", () => {
    const r = run(doc({ traits, message: { traits: use, headers: { type: "object", required: ["a"], properties: { a: str, b: { ...str, description: "trait b" } } } } }));
    expect(headersEntity(r)).toEqual({ type: "object", required: ["a"] });
  });
});

describe("non-string defaults are part of a header's definition", () => {
  const traits = { t: { headers: { type: "object", properties: { n: { type: "integer", default: 1 }, f: { type: "boolean", default: false } } } } };
  const use = [{ $ref: "#/components/messageTraits/t" }];
  it("a differing numeric or boolean default keeps the message's header", () => {
    const r = run(doc({ traits, message: { traits: use, headers: { type: "object", properties: { n: { type: "integer", default: 2 }, f: { type: "boolean", default: true } } } } }));
    expect(headersEntity(r)).toEqual({ type: "object", properties: { n: { type: "integer", default: 2 }, f: { type: "boolean", default: true } } });
  });
  it("the same non-string defaults are the trait's: removed", () => {
    const r = run(doc({ traits, message: { traits: use, headers: { type: "object", properties: { n: { type: "integer", default: 1 }, f: { type: "boolean", default: false } } } } }));
    expect(r.extracted.some((p) => p.role === "headers")).toBe(false);
  });
});

describe("a message that leaves a trait-sourced header to the caller", () => {
  const traits = { tenant: { headers: { type: "object", properties: { tenantId: { ...str, "x-runtime-expression": "$message.payload#/tenantId" }, region: str } } } };
  const use = [{ $ref: "#/components/messageTraits/tenant" }];
  it("becomes a caller override, so it round-trips", () => {
    const r = run(doc({ traits, message: { traits: use, headers: { type: "object", properties: { tenantId: str, region: str } } } }));
    expect(r.document.messages[0].headerSources).toEqual({ tenantId: { kind: "caller" } });
  });
  it("a bare header is a caller override where the trait source is a supplier (always written); headers without a source stay as they are", () => {
    const sourced = { ce: { headers: { type: "object", properties: {
      type: { ...str, "x-runtime-expression": "$typeSupplier" }, source: str, other: str,
    } } } };
    const r = run(doc({ traits: sourced, message: { traits: [{ $ref: "#/components/messageTraits/ce" }], headers: { type: "object", properties: { type: str, source: str, other: str } } } }));
    expect(r.document.messages[0].headerSources).toEqual({ type: { kind: "caller" } });
  });
  it("is found under its prefixed CloudEvents name too, but not for attributes the emitter never fills", () => {
    const ce = { ce: { headers: { type: "object", properties: { id: str, subject: str } } } };
    const sourced = { ...ce, ce: { headers: { type: "object", properties: { id: { ...str, "x-runtime-expression": "$cloudEventsIdSupplier" }, subject: str } } } };
    const r = run(doc({ traits: sourced, message: { traits: [{ $ref: "#/components/messageTraits/ce" }], headers: { type: "object", properties: { ce_id: str, ce_subject: str } } } }));
    // `ce_subject` carries no source in the trait, so only `id` is an override
    expect(r.document.messages[0].headerSources).toEqual({ id: { kind: "caller" } });
  });
});
