// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SECTION_COMPONENTS } from "@/features/events/builder/EventBuilder";
import { ChannelsSection } from "@/features/events/builder/sections/ChannelsSection";
import type { SaveDocument } from "@/features/events/builder/use-event-draft";
import { parseEventDocument } from "@/lib/events/document/parse";
import { emptyEventDocument, type EventDocument } from "@/lib/events/document/types";
import { TEMPLATES } from "@/lib/events/templates";
import { maximalDocument } from "../../lib/events/document/fixtures/maximal-document";
import { PIN, renderBuilder, renderSection, sampleDocument } from "./builder-harness";
import { answerConfirm, expectNoConfirm, findConfirm } from "../../../helpers/confirm-dialog";

// The external-reference card asks the server about the references of a document: keep that action module out of the test process.
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions", () => ({
  getExternalRefStatusesAction: () => Promise.resolve({ success: false, error: "unavailable" }),
  getExternalVersionItemsAction: () => Promise.resolve({ success: false, error: "unavailable" }),
}));

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() { /* no layout */ } unobserve() { /* no layout */ } disconnect() { /* no layout */ } } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => undefined;
});
beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const click = (testId: string) => fireEvent.click(screen.getByTestId(testId));
const box = (testId: string) => screen.getByTestId(testId) as HTMLInputElement;
const text = (testId: string) => screen.getByTestId(testId).textContent;
const missing = (testId: string) => screen.queryByTestId(testId) === null;
/** A box's address input, opening it with the pencil first when the address shows as text. */
const address = (index: number) => {
  const edit = screen.queryByTestId(`channel-box-${index}-address-edit`);
  if (edit) fireEvent.click(edit);
  return box(`channel-box-${index}-address`);
};

/** Opens an AddPicker and chooses one of its items. */
async function pick(trigger: string, item: string) {
  click(trigger);
  fireEvent.click(await screen.findByTestId(`${trigger}-item-${item}`));
  await waitFor(() => expect(missing(`${trigger}-search`)).toBe(true));
}

/** sampleDocument with the one channel an event has (its second channel is left out). */
function oneChannelDocument(): EventDocument {
  const doc = sampleDocument();
  doc.channels = [doc.channels[0]];
  return doc;
}

/** The one-channel document with a channel that follows its messages (no explicit payload format). */
function autoFormatDocument(): EventDocument {
  const doc = oneChannelDocument();
  delete doc.channels[0].format;
  return doc;
}

/** The one-channel document plus a second message and an operation that replies with it on the same channel. */
function docWithReply(): EventDocument {
  const doc = oneChannelDocument();
  doc.messages.push({ key: "RefundIssued", payload: PIN, traitKeys: [] });
  doc.channels[0].messageKeys = ["OrderCreated", "RefundIssued"];
  doc.operations.push({
    key: "askRefund", action: "send", channelKey: "orders", messageKeys: ["OrderCreated"], traitKeys: [],
    reply: { channelKey: "orders", messageKeys: ["RefundIssued"] },
  });
  return doc;
}

it("the fixtures are valid documents, so any problem below comes from the edit under test", () => {
  for (const doc of [oneChannelDocument(), docWithReply(), maximalDocument()]) {
    expect(parseEventDocument(doc).success).toBe(true);
  }
});

it("is registered as the channels section of the builder", () => {
  expect(SECTION_COMPONENTS.channels).toBe(ChannelsSection);
});

