import { describe, it, expect } from "vitest";
import { parse } from "yaml";
import { assembleAsyncApi3 } from "@/lib/event-specs/assemble";
import type { Diagnostic, JsonObject, ResolvedChannel, ResolvedEventSpec, ResolvedMessage, ResolvedTrait, SchemaArtifact } from "@/lib/event-specs/types";
import { channel, deepFreeze, jsonObject, message, operation, spec } from "./fixtures/builders";
import { SPEC_6_2_CHECKOUT_YAML, checkoutServiceSpec, ordersChannel, orderCreatedV13 } from "./fixtures/worked-example";

const at = (doc: JsonObject, ...path: string[]): unknown =>
  path.reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], doc);

describe("assembleAsyncApi3 — spec §6.2 worked example", () => {
  it("produces the documented checkout-service document with no diagnostics", () => {
    const { document, diagnostics } = assembleAsyncApi3(checkoutServiceSpec);
    expect(document).toEqual(parse(SPEC_6_2_CHECKOUT_YAML));
    expect(diagnostics).toEqual([]);
  });

  it("emits top-level keys in canonical AsyncAPI order", () => {
    const { document } = assembleAsyncApi3(checkoutServiceSpec);
    expect(Object.keys(document)).toEqual(["asyncapi", "info", "servers", "channels", "operations", "components"]);
    expect(Object.keys(at(document, "components", "messages", "OrderCreated") as object)).toEqual([
      "contentType",
      "traits",
      "headers",
      "payload",
      "bindings",
    ]);
  });

  it("never mutates its input", () => {
    const frozen = deepFreeze(structuredClone(checkoutServiceSpec));
    expect(() => assembleAsyncApi3(frozen)).not.toThrow();
    expect(frozen).toEqual(checkoutServiceSpec);
  });

  it("is independent of input array order", () => {
    const extra = channel({ id: "ch-refunds", name: "refunds" });
    const refund = message({ id: "msgv-refund", name: "RefundIssued" });
    const base = spec({
      channels: [ordersChannel, extra],
      messages: [orderCreatedV13, refund],
      traits: checkoutServiceSpec.traits,
      servers: [
        { key: "b", host: "b:9092", protocol: "kafka" },
        { key: "a", host: "a:9092", protocol: "kafka" },
      ],
      operations: [
        operation({ key: "z", channelRef: extra.id, messageRefs: [refund.id] }),
        operation({ key: "a", channelRef: ordersChannel.id, messageRefs: [orderCreatedV13.id] }),
      ],
    });
    const shuffled: ResolvedEventSpec = {
      ...base,
      channels: [...base.channels].reverse(),
      messages: [...base.messages].reverse(),
      servers: [...base.servers].reverse(),
      operations: [...base.operations].reverse(),
    };
    const a = assembleAsyncApi3(base);
    const b = assembleAsyncApi3(shuffled);
    expect(JSON.stringify(b.document)).toBe(JSON.stringify(a.document));
    expect(Object.keys(at(a.document, "servers") as object)).toEqual(["a", "b"]);
    expect(Object.keys(at(a.document, "operations") as object)).toEqual(["a", "z"]);
  });
});

