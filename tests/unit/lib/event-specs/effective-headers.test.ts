import { describe, it, expect } from "vitest";
import { applySourceToProperty, cloudEventsPrefix, sourceFromExpression, effectiveHeaders, type HeaderContributor } from "@/lib/event-specs/effective-headers";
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