describe("ChannelsSection: the one channel", () => {
  it("shows the first channel's protocols and one box per protocol", () => {
    renderSection(ChannelsSection, { doc: oneChannelDocument() });
    expect(text("channel-protocol-chip-0")).toContain("Kafka");
    expect(missing("channel-protocol-chip-1")).toBe(true);
    expect(text("channel-box-0")).toContain("Kafka");
    expect(address(0).value).toBe("orders.v1");
    expect(missing("channel-extra")).toBe(true);
  });

  it("shows an empty state with the primary action when there is no channel", () => {
    const { probe } = renderSection(ChannelsSection, { doc: emptyEventDocument("Orders") });
    const empty = screen.getByTestId("channel-empty");
    expect(empty.textContent).toContain("No channel yet");
    fireEvent.click(within(empty).getByRole("button", { name: "Add channel" }));
    expect(probe.draft.doc.channels).toHaveLength(1);
    expect(probe.draft.doc.channels[0].protocols).toHaveLength(1);
    expect(missing("channel-empty")).toBe(true);
  });

  it("a second channel shows the notice and its Remove button; only the first channel is edited", () => {
    const { probe } = renderSection(ChannelsSection);
    expect(text("channel-extra")).toContain("refunds");
    expect(address(0).value).toBe("orders.v1");
    type(address(0), "orders.v2");
    expect(probe.draft.doc.channels.map((c) => c.protocols[0].address)).toEqual(["orders.v2", "refunds.v1"]);
    click("channel-extra-remove-1");
    expect(probe.draft.doc.channels.map((c) => c.key)).toEqual(["orders"]);
    expect(missing("channel-extra")).toBe(true);
  });

  it("the list of channels, the Identifier and the Advanced toggle are gone from the pane", () => {
    renderSection(ChannelsSection);
    expect(missing("channel-add")).toBe(false); // the shared "+ Add field" picker, not an "Add channel" button
    expect(missing("channel-row-orders")).toBe(true);
    expect(missing("channel-key-value")).toBe(true);
    expect(missing("channel-advanced-toggle")).toBe(true);
  });
});

describe("ChannelsSection: protocols", () => {
  it("adding a protocol creates a box with that protocol and an empty address", async () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    await pick("channel-protocol-add", "pulsar");
    expect(probe.draft.doc.channels[0].protocols.map((b) => b.protocol)).toEqual(["kafka", "pulsar"]);
    expect(probe.draft.doc.channels[0].protocols[1].address).toBeNull();
    expect(text("channel-protocol-chip-1")).toContain("Pulsar");
    expect(text("channel-box-1")).toContain("Pulsar");
  });

  it("adding Kafka twice shows the second box as \"Kafka 2\"", async () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    await pick("channel-protocol-add", "kafka");
    expect(probe.draft.doc.channels[0].protocols.map((b) => b.protocol)).toEqual(["kafka", "kafka"]);
    expect(text("channel-protocol-chip-0")).toBe("Kafka");
    expect(text("channel-protocol-chip-1")).toBe("Kafka 2");
    expect(screen.getByTestId("channel-box-1").querySelector("h4")?.textContent).toBe("Kafka 2");
  });

  it("a protocol the list does not know is added as typed", async () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    click("channel-protocol-add");
    type(await screen.findByTestId("channel-protocol-add-search"), "Custom-Bus");
    fireEvent.click(await screen.findByTestId("channel-protocol-add-custom"));
    expect(probe.draft.doc.channels[0].protocols[1].protocol).toBe("custom-bus");
  });

  it("the remove button of the last remaining chip is disabled", async () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    expect((screen.getByTestId("channel-protocol-remove-0") as HTMLButtonElement).disabled).toBe(true);
    await pick("channel-protocol-add", "amqp");
    expect((screen.getByTestId("channel-protocol-remove-0") as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId("channel-protocol-remove-1") as HTMLButtonElement).disabled).toBe(false);
    click("channel-protocol-remove-1");
    expect(probe.draft.doc.channels[0].protocols.map((b) => b.protocol)).toEqual(["kafka"]);
    expect((screen.getByTestId("channel-protocol-remove-0") as HTMLButtonElement).disabled).toBe(true);
  });

  it("removing a box that has content asks first; declining changes nothing", async () => {
    const doc = oneChannelDocument();
    doc.channels[0].protocols.push({ protocol: "amqp", address: "orders.q", serverKeys: [] });
    const { probe } = renderSection(ChannelsSection, { doc });
    click("channel-protocol-remove-1");
    expect((await findConfirm()).title).toBe("Remove AMQP?");
    await answerConfirm(false);
    expect(probe.draft.doc.channels[0].protocols).toHaveLength(2);
    click("channel-protocol-remove-1");
    await findConfirm();
    await answerConfirm(true);
    expect(probe.draft.doc.channels[0].protocols.map((b) => b.protocol)).toEqual(["kafka"]);
  });

  it("an empty box is removed without asking", async () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    await pick("channel-protocol-add", "pulsar");
    click("channel-protocol-remove-1");
    expectNoConfirm();
    expect(probe.draft.doc.channels[0].protocols).toHaveLength(1);
  });

  it("editing one box's address leaves the others alone and a blank address is stored as null", async () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    await pick("channel-protocol-add", "pulsar");
    type(address(1), "persistent://t/n/orders");
    expect(probe.draft.doc.channels[0].protocols.map((b) => b.address)).toEqual(["orders.v1", "persistent://t/n/orders"]);
    type(address(1), "  ");
    expect(probe.draft.doc.channels[0].protocols[1].address).toBeNull();
    expect(probe.draft.doc.channels[0].protocols[0].address).toBe("orders.v1");
  });
});