describe("name-clash qualification", () => {
  it("qualifies a foreign channel that clashes with a home channel (checkout.orders)", () => {
    const fraudOrders = channel({
      id: "ch-fraud-orders",
      name: "orders",
      productSlug: "fraud",
      address: "risk.orders.v1",
    });
    const scored = message({ id: "msgv-scored", name: "OrderScored", productSlug: "fraud" });
    const { document, diagnostics } = assembleAsyncApi3(
      spec({
        productSlug: "fraud",
        channels: [ordersChannel, fraudOrders],
        messages: [{ ...orderCreatedV13, traitRefs: [] }, scored],
        operations: [
          operation({
            key: "consume",
            action: "receive",
            channelRef: ordersChannel.id,
            messageRefs: [orderCreatedV13.id],
          }),
          operation({ key: "publish", channelRef: fraudOrders.id, messageRefs: [scored.id] }),
        ],
      }),
    );
    expect(Object.keys(at(document, "channels") as object)).toEqual(["checkout.orders", "orders"]);
    expect(at(document, "channels", "orders", "address")).toBe("risk.orders.v1");
    expect(at(document, "operations", "consume")).toEqual({
      action: "receive",
      channel: { $ref: "#/channels/checkout.orders" },
      messages: [{ $ref: "#/channels/checkout.orders/messages/OrderCreated" }],
    });
    expect(diagnostics).toEqual([]);
  });

  it("suffixes one Message used in two formats (OrderCreated_avro / OrderCreated_json)", () => {
    const jsonOrders = channel({ id: "ch-orders-json", name: "orders-json", profile: { format: "json-schema" } });
    const msg = message({ id: "msgv-oc", name: "OrderCreated" });
    const { document } = assembleAsyncApi3(
      spec({
        channels: [ordersChannel, jsonOrders],
        messages: [msg],
        operations: [
          operation({ key: "avro", channelRef: ordersChannel.id, messageRefs: [msg.id] }),
          operation({ key: "json", channelRef: jsonOrders.id, messageRefs: [msg.id] }),
        ],
      }),
    );
    const messages = at(document, "components", "messages") as Record<string, JsonObject>;
    expect(Object.keys(messages)).toEqual(["OrderCreated_avro", "OrderCreated_json"]);
    expect(messages.OrderCreated_avro.name).toBe("OrderCreated");
    expect(at(messages.OrderCreated_avro, "payload", "schemaFormat")).toBe(
      "application/vnd.apache.avro+json;version=1.9.0",
    );
    expect(at(messages.OrderCreated_json, "payload", "schemaFormat")).toBe("application/schema+json;version=draft-07");
    expect(at(document, "channels", "orders-json", "messages")).toEqual({
      OrderCreated_json: { $ref: "#/components/messages/OrderCreated_json" },
    });
    expect(at(document, "operations", "json", "messages")).toEqual([
      { $ref: "#/channels/orders-json/messages/OrderCreated_json" },
    ]);
  });

  it("disambiguates two versions of one Message in one spec with a warning", () => {
    const v1 = message({ id: "msgv-1", name: "OrderCreated" });
    const v2 = message({ id: "msgv-2", name: "OrderCreated" });
    const { document, diagnostics } = assembleAsyncApi3(
      spec({
        channels: [ordersChannel],
        messages: [v2, v1],
        operations: [operation({ key: "send", channelRef: ordersChannel.id, messageRefs: [v1.id, v2.id] })],
      }),
    );
    expect(Object.keys(at(document, "components", "messages") as object)).toEqual(["OrderCreated", "OrderCreated_2"]);
    expect(diagnostics).toEqual([
      {
        severity: "warning",
        code: "NAME_DISAMBIGUATED",
        message: 'Name clash resolved with a numeric suffix: "OrderCreated_2"',
        pointer: "/components/messages/OrderCreated_2",
      },
    ]);
  });
});

