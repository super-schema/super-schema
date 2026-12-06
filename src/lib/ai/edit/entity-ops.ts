/**
 * Typed entity edit operations: what spoken or typed phrases become. Pure and browser-safe. This module
 * resolves field references, validates, applies and replays operations; it never touches the network or a store.
 */
import { formatFieldName } from "@/lib/field-name-style";
import { z } from "zod";
import { CLASSIFICATION_OPTIONS, SUPPORTED_TYPES, type Classification, type SupportedType } from "@/lib/ai/vocabulary";
import { reservedFieldNameMessage } from "@/lib/reserved-field-names";
import { generateSlug } from "@/lib/slug";

const Type = z.enum(SUPPORTED_TYPES);
const Cls = z.enum(CLASSIFICATION_OPTIONS);
const Text = z.string();

/**
 * Where a draft field came from, for the review screen only (never saved): an enterprise field (with where the enterprise model uses it and,
 * for a whole-entity proposal, the enterprise entity that proposed it), a model suggestion, or the person's own words.
 */
export interface FieldOrigin {
  source: "enterprise" | "ai" | "stated";
  enterprise?: { name: string; usageCount: number; entities: string[] };
  fromEntity?: string;
}

export type EntityOp =
  | { op: "setEntityName"; name: string }
  | { op: "setEntityDescription"; text: string }
  | { op: "addField"; name: string; type: SupportedType; required?: boolean; description?: string; classification?: Classification; dictionaryEntryName?: string; origin?: FieldOrigin }
  | { op: "renameField"; field: string; to: string }
  | { op: "setType"; field: string; type: SupportedType }
  | { op: "setRequired"; field: string; required: boolean }
  | { op: "setDescription"; field: string; text: string }
  | { op: "setClassification"; field: string; value: Classification }
  | { op: "removeField"; field: string };

export const EntityOpSchema: z.ZodType<EntityOp> = z.discriminatedUnion("op", [
  z.object({ op: z.literal("setEntityName"), name: Text }),
  z.object({ op: z.literal("setEntityDescription"), text: Text }),
  z.object({ op: z.literal("addField"), name: Text, type: Type, required: z.boolean().optional(), description: Text.optional(), classification: Cls.optional(), dictionaryEntryName: Text.optional() }),
  z.object({ op: z.literal("renameField"), field: Text, to: Text }),
  z.object({ op: z.literal("setType"), field: Text, type: Type }),
  z.object({ op: z.literal("setRequired"), field: Text, required: z.boolean() }),
  z.object({ op: z.literal("setDescription"), field: Text, text: Text }),
  z.object({ op: z.literal("setClassification"), field: Text, value: Cls }),
  z.object({ op: z.literal("removeField"), field: Text }),
]);

/** `dictionaryEntryName`: the tenant enterprise attribute (field dictionary entry) this field was matched to, linked by name on save. */
export interface DraftField { name: string; type: string; required: boolean; description?: string; classification?: string; dictionaryEntryName?: string; origin?: FieldOrigin }
export interface EntityDraft { name: string | null; description: string | null; fields: DraftField[] }
export interface StagedChange { utteranceId: string; op: EntityOp }
export interface NeedsLook { utteranceId: string; text: string; reason: string }

/** camelCase of spoken text: "customer email" -> customerEmail, "Order ID" -> orderId; an already camelCase name is kept. */
export function toFieldName(spoken: string): string {
  return formatFieldName(spoken, "camel");
}

const squash = (s: string): string => s.toLowerCase().replace(/[\s_-]+/g, "");

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

/** The draft field a spoken reference means, or null when none or several do. Each rule is tried in order; a tie within a rule is ambiguous. */
export function resolveFieldRef(draft: EntityDraft, spoken: string): string | null {
  const names = draft.fields.map((f) => f.name);
  const text = spoken.trim();
  const lower = text.toLowerCase();
  // A field that is a plural of the spoken word ("emails" for "email"); words that end in s by nature ("status", "address", "analysis") are not plurals.
  const pluralOf = (a: string): boolean => (a === lower + "s" && !/(us|ss|is)$/.test(a)) || (a === lower + "es" && !/(ss|us)es$/.test(a));
  const rules: Array<(n: string) => boolean> = [
    (n) => n === text,
    (n) => generateSlug(n) === generateSlug(text),
    (n) => {
      const a = n.toLowerCase();
      return a === lower || a + "s" === lower || a + "es" === lower || pluralOf(a);
    },
    (n) => squash(n) === squash(text),
  ];
  for (const rule of rules) {
    const hits = names.filter(rule);
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) return null;
  }
  const spokenKey = squash(text);
  if (spokenKey.length < 5) return null;
  // A truncated word ("statu" for "status") is a different word, not a slip of the tongue.
  const near = names.filter((n) => {
    const k = squash(n);
    return k.length >= 5 && !k.startsWith(spokenKey) && distance(k, spokenKey) <= 2;
  });
  return near.length === 1 ? near[0] : null;
}

