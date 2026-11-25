// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MessageHeadersCard } from "@/features/events/builder/sections/MessageHeadersCard";
import type { EventDocument } from "@/lib/events/document/types";

afterEach(() => cleanup());

const doc = {
  documentVersion: 2, info: { title: "t" }, servers: [], channels: [], operations: [], externalRefs: [],
  traits: [{
    key: "tenant", kind: "MESSAGE",
    spec: { headers: { type: "object", properties: { tenant: { type: "string" } }, required: ["tenant"] }, "x-header-sources": { tenant: { kind: "supplier", name: "tenantSupplier" } } },
  }],
  messages: [{ key: "m", payload: { entityId: "e", entityVersionId: null }, traitKeys: ["tenant"] }],
} as unknown as EventDocument;
const payloadSchema = { type: "object", properties: { tenantId: { type: "string" } } };

it("lists the effective header with its trait source and writes an override for the message", () => {
  const onChange = vi.fn();
  render(<MessageHeadersCard doc={doc} message={doc.messages[0]} library={[]} payloadSchema={payloadSchema} headersSchema={null} protocol="kafka" onChange={onChange} />);
  expect(screen.getByTestId("message-header-source-tenant")).toHaveTextContent("supplier tenantSupplier (tenant)");
  fireEvent.change(screen.getByLabelText("tenant source"), { target: { value: "payload" } });
  fireEvent.change(screen.getByLabelText("Payload field"), { target: { value: "/tenantId" } });
  expect(onChange).toHaveBeenLastCalledWith({ tenant: { kind: "payload", pointer: "/tenantId" } });
});

it("choosing Set by caller drops the message's override", () => {
  const onChange = vi.fn();
  const message = { ...doc.messages[0], headerSources: { tenant: { kind: "constant" as const, value: "x" } } };
  render(<MessageHeadersCard doc={doc} message={message} library={[]} payloadSchema={null} headersSchema={null} protocol="kafka" onChange={onChange} />);
  fireEvent.change(screen.getByLabelText("tenant source"), { target: { value: "caller" } });
  expect(onChange).toHaveBeenCalledWith(undefined);
});