describe("message schemas", () => {
  it("rejects a non-object headers schema and omits headers", () => {
    const msg = message({ id: "m", name: "M", headers: { format: "json-schema", schema: { type: "string" } } });
    const { document, diagnostics } = assembleAsyncApi3(
      spec({
        channels: [ordersChannel],
        messages: [msg],
        operations: [operation({ key: "o", channelRef: ordersChannel.id, messageRefs: ["m"] })],
      }),
    );
    expect(at(document, "components", "messages", "M", "headers")).toBeUndefined();
    expect(diagnostics.map((d) => [d.code, d.pointer])).toEqual([
      ["HEADERS_NOT_OBJECT_SCHEMA", "/components/messages/M/headers"],
    ]);
  });

  it("places an Avro key on Avro Kafka channels and a JSON Schema key on JSON Kafka channels", () => {
    const keys: SchemaArtifact[] = [
      { format: "avro", schema: { type: "string" } },
      { format: "json-schema", schema: { type: "string", format: "uuid" } },
    ];
    const jsonOrders = channel({ id: "ch-json", name: "orders-json", profile: { format: "json-schema" } });
    const msg = message({ id: "m", name: "M", keys, bindings: { kafka: { schemaIdLocation: "header" } } });
    const { document } = assembleAsyncApi3(
      spec({
        channels: [ordersChannel, jsonOrders],
        messages: [msg],
        operations: [
          operation({ key: "a", channelRef: ordersChannel.id, messageRefs: ["m"] }),
          operation({ key: "j", channelRef: jsonOrders.id, messageRefs: ["m"] }),
        ],
      }),
    );
    expect(at(document, "components", "messages", "M_avro", "bindings")).toEqual({
      kafka: {
        // The Kafka binding takes a JSON Schema Object: an Avro key is tagged with its schemaFormat (a bare record would be rejected).
        key: { schemaFormat: "application/vnd.apache.avro+json;version=1.9.0", schema: { type: "string" } },
        schemaIdLocation: "header",
      },
    });
    expect(at(document, "components", "messages", "M_json", "bindings")).toEqual({
      kafka: { key: { type: "string", format: "uuid" }, schemaIdLocation: "header" },
    });
  });

  it("does not place a key for non-Kafka channels, and reports a missing key format", () => {
    const pulsar = channel({ id: "ch-p", name: "p", protocol: "pulsar" });
    const keyed = message({ id: "m", name: "M", keys: [{ format: "json-schema", schema: { type: "string" } }] });
    const onPulsar = assembleAsyncApi3(
      spec({
        channels: [pulsar],
        messages: [keyed],
        operations: [operation({ key: "o", channelRef: pulsar.id, messageRefs: ["m"] })],
      }),
    );
    expect(at(onPulsar.document, "components", "messages", "M", "bindings")).toBeUndefined();
    expect(onPulsar.diagnostics).toEqual([]);

    const onKafkaAvro = assembleAsyncApi3(
      spec({
        channels: [ordersChannel],
        messages: [keyed],
        operations: [operation({ key: "o", channelRef: ordersChannel.id, messageRefs: ["m"] })],
      }),
    );
    expect(onKafkaAvro.diagnostics.map((d) => [d.code, d.pointer])).toEqual([
      ["KEY_ARTIFACT_MISSING", "/components/messages/M/bindings/kafka/key"],
    ]);
  });

  it("reports a missing payload rendering for the channel's format", () => {
    const protoChannel = channel({ id: "ch-proto", name: "proto", profile: { format: "protobuf" } });
    const msg = message({ id: "m", name: "M" });
    const { document, diagnostics } = assembleAsyncApi3(
      spec({
        channels: [protoChannel],
        messages: [msg],
        operations: [operation({ key: "o", channelRef: protoChannel.id, messageRefs: ["m"] })],
      }),
    );
    expect(at(document, "components", "messages", "M", "payload")).toBeUndefined();
    expect(diagnostics.map((d) => d.code)).toEqual(["PAYLOAD_ARTIFACT_MISSING"]);
  });

  it("down-converts a 2020-12 payload for a draft-07 channel and rebases its refs", () => {
    const jsonOrders = channel({
      id: "ch-json",
      name: "orders-json",
      profile: { format: "json-schema", dialect: "draft-07" },
    });
    const msg = message({
      id: "m",
      name: "M",
      payloads: [
        {
          format: "json-schema",
          dialect: "2020-12",
          schema: { type: "object", properties: { a: { $ref: "#/$defs/A" } }, $defs: { A: { type: "string" } } },
        },
      ],
    });
    const { document, diagnostics } = assembleAsyncApi3(
      spec({
        channels: [jsonOrders],
        messages: [msg],
        operations: [operation({ key: "o", channelRef: jsonOrders.id, messageRefs: ["m"] })],
      }),
    );
    expect(at(document, "components", "messages", "M", "payload")).toEqual({
      schemaFormat: "application/schema+json;version=draft-07",
      schema: {
        type: "object",
        properties: { a: { $ref: "#/components/messages/M/payload/schema/definitions/A" } },
        definitions: { A: { type: "string" } },
      },
    });
    expect(diagnostics).toEqual([]);
  });

  it("flags unpublished draft messages", () => {
    const msg = message({ id: "m", name: "M", unpublished: true });
    const { diagnostics } = assembleAsyncApi3(
      spec({
        channels: [ordersChannel],
        messages: [msg],
        operations: [operation({ key: "o", channelRef: ordersChannel.id, messageRefs: ["m"] })],
      }),
    );
    expect(diagnostics).toEqual([
      {
        severity: "info",
        code: "UNPUBLISHED_MESSAGE",
        message: 'Message "M" is an unpublished draft',
        pointer: "/components/messages/M",
      },
    ]);
  });
});