describe("ChannelsSection: protocol binding fields", () => {
  it("\"+ Add field\" in a Kafka box offers its fields; Partitions shows a row and writes protocols[j].bindings", async () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    expect(missing("channel-box-0-bindings-partitions-row")).toBe(true);
    await pick("channel-box-0-bindings-add", "partitions");
    expect(screen.getByTestId("channel-box-0-bindings-partitions-row")).toBeDefined();
    type(box("channel-box-0-bindings-partitions"), "6");
    expect(probe.draft.doc.channels[0].protocols[0].bindings).toEqual({ partitions: 6 });
    expect(probe.draft.problems).toEqual([]);
  });

  it("removing the row clears protocols[j].bindings", async () => {
    const doc = oneChannelDocument();
    doc.channels[0].protocols[0].bindings = { partitions: 3 };
    const { probe } = renderSection(ChannelsSection, { doc });
    expect(box("channel-box-0-bindings-partitions").value).toBe("3");
    click("channel-box-0-bindings-partitions-remove");
    expect(probe.draft.doc.channels[0].protocols[0]).not.toHaveProperty("bindings");
    expect(missing("channel-box-0-bindings-partitions-row")).toBe(true);
    expect(probe.draft.problems).toEqual([]);
  });

  it("bindings belong to their box: a second box has its own picker and rows", async () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    await pick("channel-protocol-add", "kafka");
    await pick("channel-box-1-bindings-add", "partitions");
    type(box("channel-box-1-bindings-partitions"), "12");
    expect(probe.draft.doc.channels[0].protocols[0]).not.toHaveProperty("bindings");
    expect(probe.draft.doc.channels[0].protocols[1].bindings).toEqual({ partitions: 12 });
    expect(missing("channel-box-0-bindings-partitions-row")).toBe(true);
  });
});

describe("ChannelsSection: required binding fields", () => {
  it("a Pulsar box shows its required fields from the start, without a remove button, and does not offer them in the picker", async () => {
    renderSection(ChannelsSection, { doc: oneChannelDocument() });
    await pick("channel-protocol-add", "pulsar");
    for (const key of ["namespace", "persistence"]) {
      expect(screen.getByTestId(`channel-box-1-bindings-${key}-row`)).toBeDefined();
      expect(missing(`channel-box-1-bindings-${key}-remove`)).toBe(true);
    }
    click("channel-box-1-bindings-add");
    await screen.findByTestId("channel-box-1-bindings-add-item-retention");
    expect(missing("channel-box-1-bindings-add-item-namespace")).toBe(true);
  });
});

