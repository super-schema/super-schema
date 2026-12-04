import { describe, it, expect } from "vitest";
import { applySourceToProperty, cloudEventsDialect, cloudEventsHeaderName, cloudEventsPrefix, sourceFromExpression, effectiveHeaders, type HeaderContributor } from "@/lib/event-specs/effective-headers";
import type { JsonObject } from "@/lib/event-specs/types";
import type { HeaderSource, HeaderSources } from "@/lib/events/header-sources";

const str = { type: "string" };
const obj = (required: string[], ...names: string[]): JsonObject => ({
  type: "object",
  required,
  properties: Object.fromEntries(names.map((n) => [n, { ...str }])),
});
const run = (contributors: HeaderContributor[], extra: { overrides?: HeaderSources; protocol?: string; cloudEventsDefaults?: Record<string, string> } = {}) =>
  effectiveHeaders({ contributors, protocol: "kafka", pointer: "/components/messages/M/headers", ...extra });
const props = (r: ReturnType<typeof run>) => (r.schema?.properties ?? {}) as Record<string, JsonObject>;

describe("cloudEventsPrefix", () => {
  it("maps protocols", () => {
    expect(cloudEventsPrefix("kafka")).toBe("ce_");
    for (const p of ["http", "https", "ws", "wss"]) expect(cloudEventsPrefix(p)).toBe("ce-");
    for (const p of ["amqp", "amqp1"]) expect(cloudEventsPrefix(p)).toBe("cloudEvents_");
    for (const p of ["mqtt", "mqtt5"]) expect(cloudEventsPrefix(p)).toBe("");
    expect(cloudEventsPrefix("nats")).toBe("ce_");
  });
});

describe("effectiveHeaders", () => {
  it("unions required in contributor order and keeps all properties", () => {
    const r = run([
      { name: "A", schema: obj(["traceparent"], "traceparent") },
      { name: "B", schema: obj(["tenantId", "traceparent"], "tenantId", "traceparent") },
    ]);
    expect(r.schema?.required).toEqual(["traceparent", "tenantId"]);
    expect(Object.keys(props(r))).toEqual(["traceparent", "tenantId"]);
  });

  it("override wins over trait source", () => {
    const r = run(
      [{ name: "A", schema: obj([], "tenantId"), sources: { tenantId: { kind: "payload", pointer: "/tenantId" } } }],
      { overrides: { tenantId: { kind: "payload", pointer: "/account/tenantId" } } },
    );
    expect(props(r).tenantId["x-runtime-expression"]).toBe("$message.payload#/account/tenantId");
    expect(r.sources.tenantId).toEqual({ kind: "payload", pointer: "/account/tenantId" });
  });

  it("prefixes CloudEvents names per protocol and applies the emission table", () => {
    const contributors: HeaderContributor[] = [{
      name: "CloudEvents",
      schema: obj(["id", "specversion", "type"], "id", "specversion", "type"),
      sources: {
        id: { kind: "cloudevents", attribute: "id" },
        specversion: { kind: "cloudevents", attribute: "specversion" },
        type: { kind: "cloudevents", attribute: "type" },
      },
    }];
    const k = run(contributors, { cloudEventsDefaults: { type: "acme.p.c.order-created" } });
    expect(Object.keys(props(k))).toEqual(["ce_id", "ce_specversion", "ce_type"]);
    expect(k.schema?.required).toEqual(["ce_id", "ce_specversion", "ce_type"]);
    expect(props(k).ce_id["x-runtime-expression"]).toBe("$cloudEventsIdSupplier");
    expect(props(k).ce_specversion.const).toBe("1.0");
    expect(props(k).ce_type.default).toBe("acme.p.c.order-created");
    expect(props(k).ce_type).not.toHaveProperty("const");
    expect(Object.keys(k.sources)).toEqual(["ce_id", "ce_specversion", "ce_type"]);
    expect(Object.keys(props(run(contributors, { protocol: "http" })))).toContain("ce-id");
    expect(Object.keys(props(run(contributors, { protocol: "mqtt" })))).toContain("id");
  });

  it("errors on a CloudEvents source whose attribute differs from the header name, and does not rename or apply it", () => {
    const trait = run([{ name: "T", schema: obj([], "tenantId"), sources: { tenantId: { kind: "cloudevents", attribute: "id" } } }]);
    expect(trait.diagnostics.map((d) => [d.severity, d.code])).toContainEqual(["error", "HEADER_SOURCE_ATTRIBUTE_MISMATCH"]);
    expect(Object.keys(props(trait))).toEqual(["tenantId"]);
    expect(props(trait).tenantId).toEqual({ type: "string" });
    expect(trait.sources).toEqual({});
    const override = run([{ name: "T", schema: obj([], "tenantId") }], { overrides: { tenantId: { kind: "cloudevents", attribute: "time" } } });
    expect(override.diagnostics.map((d) => d.code)).toContain("HEADER_SOURCE_ATTRIBUTE_MISMATCH");
    expect(Object.keys(props(override))).toEqual(["tenantId"]);
    expect(override.rows[0].source).toBeUndefined();
  });

  it("reports an already-prefixed CloudEvents name", () => {
    const r = run([{ name: "T", schema: obj([], "ce_id"), sources: { ce_id: { kind: "cloudevents", attribute: "id" } } }]);
    expect(r.diagnostics.map((d) => [d.severity, d.code])).toContainEqual(["error", "CLOUDEVENTS_PREFIXED_NAME"]);
  });

  it("warns when contributors define a header differently, keeping the later one", () => {
    const r = run([
      { name: "A", schema: { type: "object", properties: { tenantId: { type: "string" } } } },
      { name: "B", schema: { type: "object", properties: { tenantId: { type: "integer" } } } },
    ]);
    expect(r.diagnostics.map((d) => [d.severity, d.code])).toEqual([["warning", "HEADER_REDEFINED"]]);
    expect(props(r).tenantId.type).toBe("integer");
  });

  it("does not warn when definitions are equal with a different key order", () => {
    const r = run([
      { name: "A", schema: { type: "object", properties: { t: { type: "string", format: "uuid", enum: ["a"] } } } },
      { name: "B", schema: { type: "object", properties: { t: { enum: ["a"], format: "uuid", type: "string" } } } },
    ]);
    expect(r.diagnostics).toEqual([]);
  });

  it("errors on an override for an unknown header", () => {
    const r = run([{ name: "A", schema: obj([], "a") }], { overrides: { nope: { kind: "supplier", name: "x" } } });
    expect(r.diagnostics.map((d) => [d.severity, d.code])).toEqual([["error", "HEADER_SOURCE_UNKNOWN_HEADER"]]);
    expect(r.sources).toEqual({});
  });

  it("constant, supplier, caller, subject and partitionkey", () => {
    const r = run([{
      name: "A",
      schema: obj([], "a", "b", "c", "subject", "partitionkey"),
      sources: {
        a: { kind: "constant", value: "x" },
        b: { kind: "supplier", name: "tracingIdSupplier" },
        c: { kind: "caller" },
        subject: { kind: "cloudevents", attribute: "subject" },
        partitionkey: { kind: "cloudevents", attribute: "partitionkey" },
      },
    }]);
    expect(props(r).a.default).toBe("x");
    expect(props(r).b["x-runtime-expression"]).toBe("$tracingIdSupplier");
    expect(props(r).c).toEqual({ type: "string" });
    expect(props(r).ce_subject).toEqual({ type: "string" });
    expect(props(r).ce_partitionkey).toEqual({ type: "string" });
  });

  it("returns no schema without contributors", () => {
    expect(run([]).schema).toBeUndefined();
  });
});