describe("operations, replies, channel parameters and components", () => {
  it("wires reply operations to the reply channel's messages", () => {
    const requests = channel({ id: "ch-req", name: "fraud-checks", profile: { format: "json-schema" } });
    const verdicts = channel({ id: "ch-res", name: "fraud-verdicts", profile: { format: "json-schema" } });
    const ask = message({ id: "msgv-ask", name: "FraudCheckRequested", payloads: [jsonObject("Ask")] });
    const verdict = message({ id: "msgv-verdict", name: "FraudVerdict", payloads: [jsonObject("Verdict")] });
    const { document, diagnostics } = assembleAsyncApi3(
      spec({
        channels: [requests, verdicts],
        messages: [ask, verdict],
        operations: [
          operation({
            key: "requestFraudCheck",
            channelRef: requests.id,
            messageRefs: [ask.id],
            reply: { channelRef: verdicts.id, messageRefs: [verdict.id] },
          }),
        ],
      }),
    );
    expect(at(document, "operations", "requestFraudCheck", "reply")).toEqual({
      channel: { $ref: "#/channels/fraud-verdicts" },
      messages: [{ $ref: "#/channels/fraud-verdicts/messages/FraudVerdict" }],
    });
    expect(at(document, "channels", "fraud-verdicts", "messages")).toEqual({
      FraudVerdict: { $ref: "#/components/messages/FraudVerdict" },
    });
    expect(diagnostics).toEqual([]);
  });

  it("requires a reply channel when reply messages are given", () => {
    const { document, diagnostics } = assembleAsyncApi3(
      spec({
        channels: [ordersChannel],
        messages: [{ ...orderCreatedV13, traitRefs: [] }],
        operations: [
          operation({
            key: "o",
            channelRef: ordersChannel.id,
            messageRefs: [],
            reply: { messageRefs: [orderCreatedV13.id] },
          }),
        ],
      }),
    );
    expect(at(document, "operations", "o", "reply")).toBeUndefined();
    expect(diagnostics.map((d) => [d.code, d.pointer])).toEqual([
      ["REPLY_CHANNEL_REQUIRED", "/operations/o/reply/messages"],
    ]);
  });

  it("emits channel parameters sorted by name", () => {
    const regional = channel({
      id: "ch-reg",
      name: "regional-orders",
      address: "orders.{region}.{tier}.v1",
      parameters: { tier: { enum: ["gold", "std"] }, region: { enum: ["eu", "us"], description: "Region code" } },
    });
    const msg = message({ id: "m", name: "M" });
    const { document } = assembleAsyncApi3(
      spec({
        channels: [regional],
        messages: [msg],
        operations: [operation({ key: "o", channelRef: regional.id, messageRefs: ["m"] })],
      }),
    );
    expect(at(document, "channels", "regional-orders")).toEqual({
      address: "orders.{region}.{tier}.v1",
      messages: { M: { $ref: "#/components/messages/M" } },
      parameters: { region: { enum: ["eu", "us"], description: "Region code" }, tier: { enum: ["gold", "std"] } },
    });
    expect(Object.keys(at(document, "channels", "regional-orders", "parameters") as object)).toEqual([
      "region",
      "tier",
    ]);
  });

  it("emits operation traits, operation bindings and local components", () => {
    const msg = message({ id: "m", name: "M" });
    const { document } = assembleAsyncApi3(
      spec({
        channels: [ordersChannel],
        messages: [msg],
        traits: [
          {
            id: "t-kafka",
            name: "KafkaConsumer",
            kind: "OPERATION",
            ownerSlug: "payments",
            spec: { bindings: { kafka: { groupId: { type: "string" } } } },
          },
        ],
        operations: [
          operation({
            key: "o",
            action: "receive",
            channelRef: ordersChannel.id,
            messageRefs: ["m"],
            traitRefs: ["t-kafka"],
            summary: "Consume",
          }),
        ],
        components: {
          correlationIds: { byCeId: { location: "$message.header#/ce_id" } },
          securitySchemes: { sasl: { type: "scramSha512" } },
        },
      }),
    );
    expect(at(document, "operations", "o")).toEqual({
      action: "receive",
      channel: { $ref: "#/channels/orders" },
      summary: "Consume",
      traits: [{ $ref: "#/components/operationTraits/KafkaConsumer" }],
      messages: [{ $ref: "#/channels/orders/messages/M" }],
    });
    expect(at(document, "components", "operationTraits")).toEqual({
      KafkaConsumer: { bindings: { kafka: { groupId: { type: "string" } } } },
    });
    expect(at(document, "components", "correlationIds")).toEqual({ byCeId: { location: "$message.header#/ce_id" } });
    expect(at(document, "components", "securitySchemes")).toEqual({ sasl: { type: "scramSha512" } });
  });

  it("maps a server externalRef to externalDocs.url", () => {
    const { document } = assembleAsyncApi3(
      spec({ servers: [{ key: "prod", host: "k:9092", protocol: "kafka", externalRef: "https://wiki/kafka-prod" }] }),
    );
    expect(at(document, "servers", "prod")).toEqual({
      host: "k:9092",
      protocol: "kafka",
      externalDocs: { url: "https://wiki/kafka-prod" },
    });
  });

  it("reports unknown references instead of throwing", () => {
    const { document, diagnostics } = assembleAsyncApi3(
      spec({
        channels: [ordersChannel],
        operations: [
          operation({ key: "a", channelRef: "ch-missing", messageRefs: [] }),
          operation({ key: "b", channelRef: ordersChannel.id, messageRefs: ["msg-missing"], traitRefs: ["t-missing"] }),
        ],
      }),
    );
    expect(diagnostics.map((d) => [d.code, d.pointer])).toEqual([
      ["UNKNOWN_CHANNEL_REF", "/operations/a/channel"],
      ["UNKNOWN_MESSAGE_REF", "/operations/b/messages/0"],
      ["UNKNOWN_TRAIT_REF", "/operations/b/traits/0"],
    ]);
    expect(Object.keys(at(document, "operations") as object)).toEqual(["b"]);
  });
});

