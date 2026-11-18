import { describe, it, expect } from "vitest";
import { parse } from "yaml";
import { annotateEventPayloads, eventExamplesFile } from "@/lib/repository-layout";

const asyncapi = `asyncapi: 3.0.0
info:
  title: Orders
  version: 1.0.0
components:
  messages:
    OrderPlaced:
      payload:
        type: object
    OrderPlacedAvro:
      payload:
        type: record
    Unrelated:
      payload: {}
`;

describe("annotateEventPayloads", () => {
  it("names each message's payload contract by exact key or the longest key it extends", () => {
    const out = parse(annotateEventPayloads(asyncapi, { OrderPlaced: "acme/sales/orders/order/1.0.0", Order: "acme/sales/orders/other/1.0.0" }));
    expect(out.components.messages.OrderPlaced["x-superschema-payload"]).toBe("acme/sales/orders/order/1.0.0");
    expect(out.components.messages.OrderPlacedAvro["x-superschema-payload"]).toBe("acme/sales/orders/order/1.0.0");
    expect(out.components.messages.Unrelated["x-superschema-payload"]).toBeUndefined();
    expect(out.info.title).toBe("Orders");
  });
  it("returns the document unchanged when there is nothing to annotate", () => {
    expect(annotateEventPayloads(asyncapi, {})).toBe(asyncapi);
    expect(annotateEventPayloads("asyncapi: 3.0.0\n", { A: "x" })).toBe("asyncapi: 3.0.0\n");
  });
});

describe("eventExamplesFile", () => {
  it("writes message examples keyed by message, without empty entries", () => {
    const text = eventExamplesFile([
      { key: "OrderPlaced", examples: [{ name: "basic", payload: { id: "o-1" } }, { summary: "headers only", headers: { a: 1 } }] },
      { key: "NoExamples" },
      { key: "Empty", examples: [] },
    ]);
    expect(parse(text!)).toEqual({ OrderPlaced: [{ name: "basic", payload: { id: "o-1" } }, { summary: "headers only", headers: { a: 1 } }] });
  });
  it("returns undefined when no message has examples", () => {
    expect(eventExamplesFile([{ key: "A" }])).toBeUndefined();
  });
});
