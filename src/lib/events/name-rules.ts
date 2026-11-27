// src/lib/events/name-rules.ts
// The name rules the editors check while typing, worded for the field: the catalog's own rule (`CATALOG_NAME_PATTERN`, which the
// services enforce on save) and what Git delivery derives from a name (`kebabName`: the event folder, a message's file segment).
// Pure — client-safe. Git advice never blocks a save: an event that is never delivered to Git does not need it.
import { kebabNameOrNull } from "@/lib/repository-layout/kebab";
import { CATALOG_NAME_PATTERN } from "./inputs";

export const CATALOG_NAME_MAX = 128;
export const CATALOG_NAME_RULE = `Use only letters, digits, ".", "_" and "-" (no spaces), up to ${CATALOG_NAME_MAX} characters.`;

/** Why the catalog refuses `name` (an event, a library trait), or null; a blank name is the caller's "required" message. */
export function catalogNameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed === "") return null;
  return CATALOG_NAME_PATTERN.test(trimmed) ? null : CATALOG_NAME_RULE;
}

/** Why Git delivery would refuse an event named `name` (its folder is the kebab-case name), or null. Only for a name the catalog accepts. */
export function eventNameGitAdvice(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed === "" || catalogNameProblem(trimmed) || kebabNameOrNull(trimmed)) return null;
  return /[A-Za-z0-9]/.test(trimmed)
    ? "Git delivery needs a name of at most 100 characters (written in kebab-case)."
    : "Git delivery needs at least one letter or digit in the name.";
}

/**
 * Why Git delivery would refuse a message key (its files are named after the kebab-case key): nothing usable is left, or another
 * message's key gives the same file name. `others` = the other message keys of the event.
 */
export function messageKeyGitAdvice(key: string, others: readonly string[]): string | null {
  const segment = kebabNameOrNull(key);
  if (!segment) return "Git delivery names this message's files after its key: use at least one letter or digit.";
  const clash = others.find((o) => o !== key && kebabNameOrNull(o) === segment);
  return clash ? `Git delivery would name this message's files "${segment}", the same as message ${clash}. Rename one of them.` : null;
}