describe("ChannelsSection: the Kafka topic name override", () => {
  it("is not offered by default: the address is the topic", async () => {
    renderSection(ChannelsSection, { doc: oneChannelDocument() });
    click("channel-box-0-bindings-add");
    await screen.findByTestId("channel-box-0-bindings-add-item-partitions");
    expect(missing("channel-box-0-bindings-add-item-topic")).toBe(true);
  });

  it("a stored topic shows read-only with the reason, and can still be removed", () => {
    const doc = oneChannelDocument();
    doc.channels[0].protocols[0].bindings = { topic: "legacy.orders" };
    const { probe } = renderSection(ChannelsSection, { doc });
    expect(box("channel-box-0-bindings-topic").value).toBe("legacy.orders");
    expect(box("channel-box-0-bindings-topic").disabled).toBe(true);
    expect(text("channel-box-0-bindings-topic-locked")).toContain("Tenant → Authoring");
    click("channel-box-0-bindings-topic-remove");
    expect(probe.draft.doc.channels[0].protocols[0]).not.toHaveProperty("bindings");
  });

  it("is offered when the tenant allows the override", async () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument(), options: { entityOptions: [], libraryTraits: [], eventAuthoring: { servers: false, channels: true, channelTopicOverride: true } } });
    await pick("channel-box-0-bindings-add", "topic");
    type(box("channel-box-0-bindings-topic"), "orders.raw");
    expect(probe.draft.doc.channels[0].protocols[0].bindings).toEqual({ topic: "orders.raw" });
  });
});

describe("ChannelsSection: the shared optional fields", () => {
  it("\"+ Add field\" below the boxes: Summary writes `summary`, and removing it clears it", async () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    expect(missing("channel-summary")).toBe(true);
    await pick("channel-add", "summary");
    type(box("channel-summary"), "Orders as they are placed");
    expect(probe.draft.doc.channels[0].summary).toBe("Orders as they are placed");
    click("channel-summary-remove");
    expect(probe.draft.doc.channels[0]).not.toHaveProperty("summary");
    expect(probe.draft.problems).toEqual([]);
  });

  it("offers title, summary, description, tags, external docs and the payload format override", async () => {
    renderSection(ChannelsSection, { doc: autoFormatDocument() });
    click("channel-add");
    for (const key of ["title", "summary", "description", "tags", "externalDocs", "format"]) {
      expect(await screen.findByTestId(`channel-add-item-${key}`), key).toBeDefined();
    }
  });

  it("a field that already has a value is shown without being added", () => {
    const doc = oneChannelDocument();
    doc.channels[0].title = "Order events";
    renderSection(ChannelsSection, { doc });
    expect(box("channel-title").value).toBe("Order events");
  });

  it("the payload format override writes `format`, and JSON Schema starts on the default dialect", async () => {
    const { probe } = renderSection(ChannelsSection, { doc: autoFormatDocument() });
    await pick("channel-add", "format");
    type(screen.getByTestId("channel-format"), "protobuf");
    expect(probe.draft.doc.channels[0].format).toBe("protobuf");
    expect(probe.draft.doc.channels[0]).not.toHaveProperty("formatDialect");
    type(screen.getByTestId("channel-format"), "json-schema");
    expect(probe.draft.doc.channels[0].format).toBe("json-schema");
    expect(probe.draft.doc.channels[0].formatDialect).toBeTruthy();
  });

  it("every edit keeps the rest of a channel that uses every property", () => {
    const doc = maximalDocument();
    const before = structuredClone(doc.channels[0]);
    const { probe } = renderSection(ChannelsSection, { doc });
    expect(probe.draft.problems).toEqual([]);
    type(box("channel-title"), "Order lifecycle");
    expect(probe.draft.doc.channels[0]).toEqual({ ...before, title: "Order lifecycle" });
    expect(probe.draft.problems).toEqual([]);
  });
});

describe("ChannelsSection: the naming convention hint", () => {
  it("shows no hint without a naming convention", () => {
    renderSection(ChannelsSection, { doc: oneChannelDocument() });
    expect(missing("channel-box-0-convention")).toBe(true);
  });
});

