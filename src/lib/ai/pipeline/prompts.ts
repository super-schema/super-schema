import type { TaskSpec } from "@/lib/ai/engine/types";
import type { TaxonomyField } from "@/lib/ai/taxonomy/types";

export type TaskKind = "intent" | "ops" | "single" | "type" | "repair" | "match" | "trim" | "concepts";

const RULES = [
  "Output only operations, never a whole schema.",
  "Prefer the candidate field names and types verbatim.",
  "Field names are camelCase.",
  "One phrase may hold several operations.",
  'Ignore filler words and self-corrections: "actually make that ..." replaces the previous value in the same phrase.',
].join(" ");

const OPS_SYSTEM = `You turn one spoken or typed phrase about a data entity into edit operations. ${RULES} Operations: setEntityName, setEntityDescription, addField, renameField, setType, setRequired, setDescription, setClassification, removeField. Answer with JSON {"ops":[...]}.`;

export function formatCandidates(fields: TaxonomyField[]): string {
  return fields.length ? fields.map((f) => `${f.name} ${f.type}`).join("; ") : "none";
}

/** The input the ops and single tasks receive; the examples use the same layout. */
export function opsInput(entity: string, candidates: string, phrase: string): string {
  return `Entity: ${entity}\nCandidates: ${candidates}\nPhrase: ${phrase}`;
}

export function repairInput(entity: string, phrase: string, previous: string, problems: string[]): string {
  return `Entity: ${entity}\nPhrase: ${phrase}\nPrevious answer: ${previous}\nProblems:\n${problems.map((p) => `- ${p}`).join("\n")}`;
}

const json = (value: unknown): string => JSON.stringify(value);

const OPS_EXAMPLES: { input: string; output: string }[] = [
  { input: opsInput("Order: orderId string required", "total decimal; currency string", "add a total and a currency"), output: json({ ops: [{ op: "addField", name: "total", type: "decimal" }, { op: "addField", name: "currency", type: "string" }] }) },
  { input: opsInput("Shipment: trackingCode string", "none", "tracking code should be mandatory"), output: json({ ops: [{ op: "setRequired", field: "trackingCode", required: true }] }) },
  { input: opsInput("Ticket: subject string; openedAt timestamp", "none", "drop the subject"), output: json({ ops: [{ op: "removeField", field: "subject" }] }) },
  { input: opsInput("Member: memberId string", "birthDate date", "add birth date, it is personal data"), output: json({ ops: [{ op: "addField", name: "birthDate", type: "date", classification: "PII" }] }) },
  { input: opsInput("Product: sku string; price decimal", "none", "call it catalog item and say it is something we sell"), output: json({ ops: [{ op: "setEntityName", name: "CatalogItem" }, { op: "setEntityDescription", text: "Something we sell." }] }) },
  { input: opsInput("Booking: bookingId string; guests integer", "none", "guests are text, no wait, make that a number and rename it to guestCount"), output: json({ ops: [{ op: "setType", field: "guests", type: "integer" }, { op: "renameField", field: "guests", to: "guestCount" }] }) },
];

const INTENT_EXAMPLES: { input: string; output: string }[] = [
  { input: "Entity: Order: orderId string\nPhrase: add a total and make orderId required", output: json({ intents: ["addFields", "setRequired"] }) },
  { input: "Entity: Shipment: trackingCode string\nPhrase: rename trackingCode to parcelNumber", output: json({ intents: ["rename"] }) },
  { input: "Entity: Ticket: subject string\nPhrase: get rid of the subject", output: json({ intents: ["remove"] }) },
  { input: "Entity: Member: birthDate date\nPhrase: birth date is sensitive personal information", output: json({ intents: ["classify"] }) },
  { input: "Entity: (unnamed): \nPhrase: this is a catalog item that we sell", output: json({ intents: ["nameEntity", "describe"] }) },
  { input: "Entity: Booking: guests string\nPhrase: guests should be a whole number", output: json({ intents: ["setType"] }) },
];

const TYPE_EXAMPLES: { input: string; output: string }[] = [
  { input: "Field: total\nPhrase: add a total", output: json({ type: "decimal" }) },
  { input: "Field: guestCount\nPhrase: how many guests", output: json({ type: "integer" }) },
  { input: "Field: birthDate\nPhrase: add the birth date", output: json({ type: "date" }) },
  { input: "Field: isGift\nPhrase: whether it is a gift", output: json({ type: "boolean" }) },
  { input: "Field: openedAt\nPhrase: when the ticket was opened", output: json({ type: "timestamp" }) },
  { input: "Field: trackingCode\nPhrase: the tracking code", output: json({ type: "string" }) },
];