describe("message contentType follows the emitted format (R28)", () => {
  const PROTO: SchemaArtifact = {
    format: "protobuf",
    schema: 'syntax = "proto3";\n// @RootNode\nmessage OrderCreated {}\n',
  };
  const jsonChannel = channel({ id: "ch-json", name: "orders-json", profile: { format: "json-schema" } });
  const json2020Channel = channel({
    id: "ch-json2020",
    name: "orders-json2020",
    profile: { format: "json-schema", dialect: "2020-12" },
  });
  const protoChannel = channel({ id: "ch-proto", name: "orders-proto", profile: { format: "protobuf" } });
  const everyFormat: SchemaArtifact[] = [
    { format: "avro", schema: { type: "record", name: "OrderCreated", fields: [] } },
    jsonObject("OrderCreated"),
    jsonObject("OrderCreated", "2020-12"),
    PROTO,
  ];

  it("derives each per-format copy's contentType from its format when emitted in several formats", () => {
    // a value that differs from every derived default, so "explicit ignored" is observable on each copy
    const msg = message({
      id: "m",
      name: "OrderCreated",
      contentType: "application/vnd.acme.order+avro",
      payloads: everyFormat,
    });
    const { document } = assembleAsyncApi3(
      spec({
        channels: [ordersChannel, jsonChannel, json2020Channel, protoChannel],
        messages: [msg],
        operations: [
          operation({ key: "a", channelRef: ordersChannel.id, messageRefs: ["m"] }),
          operation({ key: "b", channelRef: jsonChannel.id, messageRefs: ["m"] }),
          operation({ key: "c", channelRef: json2020Channel.id, messageRefs: ["m"] }),
          operation({ key: "d", channelRef: protoChannel.id, messageRefs: ["m"] }),
        ],
      }),
    );
    const messages = at(document, "components", "messages") as Record<string, JsonObject>;
    expect(Object.keys(messages)).toEqual([
      "OrderCreated_avro",
      "OrderCreated_json",
      "OrderCreated_json2020",
      "OrderCreated_proto",
    ]);
    expect(messages.OrderCreated_avro.contentType).toBe("avro/binary");
    expect(messages.OrderCreated_json.contentType).toBe("application/json");
    expect(messages.OrderCreated_json2020.contentType).toBe("application/json");
    expect(messages.OrderCreated_proto.contentType).toBe("application/x-protobuf");
  });

  it("also derives the contentType per format when the message has no explicit contentType", () => {
    const msg = message({ id: "m", name: "OrderCreated" });
    const { document } = assembleAsyncApi3(
      spec({
        channels: [ordersChannel, jsonChannel],
        messages: [msg],
        operations: [
          operation({ key: "a", channelRef: ordersChannel.id, messageRefs: ["m"] }),
          operation({ key: "b", channelRef: jsonChannel.id, messageRefs: ["m"] }),
        ],
      }),
    );
    expect(at(document, "components", "messages", "OrderCreated_avro", "contentType")).toBe("avro/binary");
    expect(at(document, "components", "messages", "OrderCreated_json", "contentType")).toBe("application/json");
  });

  it("keeps the explicit contentType when the message is emitted in exactly one format", () => {
    const msg = message({ id: "m", name: "OrderCreated", contentType: "application/vnd.acme.order+json" });
    const { document } = assembleAsyncApi3(
      spec({
        channels: [jsonChannel],
        messages: [msg],
        operations: [operation({ key: "a", channelRef: jsonChannel.id, messageRefs: ["m"] })],
      }),
    );
    expect(at(document, "components", "messages", "OrderCreated", "contentType")).toBe(
      "application/vnd.acme.order+json",
    );
  });

  it("keeps a distinct explicit contentType on an Avro channel too (it is not the derived avro/binary)", () => {
    const msg = message({ id: "m", name: "OrderCreated", contentType: "application/vnd.acme.order+avro" });
    const { document } = assembleAsyncApi3(
      spec({
        channels: [ordersChannel],
        messages: [msg],
        operations: [operation({ key: "a", channelRef: ordersChannel.id, messageRefs: ["m"] })],
      }),
    );
    expect(at(document, "components", "messages", "OrderCreated", "contentType")).toBe(
      "application/vnd.acme.order+avro",
    );
  });

  it("uses the format default for a single-format message without an explicit contentType", () => {
    const cases: Array<[ResolvedChannel, string]> = [
      [ordersChannel, "avro/binary"],
      [jsonChannel, "application/json"],
      [json2020Channel, "application/json"],
      [protoChannel, "application/x-protobuf"],
    ];
    for (const [ch, expected] of cases) {
      const msg = message({ id: "m", name: "OrderCreated", payloads: everyFormat });
      const { document } = assembleAsyncApi3(
        spec({
          channels: [ch],
          messages: [msg],
          operations: [operation({ key: "a", channelRef: ch.id, messageRefs: ["m"] })],
        }),
      );
      expect(at(document, "components", "messages", "OrderCreated", "contentType")).toBe(expected);
    }
  });
});

