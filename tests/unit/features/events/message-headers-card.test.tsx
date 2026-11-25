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
  expect(onChange).not.toHaveBeenCalled(); // an empty fixed value is not stored
  fireEvent.change(screen.getByLabelText("Fixed value"), { target: { value: "eu" } });
  expect(onChange).toHaveBeenCalledWith({ tenant: { kind: "constant", value: "eu" } });
});

it("without a trait source, Set by caller removes the override and prunes overrides of headers that are gone", () => {
  const onChange = vi.fn();
  const bare = { ...doc, traits: [{ key: "tenant", kind: "MESSAGE", spec: { headers: { type: "object", properties: { tenant: { type: "string" } } } } }] } as unknown as EventDocument;
  const message = { ...bare.messages[0], headerSources: { tenant: { kind: "constant" as const, value: "x" }, gone: { kind: "constant" as const, value: "y" } } };
  render(<MessageHeadersCard doc={bare} message={message} library={[]} payloadSchema={null} headersSchema={null} protocol="kafka" onChange={onChange} />);
  fireEvent.change(screen.getByLabelText("tenant source"), { target: { value: "caller" } });
  expect(onChange).toHaveBeenCalledWith(undefined);
});

it("lists an override of a header the message does not have, with a Remove action", () => {
  const onChange = vi.fn();
  const message = { ...doc.messages[0], headerSources: { gone: { kind: "constant" as const, value: "y" }, tenant: { kind: "constant" as const, value: "x" } } };
  render(<MessageHeadersCard doc={doc} message={message} library={[]} payloadSchema={null} headersSchema={null} protocol="kafka" onChange={onChange} />);
  expect(screen.getByTestId("message-header-orphan-gone")).toHaveTextContent("no such header on this message");
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  expect(onChange).toHaveBeenCalledWith({ tenant: { kind: "constant", value: "x" } });
});

it("shows the orphan even when the message has no headers at all", () => {
  const empty = { ...doc, traits: [] } as unknown as EventDocument;
  const message = { ...empty.messages[0], traitKeys: [], headerSources: { gone: { kind: "constant" as const, value: "y" } } };
  const onChange = vi.fn();
  render(<MessageHeadersCard doc={empty} message={message} library={[]} payloadSchema={null} headersSchema={null} protocol="kafka" onChange={onChange} />);
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  expect(onChange).toHaveBeenCalledWith(undefined);
});

it("does not prune stale overrides while a library trait is unresolved", () => {
  const onChange = vi.fn();
  const lib = { ...doc, traits: [{ key: "tenant", kind: "MESSAGE", libraryTraitId: "lib-x" }] } as unknown as EventDocument;
  const message = { ...lib.messages[0], headerSources: { gone: { kind: "constant" as const, value: "y" }, other: { kind: "constant" as const, value: "z" } } };
  render(<MessageHeadersCard doc={lib} message={message} library={[]} payloadSchema={null} headersSchema={null} protocol="kafka" onChange={onChange} />);
  fireEvent.click(screen.getAllByRole("button", { name: "Remove" })[0]);
  expect(onChange).toHaveBeenCalledWith({ other: { kind: "constant", value: "z" } }); // only the removed one: no other pruning
});

it("does not list an override as an orphan while a trait's pinned headers entity is not loaded, and says why", () => {
  const pinned = { ...doc, traits: [{ key: "tenant", kind: "MESSAGE", spec: { headers: { type: "object", properties: { other: { type: "string" } } } }, headers: { entityId: "h", entityVersionId: null } }] } as unknown as EventDocument;
  const message = { ...pinned.messages[0], headerSources: { tenant: { kind: "constant" as const, value: "x" } } };
  render(<MessageHeadersCard doc={pinned} message={message} library={[]} payloadSchema={null} headersSchema={null} protocol="kafka" onChange={vi.fn()} />);
  expect(screen.queryByTestId("message-header-orphan-tenant")).not.toBeInTheDocument();
  expect(screen.getByTestId("message-headers-unresolved")).toHaveTextContent("pinned headers entity");
});
