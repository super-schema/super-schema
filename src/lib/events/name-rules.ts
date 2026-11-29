// src/lib/events/name-rules.ts
// The name rules the editors check while typing, worded for the field: the catalog's own rule (`CATALOG_NAME_PATTERN`, which the
// services enforce on save) and what Git delivery needs of a name (`layoutName`: the event folder, a message's file segment, as written).
// Pure — client-safe. Git advice never blocks a save: an event that is never delivered to Git does not need it.
import { layoutNameProblem, sameLayoutName } from "@/lib/repository-layout/layout-name";
import { CATALOG_NAME_PATTERN } from "./inputs";

export const CATALOG_NAME_MAX = 128;
export const CATALOG_NAME_RULE = `Use only letters, digits, ".", "_" and "-" (no spaces), up to ${CATALOG_NAME_MAX} characters.`;

/** Why the catalog refuses `name` (an event, a library trait), or null; a blank name is the caller's "required" message. */
export function catalogNameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed === "") return null;
  return CATALOG_NAME_PATTERN.test(trimmed) ? null : CATALOG_NAME_RULE;
}

/** Why Git delivery would refuse an event named `name` (its folder is the name as written), or null. Only for a name the catalog accepts. */
export function eventNameGitAdvice(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed === "" || catalogNameProblem(trimmed)) return null;
  const problem = layoutNameProblem(trimmed);
  return problem ? `Git delivery names the event's folder after it. ${problem}.` : null;
}

/**
 * Why Git delivery would refuse a message key (its files are named after the key as written): it is no usable file name, or another
 * message's key differs from it only in case (one file on a case-insensitive file system). `others` = the other message keys of the event.
 */
export function messageKeyGitAdvice(key: string, others: readonly string[]): string | null {
  const problem = layoutNameProblem(key);
  if (problem) return `Git delivery names this message's files after its key. ${problem}.`;
  const clash = others.find((o) => o !== key && sameLayoutName(o, key));
  return clash ? `Git delivery would name this message's files like message ${clash} (names differing only in case clash). Rename one of them.` : null;
}
