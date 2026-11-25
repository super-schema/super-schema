// @vitest-environment jsdom
import { act, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MessagesSection } from "@/features/events/builder/sections/MessagesSection";
import type { EventDocument } from "@/lib/events/document/types";
import { renderSection, sampleDocument } from "./builder-harness";

vi.mock("@/features/events/preview-requests", () => ({ requestPinJsonSchema: vi.fn().mockResolvedValue(null) }));
vi.mock("@/features/events/pin-actions", () => ({ listPinnableVersionsAction: vi.fn() }));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions", () => ({
  getExternalRefStatusesAction: () => Promise.resolve({ success: false, error: "unavailable" }),
  getExternalVersionItemsAction: () => Promise.resolve({ success: false, error: "unavailable" }),
  pinJsonSchemaAction: vi.fn(),
}));
afterEach(() => cleanup());

const sup = { kind: "supplier", name: "s" } as const;
function docWithOverrides(): EventDocument {
  const doc = sampleDocument();
  doc.traits = [{ key: "Tenant", kind: "MESSAGE", spec: { headers: { type: "object", properties: { a: { type: "string" } } } } }];
  doc.messages[0] = { ...doc.messages[0], traitKeys: ["Tenant"], headerSources: { a: sup, gone: sup } };
  return doc;
}
const settle = () => act(async () => {});

it("does not touch a message with an orphan override when it is only opened", async () => {
  const { probe } = renderSection(MessagesSection, { doc: docWithOverrides() });
  await settle();
  expect(probe.draft.dirty).toBe(false);
  expect(probe.draft.doc.messages[0].headerSources).toEqual({ a: sup, gone: sup });
});

it("prunes the overrides of a header that disappears when the trait is taken off", async () => {
  const { probe } = renderSection(MessagesSection, { doc: docWithOverrides() });
  await settle();
  await act(async () => { probe.draft.update((d) => ({ ...d, messages: d.messages.map((m) => ({ ...m, traitKeys: [] })) })); });
  await settle();
  expect(probe.draft.doc.messages[0]).not.toHaveProperty("headerSources");
});