describe("ChannelsSection: address parameters", () => {
  const params = (probe: { draft: { doc: EventDocument } }) => probe.draft.doc.channels[0].protocols[0].parameters;

  it("adds a parameter card for each {name} in the address, so the document stays valid", () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    expect(missing("channel-box-0-parameters")).toBe(true);
    type(address(0), "orders.{tenantId}");
    expect(probe.draft.doc.channels[0].protocols[0].address).toBe("orders.{tenantId}");
    expect(params(probe)).toEqual({ tenantId: {} });
    expect(probe.draft.problems).toEqual([]);
    expect(parseEventDocument(probe.draft.doc).success).toBe(true);
    expect(text("channel-box-0-parameters")).toContain("tenantId");
    expect(text("channel-box-0-parameter-0")).toContain("tenantId");
  });

  it("draws each parameter from the channel parameter template: basics up front, the rest under 'More properties'", () => {
    renderSection(ChannelsSection, { doc: oneChannelDocument() });
    type(address(0), "orders.{tenantId}");
    const basics = TEMPLATES.channelParameter.fields.filter((f) => f.group === "basics").map((f) => f.key);
    const more = TEMPLATES.channelParameter.fields.filter((f) => f.group === "more").map((f) => f.key);
    for (const key of basics) expect(missing(`channel-box-0-parameter-0-${key}`), `basics ${key}`).toBe(false);
    for (const key of more) expect(missing(`channel-box-0-parameter-0-${key}`), `more ${key} while collapsed`).toBe(true);
    click("channel-box-0-parameter-0-more-toggle");
    for (const key of more) expect(missing(`channel-box-0-parameter-0-${key}`), `more ${key} once open`).toBe(false);
  });

  it("one card per distinct name, in address order", () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    type(address(0), "{region}.orders.{tenantId}.{region}");
    expect(Object.keys(params(probe) ?? {})).toEqual(["region", "tenantId"]);
    expect(screen.getAllByTestId(/^channel-box-0-parameter-\d+$/)).toHaveLength(2);
    expect(probe.draft.problems).toEqual([]);
  });

  it("writes description and default into that box's parameter definition", () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    type(address(0), "orders.{tenantId}");
    type(box("channel-box-0-parameter-0-description"), "The tenant");
    type(box("channel-box-0-parameter-0-default"), "acme");
    expect(params(probe)).toEqual({ tenantId: { description: "The tenant", default: "acme" } });
    expect(probe.draft.problems).toEqual([]);
  });

  it("keeps a definition while its name stays in the address and drops it, and the empty object, when it leaves", () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    type(address(0), "orders.{tenantId}");
    type(box("channel-box-0-parameter-0-description"), "The tenant");
    type(address(0), "orders.{tenantId}.v2");
    expect(params(probe)).toEqual({ tenantId: { description: "The tenant" } });
    type(address(0), "orders.v1");
    expect(probe.draft.doc.channels[0].protocols[0]).not.toHaveProperty("parameters");
    expect(missing("channel-box-0-parameters")).toBe(true);
    expect(probe.draft.problems).toEqual([]);
  });

  it("parameters belong to their box", async () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    await pick("channel-protocol-add", "pulsar");
    type(address(1), "persistent://t/n/{id}");
    expect(probe.draft.doc.channels[0].protocols[1].parameters).toEqual({ id: {} });
    expect(probe.draft.doc.channels[0].protocols[0]).not.toHaveProperty("parameters");
    expect(missing("channel-box-0-parameters")).toBe(true);
    expect(missing("channel-box-1-parameters")).toBe(false);
  });

  it("an empty expression is reported at the address and adds no card", () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    type(address(0), "orders.{}");
    expect(document.getElementById("channel-box-0-address-error")?.textContent).toBe('Address contains an empty expression "{}"');
    expect(address(0).getAttribute("aria-invalid")).toBe("true");
    expect(probe.draft.doc.channels[0].protocols[0].parameters).toBeUndefined();
    expect(missing("channel-box-0-parameters")).toBe(true);
  });

  it("a definition the address needs but the document lacks is reported once, at the parameters", () => {
    const doc = oneChannelDocument();
    doc.channels[0].protocols[0].address = "orders.{tenantId}";
    renderSection(ChannelsSection, { doc });
    expect(text("channel-box-0-parameters-error")).toBe('Address expression "{tenantId}" needs a parameter definition');
  });

  it("the parameters of a channel that uses every property are drawn from its definitions", () => {
    renderSection(ChannelsSection, { doc: maximalDocument() });
    expect(box("channel-box-0-parameter-0-description").value).toBe("Region of the order");
    expect(box("channel-box-0-parameter-0-default").value).toBe("eu");
  });
});