describe("assembleAsyncApi3 — effective headers", () => {
  const ceTrait = {
    id: "t-ce", name: "CloudEvents", kind: "MESSAGE" as const, ownerSlug: "checkout",
    spec: { name: "ce-trait" },
    headers: { format: "json-schema" as const, dialect: "draft-07" as const, schema: { type: "object", required: ["id"], properties: { id: { type: "string" }, tenantId: { type: "string" } } } },
    headerSources: { id: { kind: "cloudevents" as const, attribute: "id" as const }, tenantId: { kind: "payload" as const, pointer: "/tenantId" } },
  };
  const kafka = channel({ id: "ch-k", name: "orders-k", protocol: "kafka" });
  const http = channel({ id: "ch-h", name: "orders-h", protocol: "http", profile: { format: "json-schema" } });

  const pulsar = channel({ id: "ch-p", name: "orders-p", protocol: "pulsar" });
  const twoChannels = (a: ResolvedChannel, b: ResolvedChannel, m: ResolvedMessage, traits: ResolvedTrait[] = [ceTrait]) => assembleAsyncApi3(spec({
    channels: [a, b], messages: [m], traits,
    operations: [operation({ key: "a", channelRef: a.id, messageRefs: [m.id] }), operation({ key: "b", channelRef: b.id, messageRefs: [m.id] })],
  }));
  const ceMessage = () => message({ id: "m1", name: "OrderCreated", traitRefs: [ceTrait.id], profile: { format: "json-schema" }, cloudEventsDefaults: { type: "t" } });
  const conflicts = (d: Diagnostic[]) => d.filter((x) => x.code === "CLOUDEVENTS_PROTOCOL_CONFLICT");

  it("errors when CloudEvents headers go out on protocols that name them differently, and still emits the message once", () => {
    const { document, diagnostics } = twoChannels(kafka, http, ceMessage());
    expect(conflicts(diagnostics)).toHaveLength(1);
    expect(conflicts(diagnostics)[0]).toMatchObject({ severity: "error", pointer: "/channels" });
    expect(conflicts(diagnostics)[0].message).toContain("kafka");
    expect(conflicts(diagnostics)[0].message).toContain("http");
    expect(Object.keys((at(document, "components", "messages") ?? {}) as object)).toEqual(["OrderCreated"]);
  });

  it("emits one message for Kafka and Pulsar, which name CloudEvents headers the same way", () => {
    const { document, diagnostics } = twoChannels(kafka, pulsar, ceMessage());
    expect(conflicts(diagnostics)).toEqual([]);
    const messages = (at(document, "components", "messages") ?? {}) as Record<string, JsonObject>;
    expect(Object.keys(messages)).toEqual(["OrderCreated"]);
    expect(Object.keys((messages.OrderCreated.headers as JsonObject).properties as object).sort()).toEqual(["ce_id", "tenantId"]);
  });

  it("allows Kafka and HTTP together when the message has no CloudEvents headers", () => {
    const plain = { ...ceTrait, id: "t-plain", name: "Plain", headerSources: { tenantId: { kind: "payload" as const, pointer: "/tenantId" } } };
    const m = message({ id: "m1", name: "OrderCreated", traitRefs: [plain.id], profile: { format: "json-schema" } });
    const { document, diagnostics } = twoChannels(kafka, http, m, [plain]);
    expect(conflicts(diagnostics)).toEqual([]);
    expect(Object.keys((at(document, "components", "messages") ?? {}) as object)).toEqual(["OrderCreated"]);
  });

  it("names the trait component's CloudEvents headers like the message's, so applying the trait adds no header", () => {
    const m = ceMessage();
    const { document } = assembleAsyncApi3(spec({ channels: [http], messages: [m], traits: [ceTrait], operations: [operation({ key: "h", channelRef: http.id, messageRefs: [m.id] })] }));
    const messageHeaders = at(document, "components", "messages", "OrderCreated", "headers") as JsonObject;
    const traitHeaders = at(document, "components", "messageTraits", "CloudEvents", "headers") as JsonObject;
    const tp = traitHeaders.properties as Record<string, JsonObject>;
    expect(Object.keys(tp).sort()).toEqual(["ce-id", "tenantId"]);
    expect(traitHeaders.required).toEqual(["ce-id"]);
    expect(Object.keys(messageHeaders.properties as object).sort()).toEqual(Object.keys(tp).sort());
    expect(tp.tenantId["x-runtime-expression"]).toBe("$message.payload#/tenantId");
    expect(tp["ce-id"]["x-runtime-expression"]).toBe("$cloudEventsIdSupplier");
    // a value that depends on the message (CloudEvents type, source) stays off the shared trait
    expect(JSON.stringify(traitHeaders)).not.toContain('"default"');
    expect(JSON.stringify(traitHeaders)).not.toContain("x-header-sources");
  });
});