describe("applySourceToProperty", () => {
  it("leaves a CloudEvents attribute with no known default unchanged", () => {
    expect(applySourceToProperty({ type: "string" }, { kind: "cloudevents", attribute: "source" })).toEqual({ type: "string" });
  });
});

describe("sourceFromExpression", () => {
  it.each<HeaderSource>([
    { kind: "payload", pointer: "/tenantId" },
    { kind: "payload", pointer: "/a/b~1c" },
    { kind: "supplier", name: "tenantSupplier" },
    { kind: "cloudevents", attribute: "id" },
    { kind: "cloudevents", attribute: "time" },
  ])("reads back what applySourceToProperty wrote: %j", (source) => {
    const expr = applySourceToProperty({ type: "string" }, source)["x-runtime-expression"] as string;
    expect(sourceFromExpression(expr)).toEqual(source);
  });
  it.each(["", "$", "tenant", "$message.headers#/x", "$message.payload#", "$message.payload#/a~2", "$1abc", "$a.b", "$a b"])("refuses %j", (expr) => {
    expect(sourceFromExpression(expr)).toBeUndefined();
  });
});

describe("effectiveHeaders: a message's caller override", () => {
  const trait: HeaderContributor = {
    name: "Tenant", schema: obj(["tenant"], "tenant", "region"),
    sources: { tenant: { kind: "supplier", name: "tenantSupplier" }, region: { kind: "constant", value: "eu" } },
  };

  it("clears the trait's source: nothing is emitted for that header and it stays required", () => {
    const r = run([trait], { overrides: { tenant: { kind: "caller" } } });
    expect(props(r).tenant).toEqual({ type: "string" });
    expect(r.schema?.required).toEqual(["tenant"]);
    expect(r.sources).not.toHaveProperty("tenant");
    expect(props(r).region.default).toBe("eu");
    expect(r.diagnostics).toEqual([]);
  });

  it("still reports an override for a header the message does not have", () => {
    const r = run([trait], { overrides: { nope: { kind: "caller" } } });
    expect(r.diagnostics.map((d) => d.code)).toEqual(["HEADER_SOURCE_UNKNOWN_HEADER"]);
  });
});