const sameField = (a: string, b: string): boolean => squash(generateSlug(a)) === squash(generateSlug(b));

function checkNewName(draft: EntityDraft, spoken: string, except: string | null): string | null {
  const name = toFieldName(spoken);
  if (!name) return `"${spoken}" is not a usable field name.`;
  const reserved = reservedFieldNameMessage(name) ?? reservedFieldNameMessage(spoken);
  if (reserved) return reserved;
  const clash = draft.fields.find((f) => f.name !== except && sameField(f.name, name));
  return clash ? `A field named "${clash.name}" already exists (same name as "${name}" once slugged).` : null;
}

/** The problem with `op` against `draft` as it stands, or null when it can be applied. */
export function validateEntityOp(draft: EntityDraft, op: EntityOp, preferredTypes: readonly string[]): string | null {
  const typeProblem = (type: string): string | null => (preferredTypes.includes(type) ? null : `Type "${type}" is not one of: ${preferredTypes.join(", ")}.`);
  switch (op.op) {
    case "setEntityName":
      return op.name.trim() ? null : "The entity name is empty.";
    case "setEntityDescription":
      return null;
    case "addField":
      return typeProblem(op.type) ?? checkNewName(draft, op.name, null);
    default: {
      const field = resolveFieldRef(draft, op.field);
      if (field === null) return `No field matches "${op.field}".`;
      if (op.op === "renameField") return checkNewName(draft, op.to, field);
      if (op.op === "setType") return typeProblem(op.type);
      return null;
    }
  }
}

/** `draft` with `op` applied (a new draft). Assumes `validateEntityOp` returned null. */
export function applyEntityOp(draft: EntityDraft, op: EntityOp): EntityDraft {
  if (op.op === "setEntityName") return { ...draft, name: op.name.trim() };
  if (op.op === "setEntityDescription") return { ...draft, description: op.text };
  if (op.op === "addField") {
    const field: DraftField = { name: toFieldName(op.name), type: op.type, required: op.required ?? false };
    if (op.description !== undefined) field.description = op.description;
    if (op.classification !== undefined) field.classification = op.classification;
    if (op.dictionaryEntryName !== undefined) field.dictionaryEntryName = op.dictionaryEntryName;
    if (op.origin !== undefined) field.origin = op.origin;
    return { ...draft, fields: [...draft.fields, field] };
  }
  const target = resolveFieldRef(draft, op.field);
  if (op.op === "removeField") return { ...draft, fields: draft.fields.filter((f) => f.name !== target) };
  const patch = (): Partial<DraftField> => {
    switch (op.op) {
      case "renameField": return { name: toFieldName(op.to) };
      case "setType": return { type: op.type };
      case "setRequired": return { required: op.required };
      case "setDescription": return { description: op.text };
      default: return { classification: op.value };
    }
  };
  return { ...draft, fields: draft.fields.map((f) => (f.name === target ? { ...f, ...patch() } : f)) };
}

/** Validates and applies `ops` in order against the draft as earlier ops leave it; an invalid op is skipped with its problem. */
export function applyEntityOps(draft: EntityDraft, ops: readonly EntityOp[], preferredTypes: readonly string[]): { draft: EntityDraft; applied: EntityOp[]; problems: string[] } {
  let working = draft;
  const applied: EntityOp[] = [];
  const problems: string[] = [];
  for (const op of ops) {
    const problem = validateEntityOp(working, op, preferredTypes);
    if (problem) {
      problems.push(problem);
      continue;
    }
    working = applyEntityOp(working, op);
    applied.push(op);
  }
  return { draft: working, applied, problems };
}

const describeOp = (op: EntityOp): string => ("field" in op ? `${op.op} ${op.field}` : op.op);

/** Applies `changes` in order, validating each against the draft as it stands; an invalid change is skipped and reported in `needsLook`. */
export function replay(base: EntityDraft, changes: StagedChange[], preferredTypes: readonly string[]): { draft: EntityDraft; applied: StagedChange[]; needsLook: NeedsLook[] } {
  let draft = base;
  const applied: StagedChange[] = [];
  const needsLook: NeedsLook[] = [];
  for (const change of changes) {
    const problem = validateEntityOp(draft, change.op, preferredTypes);
    if (problem === null) {
      draft = applyEntityOp(draft, change.op);
      applied.push(change);
    } else {
      needsLook.push({ utteranceId: change.utteranceId, text: describeOp(change.op), reason: problem });
    }
  }
  return { draft, applied, needsLook };
}

/** "Payment: paymentId string required; amount decimal" */
export function summarizeEntity(draft: EntityDraft): string {
  const fields = draft.fields.map((f) => `${f.name} ${f.type}${f.required ? " required" : ""}`).join("; ");
  return `${draft.name ?? "(unnamed)"}: ${fields}`;
}
