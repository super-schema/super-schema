import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { buildEventInputs } from "@/lib/repository-layout";
import { gitDeliveryIssues, headerExtensions } from "@/lib/repository-layout/event-inputs";
import { suggestExtensionName } from "@/lib/repository-layout/cloudevents-extensions";
import type { JsonObject, ResolvedEventSpec, ResolvedMessage, ResolvedTrait } from "@/lib/event-specs/types";

const JSON2020 = "application/schema+json;version=2020-12";
const AVRO = "application/vnd.apache.avro+json;version=1.9.0";
const jsonPayload = { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: { id: { $ref: "#/$defs/Id" } }, $defs: { Id: { type: "string" } } };
const rebased = (name: string) => ({ ...jsonPayload, properties: { id: { $ref: `#/components/messages/${name}/payload/schema/$defs/Id` } } });
const avro = (name: string) => ({ type: "record", name, fields: [{ name: "id", type: "string" }] });

const message = (id: string, payloads: ResolvedMessage["payloads"], extra: Partial<ResolvedMessage> = {}): ResolvedMessage => ({ id, name: id, productSlug: "accounts", traitRefs: [], payloads, ...extra });
const spec = (messages: ResolvedMessage[], extra: Partial<ResolvedEventSpec> = {}): ResolvedEventSpec => ({ productSlug: "accounts", info: { title: "t", version: "1.0.0" }, servers: [], operations: [], channels: [], messages, traits: [], components: {}, ...extra });
const doc = (messages: Record<string, JsonObject>, extra: JsonObject = {}) => stringify({ asyncapi: "3.0.0", ...extra, components: { messages } });
const file = (out: ReturnType<typeof buildEventInputs>, path: string) => out.files.find((f) => f.path === path)?.content;

