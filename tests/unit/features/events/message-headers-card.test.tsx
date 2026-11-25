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

it("choosing Set by caller over a trait's source stores a caller override", () => {
  const onChange = vi.fn();
  render(<MessageHeadersCard doc={doc} message={doc.messages[0]} library={[]} payloadSchema={null} headersSchema={null} protocol="kafka" onChange={onChange} />);
  fireEvent.change(screen.getByLabelText("tenant source"), { target: { value: "caller" } });
  expect(onChange).toHaveBeenCalledWith({ tenant: { kind: "caller" } });
});

it("shows a caller override as set by caller, and choosing a source replaces it", () => {
  const onChange = vi.fn();
  const message = { ...doc.messages[0], headerSources: { tenant: { kind: "caller" as const } } };
  render(<MessageHeadersCard doc={doc} message={message} library={[]} payloadSchema={null} headersSchema={null} protocol="kafka" onChange={onChange} />);
  expect(screen.getByTestId("message-header-source-tenant")).toHaveTextContent("set by caller (this message)");
  fireEvent.change(screen.getByLabelText("tenant source"), { target: { value: "constant" } });
  expect(onChange).toHaveBeenCalledWith({ tenant: { kind: "constant", value: "" } });
});

it("without a trait source, Set by caller removes the override and prunes overrides of headers that are gone", () => {
  const onChange = vi.fn();
  const bare = { ...doc, traits: [{ key: "tenant", kind: "MESSAGE", spec: { headers: { type: "object", properties: { tenant: { type: "string" } } } } }] } as unknown as EventDocument;
  const message = { ...bare.messages[0], headerSources: { tenant: { kind: "constant" as const, value: "x" }, gone: { kind: "constant" as const, value: "y" } } };
  render(<MessageHeadersCard doc={bare} message={message} library={[]} payloadSchema={null} headersSchema={null} protocol="kafka" onChange={onChange} />);
  fireEvent.change(screen.getByLabelText("tenant source"), { target: { value: "caller" } });
  expect(onChange).toHaveBeenCalledWith(undefined);
});
