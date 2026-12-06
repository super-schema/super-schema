import type { JsonSchema } from "@/lib/ai/engine/types";
import type { TaxonomyPack } from "@/lib/ai/taxonomy/types";

export type Intent = "addFields" | "rename" | "setType" | "setRequired" | "describe" | "classify" | "remove" | "nameEntity" | "other";

export const INTENTS: Intent[] = ["addFields", "rename", "setType", "setRequired", "describe", "classify", "remove", "nameEntity", "other"];

type OpName = "setEntityName" | "setEntityDescription" | "addField" | "renameField" | "setType" | "setRequired" | "setDescription" | "setClassification" | "removeField";

const ALL_OPS: OpName[] = ["setEntityName", "setEntityDescription", "addField", "renameField", "setType", "setRequired", "setDescription", "setClassification", "removeField"];

const INTENT_OPS: Record<Intent, OpName[]> = {
  addFields: ["addField"],
  rename: ["renameField"],
  setType: ["setType"],
  setRequired: ["setRequired"],
  describe: ["setDescription", "setEntityDescription"],
  classify: ["setClassification"],
  remove: ["removeField"],
  nameEntity: ["setEntityName"],
  other: ALL_OPS,
};

export function intentSchema(): JsonSchema {
  return {
    type: "object",
    properties: { intents: { type: "array", items: { type: "string", enum: INTENTS } } },
    required: ["intents"],
    additionalProperties: false,
  };
}

export function typeSchema(pack: TaxonomyPack): JsonSchema {
  return { type: "object", properties: { type: { type: "string", enum: pack.preferredTypes } }, required: ["type"], additionalProperties: false };
}

/** The match task's answer: one of the candidate names or null, and a type of the pack; with `allowLookup`, optionally a search term. */
export function matchSchema(pack: TaxonomyPack, candidates: string[], allowLookup = false): JsonSchema {
  return {
    type: "object",
    properties: {
      match: { anyOf: [{ type: "string", enum: candidates }, { type: "null" }] },
      type: { type: "string", enum: pack.preferredTypes },
      ...(allowLookup ? { lookup: { type: "string" } } : {}),
    },
    required: ["match", "type"],
    additionalProperties: false,
  };
}

/** The operations list the model must produce; every type and classification is an enum of the pack's values. */
export function opsSchema(pack: TaxonomyPack, intents?: Intent[]): JsonSchema {
  const str = { type: "string" };
  const type = { type: "string", enum: pack.preferredTypes };
  const variant = (op: OpName, props: Record<string, unknown>, required: string[]): JsonSchema => ({
    type: "object",
    properties: { op: { type: "string", enum: [op] }, ...props },
    required: ["op", ...required],
    additionalProperties: false,
  });
  const variants: Record<OpName, JsonSchema> = {
    setEntityName: variant("setEntityName", { name: str }, ["name"]),
    setEntityDescription: variant("setEntityDescription", { text: str }, ["text"]),
    addField: variant(
      "addField",
      { name: str, type, required: { type: "boolean" }, description: str, classification: { type: "string", enum: pack.classifications } },
      ["name", "type"],
    ),
    renameField: variant("renameField", { field: str, to: str }, ["field", "to"]),
    setType: variant("setType", { field: str, type }, ["field", "type"]),
    setRequired: variant("setRequired", { field: str, required: { type: "boolean" } }, ["field", "required"]),
    setDescription: variant("setDescription", { field: str, text: str }, ["field", "text"]),
    setClassification: variant("setClassification", { field: str, value: { type: "string", enum: pack.classifications } }, ["field", "value"]),
    removeField: variant("removeField", { field: str }, ["field"]),
  };
  const allowed = new Set<OpName>(intents && intents.length > 0 ? intents.flatMap((i) => INTENT_OPS[i]) : ALL_OPS);
  const items = ALL_OPS.filter((o) => allowed.has(o)).map((o) => variants[o]);
  return {
    type: "object",
    properties: { ops: { type: "array", items: { anyOf: items } } },
    required: ["ops"],
    additionalProperties: false,
  };
}

/** The trim task's answer: the subset of the candidate names that belong in the entity. */
export function trimSchema(candidates: string[]): JsonSchema {
  return {
    type: "object",
    properties: { fields: { type: "array", items: { type: "string", enum: candidates } } },
    required: ["fields"],
    additionalProperties: false,
  };
}

/** The concepts task's answer: at most `cap` fields, each a plain name and a type of the pack. */
export function conceptsSchema(pack: TaxonomyPack, cap: number): JsonSchema {
  return {
    type: "object",
    properties: {
      fields: {
        type: "array",
        maxItems: cap,
        items: {
          type: "object",
          properties: { name: { type: "string" }, type: { type: "string", enum: pack.preferredTypes } },
          required: ["name", "type"],
          additionalProperties: false,
        },
      },
    },
    required: ["fields"],
    additionalProperties: false,
  };
}