describe("assembleAsyncApi3 - inline trait header sources", () => {
  it("stamps payload and supplier expressions on an inline-headers trait component, and names its CloudEvents headers for the protocol", () => {
    const inline = {
      id: "t-in", name: "Inline", kind: "MESSAGE" as const, ownerSlug: "checkout",
      spec: { headers: { type: "object", properties: { id: { type: "string" }, tenantId: { type: "string" }, traceparent: { type: "string" } } } },
      headerSources: {
        id: { kind: "cloudevents" as const, attribute: "id" as const },
        tenantId: { kind: "payload" as const, pointer: "/tenantId" },
        traceparent: { kind: "supplier" as const, name: "traceSupplier" },
      },
    } as ResolvedTrait;
    const kafka = channel({ id: "ch-k", name: "orders-k", protocol: "kafka" });
    const m = message({ id: "m1", name: "OrderCreated", traitRefs: [inline.id], profile: { format: "json-schema" } });
    const original = structuredClone(inline.spec);
    const { document } = assembleAsyncApi3(spec({ channels: [kafka], messages: [m], traits: [inline], operations: [operation({ key: "k", channelRef: kafka.id, messageRefs: [m.id] })] }));
    const tp = (at(document, "components", "messageTraits", "Inline", "headers") as JsonObject).properties as Record<string, JsonObject>;
    expect(tp.tenantId["x-runtime-expression"]).toBe("$message.payload#/tenantId");
    expect(tp.traceparent["x-runtime-expression"]).toBe("$traceSupplier");
    expect(tp).not.toHaveProperty("id");
    expect(tp.ce_id).toEqual({ type: "string", "x-runtime-expression": "$cloudEventsIdSupplier" });
    expect(inline.spec).toEqual(original);
  });
});

describe("assembleAsyncApi3 - header named __proto__", () => {
  it("keeps a __proto__ source entry when merging trait and message sources", () => {
    const headerSources = {};
    Object.defineProperty(headerSources, "__proto__", { value: { kind: "cloudevents", attribute: "id" }, enumerable: true, configurable: true, writable: true });
    const trait = { id: "t-p", name: "P", kind: "MESSAGE" as const, ownerSlug: "checkout", spec: {}, headerSources } as ResolvedTrait;
    const kafka = channel({ id: "ch-k", name: "orders-k", protocol: "kafka" });
    const http = channel({ id: "ch-h", name: "orders-h", protocol: "http", profile: { format: "json-schema" } });
    const m = message({ id: "m1", name: "OrderCreated", traitRefs: [trait.id], profile: { format: "json-schema" } });
    const { document, diagnostics } = assembleAsyncApi3(spec({
      channels: [kafka, http], messages: [m], traits: [trait],
      operations: [operation({ key: "k", channelRef: kafka.id, messageRefs: [m.id] }), operation({ key: "h", channelRef: http.id, messageRefs: [m.id] })],
    }));
    // The __proto__ CloudEvents source is seen: Kafka and HTTP name it differently.
    expect(Object.keys((at(document, "components", "messages") ?? {}) as object)).toHaveLength(1);
    expect(diagnostics.map((d) => d.code)).toContain("CLOUDEVENTS_PROTOCOL_CONFLICT");
  });
});

