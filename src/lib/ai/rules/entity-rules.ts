/**
 * Rule grammar: common spoken edits matched instantly, without a model call. Pure and browser-safe.
 * A phrase that matches no rule, or whose field reference does not resolve, returns null so the model gets a chance.
 */
import { resolveFieldRef, type EntityDraft, type EntityOp } from "@/lib/ai/edit/entity-ops";
import { normalizeType } from "@/lib/ai/vocabulary";

export type RuleResult = { kind: "ops"; ops: EntityOp[] } | { kind: "command"; command: "undo" | "apply" | "cancel" } | null;

const FILLER = /\b(the|field|please|a|an)\b/gi;
const clean = (phrase: string): string => phrase.replace(FILLER, " ").replace(/[.!?]+$/, "").replace(/\s+/g, " ").trim();

const COMMANDS = /^(undo|apply|cancel)$/i;
const RENAME = /^rename (.+?) to (.+)$/i;
const MAKE_REQUIRED = /^make (.+?) (required|optional)$/i;
const IS_REQUIRED = /^(.+?) (?:is|should be) (required|optional)$/i;
const REMOVE = /^(?:remove|drop|delete) (.+)$/i;
const MAKE_TYPE = /^make (.+?) (.+)$/i;
const IS_TYPE = /^(.+?) (?:is|should be) (.+)$/i;

export function matchRules(phrase: string, draft: EntityDraft, preferredTypes: readonly string[]): RuleResult {
  const text = clean(phrase);
  const command = COMMANDS.exec(text);
  if (command) return { kind: "command", command: command[1].toLowerCase() as "undo" | "apply" | "cancel" };

  const withField = (spoken: string, build: (field: string) => EntityOp): RuleResult => {
    const field = resolveFieldRef(draft, spoken);
    return field === null ? null : { kind: "ops", ops: [build(field)] };
  };

  const rename = RENAME.exec(text);
  if (rename) return withField(rename[1], (field) => ({ op: "renameField", field, to: rename[2] }));

  const required = MAKE_REQUIRED.exec(text) ?? IS_REQUIRED.exec(text);
  if (required) return withField(required[1], (field) => ({ op: "setRequired", field, required: required[2].toLowerCase() === "required" }));

  const remove = REMOVE.exec(text);
  if (remove) return withField(remove[1], (field) => ({ op: "removeField", field }));

  const typed = MAKE_TYPE.exec(text) ?? IS_TYPE.exec(text);
  if (typed) {
    const type = normalizeType(typed[2]);
    if (!preferredTypes.includes(type)) return null;
    return withField(typed[1], (field) => ({ op: "setType", field, type: type as Extract<EntityOp, { op: "setType" }>["type"] }));
  }
  return null;
}