describe("ChannelsSection: allowed messages", () => {
  it("lists the document's messages by name, title or key as checkboxes and toggles channels[0].messageKeys", () => {
    const doc = docWithReply();
    doc.messages[1] = { ...doc.messages[1], name: "refund.issued" };
    doc.operations = [];
    const { probe } = renderSection(ChannelsSection, { doc });
    expect(box("channel-messages-option-RefundIssued").closest("label")?.textContent).toContain("refund.issued");
    expect(box("channel-messages-option-OrderCreated").closest("label")?.textContent).toContain("OrderCreated");
    fireEvent.click(box("channel-messages-option-OrderCreated"));
    expect(probe.draft.doc.channels[0].messageKeys).toEqual(["RefundIssued"]);
    fireEvent.click(box("channel-messages-option-OrderCreated"));
    expect(probe.draft.doc.channels[0].messageKeys).toEqual(["RefundIssued", "OrderCreated"]);
    expect(missing("channel-messages-blocked")).toBe(true);
  });

  it("refuses to uncheck a message that an operation on this channel uses, and names the operation", () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    fireEvent.click(box("channel-messages-option-OrderCreated"));
    const notice = text("channel-messages-blocked") ?? "";
    expect(notice).toContain('"publishOrder"');
    expect(notice).toContain('"OrderCreated"');
    expect(notice).toContain('"orders"');
    expect(box("channel-messages-option-OrderCreated").checked).toBe(true);
    expect(probe.draft.doc.channels[0].messageKeys).toEqual(["OrderCreated"]);
    expect(probe.draft.dirty).toBe(false);
  });

  it("also refuses when the message is the reply of an operation that replies on this channel", () => {
    const { probe } = renderSection(ChannelsSection, { doc: docWithReply() });
    fireEvent.click(box("channel-messages-option-RefundIssued"));
    expect(text("channel-messages-blocked")).toContain('"askRefund"');
    expect(probe.draft.doc.channels[0].messageKeys).toEqual(["OrderCreated", "RefundIssued"]);
  });

  it("names every operation that blocks the uncheck", () => {
    const doc = oneChannelDocument();
    doc.operations.push({ key: "audit", action: "receive", channelKey: "orders", messageKeys: ["OrderCreated"], traitKeys: [] });
    renderSection(ChannelsSection, { doc });
    fireEvent.click(box("channel-messages-option-OrderCreated"));
    const notice = text("channel-messages-blocked") ?? "";
    expect(notice).toContain('"publishOrder"');
    expect(notice).toContain('"audit"');
  });

  it("clears the notice once the user allows another message successfully", () => {
    const doc = oneChannelDocument();
    doc.messages.push({ key: "Other", payload: PIN, traitKeys: [] });
    const { probe } = renderSection(ChannelsSection, { doc });
    fireEvent.click(box("channel-messages-option-OrderCreated"));
    expect(missing("channel-messages-blocked")).toBe(false);
    fireEvent.click(box("channel-messages-option-Other"));
    expect(missing("channel-messages-blocked")).toBe(true);
    expect(probe.draft.doc.channels[0].messageKeys).toEqual(["OrderCreated", "Other"]);
  });

  it("tells the user there are no messages instead of rendering an empty group", () => {
    const doc = oneChannelDocument();
    doc.messages = [];
    doc.operations = [];
    doc.channels[0].messageKeys = [];
    renderSection(ChannelsSection, { doc });
    expect(text("channel-messages-empty")).toContain("No messages");
  });

  it("offers the external messages among the messages a channel allows, marked, and keeps one an operation uses", () => {
    const doc = oneChannelDocument();
    doc.externalRefs = [
      { key: "Order-placed", eventVersionId: "vv1", kind: "message", itemKey: "OrderPlaced" },
      { key: "billing-topic", eventVersionId: "vv1", kind: "channel", itemKey: "billing" },
    ];
    const { probe } = renderSection(ChannelsSection, { doc });
    const labelOf = (key: string) => box(`channel-messages-option-${key}`).closest("label")?.textContent;
    expect(labelOf("OrderCreated")).toBe("OrderCreated");
    expect(labelOf("Order-placed")).toBe("Order-placed (external)");
    expect(missing("channel-messages-option-billing-topic")).toBe(true);
    click("channel-messages-option-Order-placed");
    expect(probe.draft.doc.channels[0].messageKeys).toEqual(["OrderCreated", "Order-placed"]);
    expect(probe.draft.problems).toEqual([]);
    act(() => probe.draft.update((d) => ({ ...d, operations: [...d.operations, { key: "receivePlaced", action: "receive", channelKey: "orders", messageKeys: ["Order-placed"], traitKeys: [] }] })));
    click("channel-messages-option-Order-placed");
    expect(probe.draft.doc.channels[0].messageKeys).toEqual(["OrderCreated", "Order-placed"]);
    expect(text("channel-messages-blocked")).toContain('"receivePlaced"');
  });
});

