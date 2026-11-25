// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AsyncApiVisual } from "@/features/events/event-page/AsyncApiVisual";

afterEach(() => cleanup());

it("shows where each header's value comes from next to the header", () => {
  const document = {
    asyncapi: "3.0.0", info: { title: "Order placed", version: "1.0.0" },
    channels: { orders: { address: "orders", messages: { placed: { $ref: "#/components/messages/placed" } } } },
    components: { messages: { placed: { payload: { type: "object", properties: { id: { type: "string" } } }, headers: { type: "object", properties: {
      ce_id: { type: "string", "x-runtime-expression": "$cloudEventsIdSupplier" },
      tenant: { type: "string", "x-runtime-expression": "$message.payload#/tenantId" },
      region: { type: "string", "x-runtime-expression": "$regionSupplier" },
      ce_specversion: { type: "string", const: "1.0" },
      env: { type: "string", default: "prod" },
    } } } } },
  };
  render(<AsyncApiVisual document={document} />);
  const row = (name: string) => screen.getByTestId(`visual-field-${name}`);
  expect(row("ce_id")).toHaveTextContent("from cloudevents id");
  expect(row("tenant")).toHaveTextContent("from payload /tenantId");
  expect(row("region")).toHaveTextContent("from supplier regionSupplier");
  expect(row("ce_specversion")).toHaveTextContent("1.0");
  expect(row("env")).toHaveTextContent("default prod");
});