describe("effectiveHeaders: rows", () => {
  const ce: HeaderContributor = { name: "CloudEvents", schema: obj(["id"], "id", "type"), sources: { id: { kind: "cloudevents", attribute: "id" } } };
  const tenant: HeaderContributor = { name: "Tenant", schema: obj(["tenant"], "tenant"), sources: { tenant: { kind: "supplier", name: "s" } } };
  const row = (r: ReturnType<typeof run>, h: string) => r.rows.find((x) => x.header === h);

  it("lists authored and emitted names, required, definer and where each source comes from", () => {
    const r = run([ce, tenant]);
    expect(r.rows.map((x) => [x.header, x.emitted, x.required, x.definedBy, x.sourceOrigin])).toEqual([
      ["id", "ce_id", true, "CloudEvents", "CloudEvents"],
      ["type", "ce_type", false, "CloudEvents", "caller"],
      ["tenant", "tenant", true, "Tenant", "Tenant"],
    ]);
    expect(run([ce], { protocol: "http" }).rows[0].emitted).toBe("ce-id");
  });

  it("the last trait that sets a source wins, then the message", () => {
    const later: HeaderContributor = { name: "Later", schema: {}, sources: { tenant: { kind: "constant", value: "x" } } };
    expect(row(run([tenant, later]), "tenant")?.sourceOrigin).toBe("Later");
    const r = run([tenant, later], { overrides: { tenant: { kind: "payload", pointer: "/t" } } });
    expect(row(r, "tenant")).toMatchObject({ source: { kind: "payload", pointer: "/t" }, sourceOrigin: "message", inherited: { kind: "constant", value: "x" } });
  });

  it("a caller override leaves no source but keeps what the traits would give", () => {
    const r = row(run([tenant], { overrides: { tenant: { kind: "caller" } } }), "tenant");
    expect(r?.source).toBeUndefined();
    expect(r?.sourceOrigin).toBe("message");
    expect(r?.inherited).toEqual({ kind: "supplier", name: "s" });
  });
});

describe("cloudEventsHeaderName", () => {
  it("prefixes an attribute per the protocol binding", () => {
    expect(cloudEventsHeaderName("id", "kafka")).toBe("ce_id");
    expect(cloudEventsHeaderName("id", "pulsar")).toBe("ce_id");
    expect(cloudEventsHeaderName("id", "http")).toBe("ce-id");
    expect(cloudEventsHeaderName("id", "amqp")).toBe("cloudEvents_id");
    expect(cloudEventsHeaderName("id", "mqtt")).toBe("id");
  });

  it("maps datacontenttype to the content-type header on Kafka, Pulsar and HTTP", () => {
    expect(cloudEventsHeaderName("datacontenttype", "kafka")).toBe("content-type");
    expect(cloudEventsHeaderName("datacontenttype", "pulsar")).toBe("content-type");
    for (const p of ["http", "https", "ws", "wss"]) expect(cloudEventsHeaderName("datacontenttype", p)).toBe("Content-Type");
    expect(cloudEventsHeaderName("datacontenttype", "amqp")).toBe("cloudEvents_datacontenttype");
  });
});

describe("cloudEventsDialect", () => {
  it("is the same for protocols that name every attribute the same way", () => {
    expect(cloudEventsDialect("kafka")).toBe(cloudEventsDialect("pulsar"));
    expect(cloudEventsDialect("http")).toBe(cloudEventsDialect("wss"));
    expect(cloudEventsDialect("kafka")).not.toBe(cloudEventsDialect("http"));
    // NATS keeps ce_datacontenttype, Kafka maps it to content-type: the prefix alone does not make them the same
    expect(cloudEventsDialect("kafka")).not.toBe(cloudEventsDialect("nats"));
  });
});

describe("effectiveHeaders: CloudEvents header names", () => {
  const ce: HeaderContributor = {
    name: "CloudEvents",
    schema: obj(["id", "type"], "id", "type", "subject", "datacontenttype", "tenantId"),
    sources: { id: { kind: "cloudevents", attribute: "id" }, type: { kind: "cloudevents", attribute: "type" } },
  };

  it("prefixes every CloudEvents attribute of a contributor that has a CloudEvents source, one without a source too", () => {
    const r = run([ce]);
    expect(Object.keys(props(r))).toEqual(["ce_id", "ce_type", "ce_subject", "content-type", "tenantId"]);
    expect(r.rows.find((x) => x.header === "subject")?.emitted).toBe("ce_subject");
  });

  it("keeps the prefix when the message leaves a CloudEvents header to the caller", () => {
    const r = run([ce], { overrides: { type: { kind: "caller" } }, cloudEventsDefaults: { type: "acme.order" } });
    expect(props(r)).toHaveProperty("ce_type");
    expect(props(r).ce_type).not.toHaveProperty("default");
    expect(r.schema?.required).toEqual(["ce_id", "ce_type"]);
  });

  it("names datacontenttype after the protocol's content-type header", () => {
    expect(Object.keys(props(run([ce], { protocol: "http" })))).toEqual(["ce-id", "ce-type", "ce-subject", "Content-Type", "tenantId"]);
    expect(Object.keys(props(run([ce], { protocol: "pulsar" })))).toContain("content-type");
  });

  it("leaves attribute-named headers alone in a contributor with no CloudEvents source", () => {
    const plain: HeaderContributor = { name: "Plain", schema: obj([], "type", "subject") };
    expect(Object.keys(props(run([plain])))).toEqual(["type", "subject"]);
  });
});