describe("buildEventInputs", () => {
  it("writes ESC's single-message files from the resolved artifact and annotates the generated document", () => {
    const out = buildEventInputs({
      event: "account-changed",
      yaml: doc({ AccountChanged: { name: "AccountChanged", payload: { schemaFormat: JSON2020, schema: rebased("AccountChanged") }, examples: [{ name: "basic", headers: { ce_id: "evt-1", ce_source: "/x", region: "eu" }, payload: { id: "1" } }] } }),
      resolved: spec([message("AccountChanged", [{ format: "json-schema", dialect: "2020-12", schema: jsonPayload }])]),
      entities: { AccountChanged: { id: "e1", name: "AccountData", version: "1.0.0" } },
    });
    expect(out.files.map((f) => f.path)).toEqual(["account-changed.schema.json", "account-changed.example.yaml", "account-changed.metadata.yaml", "generated/asyncapi/account-changed.event.yaml"]);
    expect(JSON.parse(file(out, "account-changed.schema.json")!)).toEqual(jsonPayload);
    expect(file(out, "account-changed.metadata.yaml")).toBe("{}\n");
    expect(parse(file(out, "account-changed.example.yaml")!)).toEqual({ id: "evt-1", source: "/x", time: "2026-01-01T00:00:00Z", datacontenttype: "application/json", region: "eu", data: { id: "1" } });
    const generated = parse(file(out, "generated/asyncapi/account-changed.event.yaml")!).components.messages.AccountChanged;
    expect(generated["x-superschema-input"]).toEqual({ payload: "account-changed.schema.json", example: "account-changed.example.yaml" });
    expect(generated["x-superschema-entity"]).toEqual({ name: "AccountData", version: "1.0.0" });
    expect(generated.payload.schema).toEqual(rebased("AccountChanged"));
    expect(out.messages).toEqual([{ key: "AccountChanged", message: "AccountChanged", segment: "AccountChanged", files: { payload: "account-changed.schema.json", example: "account-changed.example.yaml" }, entity: { id: "e1", name: "AccountData", version: "1.0.0" } }]);
    expect(out.format).toBe("json-schema");
    expect(out.notes).toEqual([]);
  });

  it("names per-message files for several messages and maps them, with trait extensions, headers and keys", () => {
    const trait: ResolvedTrait = { id: "CE", name: "CloudEvents", kind: "MESSAGE", ownerSlug: "acme", spec: { headers: { type: "object", required: ["ce_pyplcasetype"], properties: {
      ce_id: { type: "string" }, ce_source: { type: "string" },
      ce_pyplcasetype: { type: "string", description: "Case type.", enum: ["AML", "FRAUD"], examples: ["AML"] },
    } } } };
    const out = buildEventInputs({
      event: "account-lifecycle",
      yaml: doc({
        AccountClosed: { name: "AccountClosed", payload: { schemaFormat: AVRO, schema: avro("Closed") } },
        AccountOpened: { name: "AccountOpened", payload: { schemaFormat: AVRO, schema: avro("Opened") }, examples: [{ payload: { id: "1" } }] },
      }),
      resolved: spec([
        message("AccountOpened", [{ format: "avro", schema: avro("Opened") }], { traitRefs: ["CE"], keys: [{ format: "avro", schema: "string" as never }, { format: "avro", schema: { type: "string" } }] }),
        message("AccountClosed", [{ format: "avro", schema: avro("Closed") }], { traitRefs: ["CE"], headers: { format: "json-schema", schema: { type: "object", properties: { region: { type: "string" } } } }, contentType: "application/json" }),
      ], { traits: [trait] }),
      entities: {},
    });
    expect(out.files.map((f) => f.path).sort()).toEqual([
      "account-lifecycle.AccountClosed.headers.schema.json", "account-lifecycle.AccountClosed.schema.avsc",
      "account-lifecycle.AccountOpened.example.yaml", "account-lifecycle.AccountOpened.schema.avsc",
      "account-lifecycle.metadata.yaml", "generated/asyncapi/account-lifecycle.event.yaml",
    ]);
    expect(parse(file(out, "account-lifecycle.metadata.yaml")!)).toEqual({
      cloudEvents: { extensions: { pyplcasetype: { description: "Case type.", type: "string", required: true, enum: ["AML", "FRAUD"], example: "AML" } } },
      messages: {
        AccountClosed: { message: "AccountClosed", payload: "account-lifecycle.AccountClosed.schema.avsc", headers: "account-lifecycle.AccountClosed.headers.schema.json" },
        AccountOpened: { message: "AccountOpened", payload: "account-lifecycle.AccountOpened.schema.avsc", example: "account-lifecycle.AccountOpened.example.yaml" },
      },
    });
    expect(parse(file(out, "account-lifecycle.AccountOpened.example.yaml")!).datacontenttype).toBe("application/avro");
    expect(out.notes).toEqual(["Message AccountClosed has no example; no example file was written", "Message AccountClosed declares contentType application/json for an Avro payload"]);
  });

  it.each([
    ["draft-07", doc({ M: { name: "M", payload: { schemaFormat: "application/schema+json;version=draft-07", schema: {} } } }), spec([message("M", [])]), /M was published with a JSON Schema draft-07 payload; Git delivery needs Avro or JSON Schema 2020-12/],
    ["no payload", doc({ M: { name: "M" } }), spec([message("M", [])]), /Message M has no payload in the published document/],
    ["Protobuf", doc({ M: { name: "M", payload: { schemaFormat: "application/vnd.google.protobuf;version=3", schema: "syntax" } } }), spec([message("M", [])]), /uses Protobuf/],
    ["two channels", doc({ M: { name: "M", payload: { schemaFormat: AVRO, schema: avro("M") } } }, { channels: { a: {}, b: {} } }), spec([message("M", [{ format: "avro", schema: avro("M") }])]), /declares 2 channels/],
    ["mixed formats", doc({ A: { name: "A", payload: { schemaFormat: AVRO, schema: avro("A") } }, B: { name: "B", payload: { schemaFormat: JSON2020, schema: rebased("B") } } }),
      spec([message("A", [{ format: "avro", schema: avro("A") }]), message("B", [{ format: "json-schema", dialect: "2020-12", schema: jsonPayload }])]), /use different payload formats/],
    ["several formats of one message", doc({ M_avro: { name: "M", payload: { schemaFormat: AVRO, schema: avro("M") } }, M_json2020: { name: "M", payload: { schemaFormat: JSON2020, schema: rebased("M_json2020") } } }),
      spec([message("M", [{ format: "avro", schema: avro("M") }])]), /emitted in several formats/],
    ["a ce_ application header", doc({ M: { name: "M", payload: { schemaFormat: AVRO, schema: avro("M") } } }),
      spec([message("M", [{ format: "avro", schema: avro("M") }], { headers: { format: "json-schema", schema: { type: "object", properties: { ce_region: {} } } } })]), /ce_region uses the ce_ prefix/],
    ["a drifted payload", doc({ M: { name: "M", payload: { schemaFormat: AVRO, schema: avro("Other") } } }), spec([message("M", [{ format: "avro", schema: avro("M") }])]), /differ; republish/],
    ["a non-string extension", doc({ M: { name: "M", payload: { schemaFormat: AVRO, schema: avro("M") } } }),
      spec([message("M", [{ format: "avro", schema: avro("M") }], { traitRefs: ["T"] })], { traits: [{ id: "T", name: "Routing", kind: "MESSAGE", ownerSlug: "x", spec: { headers: { type: "object", properties: { priority: { type: "integer", description: "d" } } } } }] }),
      /Trait Routing, header priority: CloudEvents extensions are strings/],
    ["segments differing only in case", doc({ OrderPlaced: { name: "OrderPlaced", payload: { schemaFormat: AVRO, schema: avro("A") } }, orderplaced: { name: "orderplaced", payload: { schemaFormat: AVRO, schema: avro("B") } } }),
      spec([message("OrderPlaced", [{ format: "avro", schema: avro("A") }]), message("orderplaced", [{ format: "avro", schema: avro("B") }])]), /same file name segment \(ignoring case\)/],
    ["a message key that cannot name a file among several", doc({ ".x": { name: ".x", payload: { schemaFormat: AVRO, schema: avro("A") } }, B: { name: "B", payload: { schemaFormat: AVRO, schema: avro("B") } } }),
      spec([message(".x", [{ format: "avro", schema: avro("A") }]), message("B", [{ format: "avro", schema: avro("B") }])]), /Message key ".x" names its files/],
  ])("refuses %s", (_, yaml, resolved, error) => {
    expect(() => buildEventInputs({ event: "e", yaml, resolved, entities: {} })).toThrow(error);
  });

  it("accepts a single message whose key cannot name a file: its key names no file", () => {
    const yaml = doc({ ".x": { name: ".x", payload: { schemaFormat: AVRO, schema: avro("A") } } });
    const resolved = spec([message(".x", [{ format: "avro", schema: avro("A") }])]);
    expect(gitDeliveryIssues(parse(yaml), resolved)).toEqual([]);
    expect(buildEventInputs({ event: "e", yaml, resolved, entities: {} }).files.map((f) => f.path)).toContain("e.schema.avsc");
  });

  describe("headerExtensions with header sources", () => {
    const headers = { type: "object", properties: { tenantId: { type: "string" } } } as JsonObject;
    it("skips payload and supplier headers (no name-rule error)", () => {
      expect(headerExtensions("T", headers, { tenantId: { kind: "payload", pointer: "/tenantId" } })).toEqual({});
      expect(headerExtensions("T", headers, { tenantId: { kind: "supplier", name: "tenantSupplier" } })).toEqual({});
    });
    it("keeps the name rule without a source or for caller, constant and cloudevents sources", () => {
      expect(() => headerExtensions("T", headers)).toThrow(/extension name/);
      for (const source of [{ kind: "caller" }, { kind: "constant", value: "x" }, { kind: "cloudevents", attribute: "subject" }] as const) {
        expect(() => headerExtensions("T", headers, { tenantId: source })).toThrow(/extension name/);
      }
    });
  });

  describe("every issue at once", () => {
    const routing: ResolvedTrait = {
      id: "T", name: "type", kind: "MESSAGE", ownerSlug: "x",
      spec: { headers: { type: "object", properties: { caseType: { type: "string", description: "d" }, priority: { type: "integer" } } } },
    };
    const twoChannels = { channels: { a: {}, b: {} } };
    const document = { asyncapi: "3.0.0", ...twoChannels, components: { messages: { M: { name: "M", payload: { schemaFormat: AVRO, schema: avro("M") } } } } };
    const resolved = spec([message("M", [{ format: "avro", schema: avro("M") }], { traitRefs: ["T"] })], { traits: [routing] });

    it("gitDeliveryIssues lists the channel rule and every header issue of the trait", () => {
      expect(gitDeliveryIssues(document, resolved)).toEqual([
        "This event declares 2 channels; an event delivered to Git is one topic. Keep one channel (it may list several protocols) and republish",
        "Trait type, header caseType: a CloudEvents extension name is 2–20 lowercase letters and digits, starting with a letter",
        'Trait type, header priority: CloudEvents extensions are strings (found "integer")',
        "Trait type, header priority: add a description",
      ]);
    });

    it("buildEventInputs refuses with all of them in one error", () => {
      expect(() => buildEventInputs({ event: "e", yaml: stringify(document), resolved, entities: {} })).toThrow(/2 channels.*header caseType.*header priority: CloudEvents extensions are strings.*header priority: add a description/);
    });

    it("counts the protocol boxes of one channel as one topic, and separate channels as separate topics", () => {
      const fine = spec([message("M", [{ format: "avro", schema: avro("M") }])]);
      const profile = { format: "avro" as const };
      const box = (id: string, protocol: string, group?: string) => ({ id, name: id, productSlug: "accounts", address: "accounts.v1", protocol, profile, ...(group ? { group } : {}) });
      const kafkaPulsar = { ...document, channels: { kafka: {}, pulsar: {} } };
      expect(gitDeliveryIssues(kafkaPulsar, { ...fine, channels: [box("kafka", "kafka", "orders"), box("pulsar", "pulsar", "orders")] })).toEqual([]);
      expect(gitDeliveryIssues(kafkaPulsar, { ...fine, channels: [box("kafka", "kafka", "orders"), box("pulsar", "pulsar", "payments")] })).toEqual([
        "This event declares 2 channels; an event delivered to Git is one topic. Keep one channel (it may list several protocols) and republish",
      ]);
      // An external channel (no group) is a topic of its own.
      expect(gitDeliveryIssues(kafkaPulsar, { ...fine, channels: [box("kafka", "kafka", "orders"), box("ext", "kafka")] })).toHaveLength(1);
    });

    it("gitDeliveryIssues is empty for an event Git accepts", () => {
      const fine = spec([message("M", [{ format: "avro", schema: avro("M") }])]);
      expect(gitDeliveryIssues({ ...document, channels: undefined }, fine)).toEqual([]);
    });
  });

  it.each([
    ["caseType", "casetype"], ["case_type", "casetype"], ["ce_TraceState", "tracestate"], ["9lives", "x9lives"],
    ["a-very-long-header-name-indeed", "averylongheadernamei"], ["--", null], ["x", null],
  ])("suggests %s → %s as the extension name", (raw, expected) => {
    expect(suggestExtensionName(raw)).toBe(expected);
  });
});