const REPAIR_EXAMPLES: { input: string; output: string }[] = [
  { input: repairInput("Order: orderId string", "add a total", '{"ops":[{"op":"addField","name":"total","type":"float"}]}', ['Type "float" is not one of: string, integer, decimal, boolean, enum, array, map, reference, date, timestamp.']), output: json({ ops: [{ op: "addField", name: "total", type: "decimal" }] }) },
  { input: repairInput("Ticket: subject string", "drop the title", '{"ops":[{"op":"removeField","field":"title"}]}', ['No field matches "title".']), output: json({ ops: [{ op: "removeField", field: "subject" }] }) },
  { input: repairInput("Member: memberId string", "add nickname", '{"ops":[{"op":"addField","name":"nickname"}]}', ["The answer does not match the operation shape."]), output: json({ ops: [{ op: "addField", name: "nickname", type: "string" }] }) },
  { input: repairInput("Booking: guests integer", "rename guests to guest count", '{"ops":[{"op":"renameField","field":"guests","to":""}]}', ['"" is not a usable field name.']), output: json({ ops: [{ op: "renameField", field: "guests", to: "guestCount" }] }) },
  { input: repairInput("Shipment: parcelId string", "add parcel id", '{"ops":[{"op":"addField","name":"parcelId","type":"string"}]}', ['A field named "parcelId" already exists (same name as "parcelId" once slugged).']), output: json({ ops: [] }) },
  { input: repairInput("Product: sku string", "price is a number", '{"ops":[{"op":"setType","field":"cost","type":"decimal"}]}', ['No field matches "cost".']), output: json({ ops: [{ op: "addField", name: "price", type: "decimal" }] }) },
];

/** The input of the match task: the entity, the person's field and the enterprise candidates as `name (type)`. */
export function matchInput(entity: string, field: string, candidates: { name: string; type: string | null }[]): string {
  return `Entity: ${entity}\nField: ${field}\nCandidates: ${candidates.map((c) => `${c.name} (${c.type ?? "custom"})`).join("; ")}`;
}

const MATCH_EXAMPLES: { input: string; output: string }[] = [
  { input: matchInput("Shipment", "parcel weight", [{ name: "Package Weight Amount", type: "decimal" }, { name: "Package Count", type: "integer" }]), output: json({ match: "Package Weight Amount", type: "decimal" }) },
  { input: matchInput("Ticket", "is urgent", [{ name: "Urgency Level Code", type: "string" }, { name: "Is Escalated", type: "boolean" }]), output: json({ match: null, type: "boolean" }) },
  { input: matchInput("Member", "joined at", [{ name: "Time Joined MS", type: "timestamp" }, { name: "Join Channel Code", type: "string" }]), output: json({ match: "Time Joined MS", type: "timestamp" }) },
  { input: matchInput("Booking", "late fee", [{ name: "Fee Credit Limit", type: "decimal" }, { name: "Late Charge Amount", type: "decimal" }]), output: json({ match: "Late Charge Amount", type: "decimal" }) },
  { input: matchInput("Store", "opening hours", [{ name: "Store Open Flag", type: "boolean" }, { name: "Time Store Opened MS", type: "timestamp" }]), output: json({ match: null, type: "string" }) },
  { input: matchInput("Customer", "mobile", [{ name: "Mobile App Version", type: "string" }, { name: "Device Kind Code", type: "string" }]), output: json({ match: null, type: "string", lookup: "phone number" }) },
];

/** The input of the trim task: the entity, its description and the enterprise fields Super Schema proposes. */
export function trimInput(entity: string, description: string, candidates: string[]): string {
  return `Entity: ${entity}\nDescription: ${description}\nCandidates: ${candidates.join("; ")}`;
}

/** The input of the concepts task: the entity and its description. */
export function conceptsInput(entity: string, description: string): string {
  return `Entity: ${entity}\nDescription: ${description}`;
}