describe("assembleAsyncApi3 - payload header source pointers", () => {
  const jsonPayload = (properties: JsonObject, required: string[] = []): SchemaArtifact => ({
    format: "json-schema", dialect: "draft-07", schema: { type: "object", properties, required },
  });
  const headerTrait = (headers: JsonObject, headerSources: ResolvedTrait["headerSources"], id = "t-h"): ResolvedTrait => ({
    id, name: id, kind: "MESSAGE", ownerSlug: "checkout", spec: {},
    headers: { format: "json-schema", dialect: "draft-07", schema: headers }, headerSources,
  });
  const http = channel({ id: "ch-h", name: "orders-h", protocol: "http", profile: { format: "json-schema" } });
  const run = (messages: ResolvedMessage[], traits: ResolvedTrait[]) => assembleAsyncApi3(spec({
    channels: [http], messages, traits,
    operations: messages.map((m) => operation({ key: `op-${m.id}`, channelRef: http.id, messageRefs: [m.id] })),
  })).diagnostics.filter((d) => d.code.startsWith("HEADER_SOURCE_"));
  const source = { tenant: { kind: "payload" as const, pointer: "/tenant" } };
  const strHeader = { type: "object", properties: { tenant: { type: "string" } } };

  it("errors on a pointer missing from the payload, naming the message", () => {
    const m = message({ id: "m1", name: "OrderCreated", traitRefs: ["t-h"], payloads: [jsonPayload({ other: { type: "string" } })] });
    const d = run([m], [headerTrait(strHeader, source)]);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ severity: "error", code: "HEADER_SOURCE_POINTER_MISSING" });
    expect(d[0].pointer.startsWith("/components/messages/OrderCreated")).toBe(true);
  });

  it("errors on a pointer that crosses an array", () => {
    const m = message({ id: "m1", name: "OrderCreated", traitRefs: ["t-h"], payloads: [jsonPayload({ tenant: { type: "array", items: { type: "string" } } })] });
    const d = run([m], [headerTrait(strHeader, { tenant: { kind: "payload", pointer: "/tenant/0" } })]);
    expect(d).toMatchObject([{ severity: "error", code: "HEADER_SOURCE_POINTER_ARRAY" }]);
  });

  it("warns when a required header maps to an optional field", () => {
    const m = message({ id: "m1", name: "OrderCreated", traitRefs: ["t-h"], payloads: [jsonPayload({ tenant: { type: "string" } })] });
    const d = run([m], [headerTrait({ ...strHeader, required: ["tenant"] }, source)]);
    expect(d).toMatchObject([{ severity: "warning", code: "HEADER_SOURCE_OPTIONAL_FIELD" }]);
  });

  it("warns when a non-string header differs from the field type, but not for a string header", () => {
    const m = message({ id: "m1", name: "OrderCreated", traitRefs: ["t-h"], payloads: [jsonPayload({ tenant: { type: "string" } }, ["tenant"])] });
    const intHeader = { type: "object", properties: { tenant: { type: "integer" } } };
    expect(run([m], [headerTrait(intHeader, source)])).toMatchObject([{ severity: "warning", code: "HEADER_SOURCE_TYPE_MISMATCH" }]);
    const numPayload = message({ id: "m2", name: "OrderPaid", traitRefs: ["t-h"], payloads: [jsonPayload({ tenant: { type: "integer" } }, ["tenant"])] });
    expect(run([numPayload], [headerTrait(strHeader, source)])).toEqual([]);
  });

  it("validates an Avro payload with an optional union field", () => {
    const m = message({
      id: "m1", name: "OrderCreated", traitRefs: ["t-h"],
      payloads: [{ format: "avro", schema: { type: "record", name: "Order", fields: [{ name: "tenant", type: ["null", "string"] }] } }],
    });
    const avroChannel = channel({ id: "ch-a", name: "orders-a", protocol: "kafka", profile: { format: "avro" } });
    const d = assembleAsyncApi3(spec({
      channels: [avroChannel], messages: [m], traits: [headerTrait({ ...strHeader, required: ["tenant"] }, source)],
      operations: [operation({ key: "o", channelRef: avroChannel.id, messageRefs: [m.id] })],
    })).diagnostics.filter((x) => x.code.startsWith("HEADER_SOURCE_"));
    expect(d).toMatchObject([{ severity: "warning", code: "HEADER_SOURCE_OPTIONAL_FIELD" }]);
  });

  it("reports a trait-default pointer once, on the only message whose payload lacks it", () => {
    const ok = message({ id: "m1", name: "OrderCreated", traitRefs: ["t-h"], payloads: [jsonPayload({ tenant: { type: "string" } }, ["tenant"])] });
    const bad = message({ id: "m2", name: "OrderPaid", traitRefs: ["t-h"], payloads: [jsonPayload({ other: { type: "string" } })] });
    const d = run([ok, bad], [headerTrait(strHeader, source)]);
    expect(d).toHaveLength(1);
    expect(d[0].code).toBe("HEADER_SOURCE_POINTER_MISSING");
    expect(d[0].pointer.startsWith("/components/messages/OrderPaid")).toBe(true);
  });

  it("reports once for a message emitted on two channels that share a payload", () => {
    const m = message({ id: "m1", name: "OrderCreated", traitRefs: ["t-h"], payloads: [jsonPayload({ other: { type: "string" } })] });
    const http2 = channel({ id: "ch-h2", name: "orders-h2", protocol: "http", profile: { format: "json-schema" } });
    const d = assembleAsyncApi3(spec({
      channels: [http, http2], messages: [m], traits: [headerTrait(strHeader, source)],
      operations: [operation({ key: "a", channelRef: http.id, messageRefs: [m.id] }), operation({ key: "b", channelRef: http2.id, messageRefs: [m.id] })],
    })).diagnostics.filter((x) => x.code.startsWith("HEADER_SOURCE_"));
    expect(d).toHaveLength(1);
  });

  it("skips the pointer checks when skipHeaderSourceChecks is set", () => {
    const m = message({ id: "m1", name: "OrderCreated", traitRefs: ["t-h"], payloads: [jsonPayload({ other: { type: "string" } })] });
    const { diagnostics } = assembleAsyncApi3({
      ...spec({ channels: [http], messages: [m], traits: [headerTrait(strHeader, source)], operations: [operation({ key: "a", channelRef: http.id, messageRefs: [m.id] })] }),
      skipHeaderSourceChecks: true,
    });
    expect(diagnostics.filter((d) => d.code.startsWith("HEADER_SOURCE_POINTER"))).toEqual([]);
  });
});