describe("ChannelsSection: remove channel", () => {
  it("removes a channel nothing refers to without asking, and shows the empty state", () => {
    const doc = oneChannelDocument();
    doc.operations = [];
    const { probe } = renderSection(ChannelsSection, { doc });
    click("channel-remove");
    expectNoConfirm();
    expect(probe.draft.doc.channels).toEqual([]);
    expect(probe.draft.problems).toEqual([]);
    expect(missing("channel-empty")).toBe(false);
  });

  it("asks first when operations use the channel, then removes the channel and those operations", async () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    click("channel-remove");
    const { title, description } = await findConfirm();
    expect(title).toBe('Remove channel "orders"?');
    expect(description).toContain('"orders"');
    expect(description).toContain("publishOrder");
    expect(probe.draft.doc.channels.map((c) => c.key)).toEqual(["orders"]); // nothing changes until it is confirmed
    await answerConfirm(true);
    expect(probe.draft.doc.channels).toEqual([]);
    expect(probe.draft.doc.operations).toEqual([]);
    expect(probe.draft.problems).toEqual([]);
  });

  it("changes nothing when the confirmation is declined", async () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    click("channel-remove");
    await findConfirm();
    await answerConfirm(false);
    expect(probe.draft.doc).toEqual(oneChannelDocument());
    expect(probe.draft.dirty).toBe(false);
  });

  it("keeps the messages of the removed channel in the document", async () => {
    const { probe } = renderSection(ChannelsSection, { doc: oneChannelDocument() });
    click("channel-remove");
    await answerConfirm(true);
    expect(probe.draft.doc.messages.map((m) => m.key)).toEqual(["OrderCreated"]);
  });

  it("with a second channel, removing the first leaves the other to be edited", async () => {
    const doc = sampleDocument();
    doc.operations = [];
    const { probe } = renderSection(ChannelsSection, { doc });
    click("channel-remove");
    expect(probe.draft.doc.channels.map((c) => c.key)).toEqual(["refunds"]);
    expect(address(0).value).toBe("refunds.v1");
  });
});

