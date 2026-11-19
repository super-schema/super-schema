import { describe, expect, it } from "vitest";
import { eventRegistryNodes } from "@/lib/deployments/event-registry";
import { recordName, strategySubject } from "@/lib/deployments/subject-naming";
import type { ResolvedChannel, ResolvedEventSpec, ResolvedMessage } from "@/lib/event-specs/types";

const avro = (name: string, fields: unknown[] = []) => ({ format: "avro" as const, schema: { type: "record", name, namespace: "com.acme.orders", fields } as never });
const message = (id: string, name: string, extra: Partial<ResolvedMessage> = {}): ResolvedMessage => ({ id, name, productSlug: "orders", traitRefs: [], payloads: [avro(name)], ...extra });
const channel = (extra: Partial<ResolvedChannel> = {}): ResolvedChannel => ({ id: "c1", name: "orders", productSlug: "orders", address: "orders.order-events.v1", protocol: "kafka", profile: { format: "avro" }, ...extra });
const spec = (messages: ResolvedMessage[], channels: ResolvedChannel[] = [channel()]): ResolvedEventSpec => ({
  productSlug: "orders",
  operations: [{ key: "publish", action: "send", channelRef: "c1", messageRefs: messages.map((m) => m.id), traitRefs: [] }],
  channels, messages, traits: [],
} as unknown as ResolvedEventSpec);

describe("subject naming", () => {
  it("derives record names per format", () => {
    expect(recordName("AVRO", JSON.stringify({ type: "record", name: "A", namespace: "x.y" }))).toBe("x.y.A");
    expect(recordName("AVRO", JSON.stringify({ type: "record", name: "x.y.A", namespace: "ignored" }))).toBe("x.y.A");
    expect(recordName("PROTOBUF", 'syntax = "proto3";\npackage acme;\nmessage Order { string id = 1; }\n')).toBe("acme.Order");
    expect(recordName("JSON", JSON.stringify({ title: "Order" }))).toBe("Order");
    expect(() => recordName("JSON", "{}")).toThrow(/no title/);
  });
  it("builds subjects per strategy and refuses parameterised topics", () => {
    const record = () => "com.acme.Order";
    expect(strategySubject("topic", { topic: "orders", role: "key", record })).toBe("orders-key");
    expect(strategySubject("record", { topic: null, role: "value", record })).toBe("com.acme.Order");
    expect(strategySubject("topic-record", { topic: "orders", role: "value", record })).toBe("orders-com.acme.Order");
    expect(() => strategySubject("topic", { topic: "orders.{region}", role: "value", record })).toThrow(/fixed channel address/);
  });
});

describe("event registry nodes", () => {
  it("registers the value and key of a single-message topic under the topic strategy", () => {
    const keyed = message("m1", "OrderCreated", { keys: [avro("OrderKey")] });
    const { nodes } = eventRegistryNodes(spec([keyed]), "topic");
    expect(nodes.map((n) => [n.subject, n.schemaType])).toEqual([["orders.order-events.v1-value", "AVRO"], ["orders.order-events.v1-key", "AVRO"]]);
    expect(nodes.every((n) => n.dependencies.length === 0)).toBe(true);
  });
  it("refuses several message types on one topic under the topic strategy, and names them per record otherwise", () => {
    const two = spec([message("m1", "OrderCreated"), message("m2", "OrderCancelled")]);
    expect(() => eventRegistryNodes(two, "topic")).toThrow(/record or topic-record/);
    expect(eventRegistryNodes(two, "topic-record").nodes.map((n) => n.subject)).toEqual([
      "orders.order-events.v1-com.acme.orders.OrderCreated",
      "orders.order-events.v1-com.acme.orders.OrderCancelled",
    ]);
    expect(eventRegistryNodes(two, "record").nodes.map((n) => n.subject)).toEqual(["com.acme.orders.OrderCreated", "com.acme.orders.OrderCancelled"]);
  });
  it("needs a fixed address for topic strategies only", () => {
    const parameterised = spec([message("m1", "OrderCreated")], [channel({ address: "orders.{region}" })]);
    expect(() => eventRegistryNodes(parameterised, "topic")).toThrow(/parameterised address/);
    expect(eventRegistryNodes(parameterised, "record").nodes).toHaveLength(1);
  });
  it("dedupes one record shared by two channels and refuses one subject with two schemas", () => {
    const m = message("m1", "OrderCreated");
    const twoChannels = { ...spec([m], [channel(), channel({ id: "c2", name: "audit", address: "audit.v1" })]), operations: [
      { key: "a", action: "send", channelRef: "c1", messageRefs: ["m1"], traitRefs: [] },
      { key: "b", action: "send", channelRef: "c2", messageRefs: ["m1"], traitRefs: [] },
    ] } as unknown as ResolvedEventSpec;
    expect(eventRegistryNodes(twoChannels, "record").nodes).toHaveLength(1);
    const clash = spec([message("m1", "OrderCreated"), message("m2", "OrderCreated", { payloads: [avro("OrderCreated", [{ name: "id", type: "string" }])] })]);
    expect(() => eventRegistryNodes(clash, "record")).toThrow(/two different schemas/);
  });
  it("picks the payload in the message's profile and strips internal keys", () => {
    const m = message("m1", "OrderCreated", { profile: { format: "json-schema", dialect: "2020-12" }, payloads: [avro("OrderCreated"), { format: "json-schema", dialect: "2020-12", schema: { title: "OrderCreated", type: "object", "x-internal": true } }] });
    const strip = <T,>(v: T): T => { const rest = { ...(v as Record<string, unknown>) }; delete rest["x-internal"]; return rest as T; };
    const [node] = eventRegistryNodes(spec([m]), "topic", strip).nodes;
    expect(node.schemaType).toBe("JSON");
    expect(JSON.parse(node.schema)).toEqual({ title: "OrderCreated", type: "object" });
  });
  it("refuses Protobuf payloads that import other files", () => {
    const m = message("m1", "OrderCreated", { profile: { format: "protobuf" }, payloads: [{ format: "protobuf", schema: 'syntax = "proto3";\nimport "acme/money.proto";\nmessage OrderCreated {}\n' }] });
    expect(() => eventRegistryNodes(spec([m]), "topic")).toThrow(/self-contained/);
  });
});