const TRIM_EXAMPLES: { input: string; output: string }[] = [
  { input: trimInput("Customer", "a customer we sell to", ["Given Name", "Family Name", "Email Address", "Engine Serial Number", "Time Profile Created MS"]), output: json({ fields: ["Given Name", "Family Name", "Email Address", "Time Profile Created MS"] }) },
  { input: trimInput("Shipment", "a parcel we send, tracked to delivery", ["Tracking Code", "Package Weight Amount", "Time Delivered MS", "Loyalty Tier"]), output: json({ fields: ["Tracking Code", "Package Weight Amount", "Time Delivered MS"] }) },
  { input: trimInput("Invoice", "", ["Invoice Number", "Total Amount", "Currency Code", "Due Date Value"]), output: json({ fields: ["Invoice Number", "Total Amount", "Currency Code", "Due Date Value"] }) },
  { input: trimInput("Device", "a phone a member signs in from", ["Device Kind Code", "Operating System Name", "Balance Amount"]), output: json({ fields: ["Device Kind Code", "Operating System Name"] }) },
  { input: trimInput("Store", "a physical shop, no online data", ["Store Name", "City Name", "Website Url", "Opening Time"]), output: json({ fields: ["Store Name", "City Name", "Opening Time"] }) },
  { input: trimInput("Ledger Account", "the money account of a member", ["Account Number", "Balance Amount", "Opened Time", "Given Name"]), output: json({ fields: ["Account Number", "Balance Amount", "Opened Time"] }) },
];

const CONCEPTS_EXAMPLES: { input: string; output: string }[] = [
  { input: conceptsInput("Customer", "a customer we sell to"), output: json({ fields: [{ name: "customer id", type: "string" }, { name: "first name", type: "string" }, { name: "last name", type: "string" }, { name: "email", type: "string" }, { name: "created at", type: "timestamp" }] }) },
  { input: conceptsInput("Shipment", "an entity to track shipments"), output: json({ fields: [{ name: "tracking code", type: "string" }, { name: "status", type: "enum" }, { name: "weight", type: "decimal" }, { name: "shipped at", type: "timestamp" }, { name: "delivered at", type: "timestamp" }] }) },
  { input: conceptsInput("Invoice", "an invoice we send"), output: json({ fields: [{ name: "invoice number", type: "string" }, { name: "total amount", type: "decimal" }, { name: "currency", type: "string" }, { name: "due date", type: "date" }, { name: "is paid", type: "boolean" }] }) },
  { input: conceptsInput("Review", "a product review written by a customer"), output: json({ fields: [{ name: "rating", type: "integer" }, { name: "text", type: "string" }, { name: "product", type: "reference" }, { name: "posted at", type: "timestamp" }] }) },
  { input: conceptsInput("(unnamed)", "something to log sign-ins"), output: json({ fields: [{ name: "user id", type: "string" }, { name: "signed in at", type: "timestamp" }, { name: "ip address", type: "string" }, { name: "succeeded", type: "boolean" }] }) },
  { input: conceptsInput("Booking", "a table booking at a restaurant"), output: json({ fields: [{ name: "booking id", type: "string" }, { name: "guest count", type: "integer" }, { name: "booked for", type: "timestamp" }, { name: "guest name", type: "string" }] }) },
];

export const TASK_SPECS: Record<TaskKind, TaskSpec> = {
  intent: {
    id: "intent",
    system: `Classify what one phrase about a data entity asks for. Choose every intent that applies from: addFields, rename, setType, setRequired, describe, classify, remove, nameEntity, other. Ignore filler and self-corrections. Answer with JSON {"intents":[...]}.`,
    examples: INTENT_EXAMPLES,
  },
  ops: { id: "ops", system: OPS_SYSTEM, examples: OPS_EXAMPLES },
  single: { id: "single", system: OPS_SYSTEM, examples: OPS_EXAMPLES },
  type: {
    id: "type",
    system: `Pick the data type of one field from a phrase. Prefer the supported types verbatim: string, integer, decimal, boolean, enum, array, map, reference, date, timestamp. Answer with JSON {"type":"..."}.`,
    examples: TYPE_EXAMPLES,
  },
  match: {
    id: "match",
    system: `Match one field a person names for a data entity to the enterprise data dictionary. Choose the candidate that means the same thing, or null when none does. A candidate whose meaning or type differs from the person's field is not a match. Answer with JSON {"match": <candidate name or null>, "type": <type>}. If none fits but a different search term would find it, answer {"match": null, "type": <type>, "lookup": "<term>"}.`,
    examples: MATCH_EXAMPLES,
  },
  trim: {
    id: "trim",
    system: `Given an entity description and enterprise field names, keep only the fields that belong in this entity. Answer with JSON {"fields":[...]}.`,
    examples: TRIM_EXAMPLES,
  },
  concepts: {
    id: "concepts",
    system: `List the fields a data entity needs, from its description. Use short plain names and a type each. Answer with JSON {"fields":[{"name":...,"type":...}]}.`,
    examples: CONCEPTS_EXAMPLES,
  },
  repair: {
    id: "repair",
    system: `A previous answer had problems. Fix it. ${RULES} Answer with the complete corrected JSON {"ops":[...]}; leave out an operation that cannot be made valid.`,
    examples: REPAIR_EXAMPLES,
  },
};