describe("ChannelsSection: field errors", () => {
  it("shows the problems of a failed save next to the field and keeps the edit", async () => {
    const saveDocument = vi.fn<SaveDocument>().mockResolvedValue({
      success: false, error: "1 problem(s) in the event document", code: "VALIDATION_ERROR",
      details: { problems: [{ pointer: "/channels/0/protocols/0/address", message: "address is not allowed" }] },
    });
    const { probe } = renderBuilder({ doc: oneChannelDocument(), saveDocument, section: "channels" });
    type(address(0), "orders.v2");
    await act(async () => { click("builder-save"); });
    expect(document.getElementById("channel-box-0-address-error")?.textContent).toBe("address is not allowed");
    expect(address(0).getAttribute("aria-invalid")).toBe("true");
    expect(address(0).value).toBe("orders.v2");
    expect(probe.draft.dirty).toBe(true);
  });

  it("shows a problem of a failed save under a shared field", async () => {
    const saveDocument = vi.fn<SaveDocument>().mockResolvedValue({
      success: false, error: "1 problem(s) in the event document", code: "VALIDATION_ERROR",
      details: { problems: [{ pointer: "/channels/0/externalDocs/url", message: "url must be an absolute URL" }] },
    });
    const doc = oneChannelDocument();
    doc.channels[0].externalDocs = { url: "https://example.com/docs" };
    doc.channels[0].title = "Order events";
    renderBuilder({ doc, saveDocument, section: "channels" });
    type(box("channel-title"), "Orders");
    await act(async () => { click("builder-save"); });
    expect(text("channel-externalDocs-url-error")).toBe("url must be an absolute URL");
    expect(box("channel-externalDocs-url").getAttribute("aria-invalid")).toBe("true");
  });

  it("shows the group error of the allowed messages linked to their fieldset", () => {
    const doc = oneChannelDocument();
    doc.channels[0].messageKeys = ["OrderCreated", "Missing"];
    renderSection(ChannelsSection, { doc });
    expect(text("channel-messages-error")).toBe('Unknown message "Missing"');
    expect((screen.getByTestId("channel-messages").getAttribute("aria-describedby") ?? "").split(" ")).toContain("channel-messages-error");
  });

  it("an empty draft channel saves: the section never blocks Save", async () => {
    const { probe } = renderBuilder({ doc: emptyEventDocument("Orders"), section: "channels" });
    click("channel-empty-add");
    expect(probe.draft.problems).toEqual([]);
    await act(async () => { click("builder-save"); });
    expect(probe.saveDocument).toHaveBeenCalledTimes(1);
    expect(probe.saveDocument.mock.calls[0][2]).toMatchObject({ channels: [{ key: "channel", protocols: [{ address: null }] }] });
  });
});

describe("ChannelsSection: external references", () => {
  it("does not offer copying channels from another event, including for an empty event", () => {
    renderSection(ChannelsSection);
    expect(missing("external-refs-channel")).toBe(true);
    expect(missing("external-refs-message")).toBe(true);
    cleanup();
    renderSection(ChannelsSection, { doc: emptyEventDocument("Empty") });
    expect(screen.getByTestId("channel-empty")).toBeDefined();
    expect(missing("external-refs-empty")).toBe(true);
  });

  it("preserves existing references without offering their editor or counting them as local channels", () => {
    const doc = sampleDocument();
    doc.externalRefs = [{ key: "billing-topic", eventVersionId: "vv1", kind: "channel", itemKey: "billing" }];
    const { probe } = renderBuilder({ doc, section: "channels" });
    expect(missing("external-ref-row-billing-topic")).toBe(true);
    expect(text("outline-count-channels")).toBe("2");
    expect(probe.draft.doc.externalRefs).toEqual(doc.externalRefs);
  });
});

describe("ChannelsSection: a new channel starts focused", () => {
  it("puts the cursor in the first box's address after Add channel", () => {
    renderSection(ChannelsSection, { doc: emptyEventDocument("Orders") });
    click("channel-empty-add");
    expect(document.activeElement).toBe(address(0));
  });
});
