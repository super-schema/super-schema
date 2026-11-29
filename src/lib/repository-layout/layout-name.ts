// src/lib/repository-layout/layout-name.ts
// The name Git writers use for a catalog name (event folder, message file segment): the name itself, exactly as written. Pure —
// client-safe, so the editors can say while typing what delivery would refuse.

/**
 * A usable directory/file name: letters, digits, ".", "_" and "-"; starts with a letter, digit or "_" (a leading "." would be a
 * dot-directory, which the positional layout skips) and does not end with "." (Windows drops it). Entity slugs satisfy it too.
 */
export const LAYOUT_NAME = /^[A-Za-z0-9_](?:[A-Za-z0-9._-]*[A-Za-z0-9_-])?$/;
export const LAYOUT_NAME_MAX = 100;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
export const LAYOUT_NAME_RULE = `Use letters, digits, ".", "_" and "-", starting with a letter, digit or "_" and not ending with ".", up to ${LAYOUT_NAME_MAX} characters`;

/** Why `name` cannot name a directory or file in the layout, or null. */
export function layoutNameProblem(name: string): string | null {
  if (!LAYOUT_NAME.test(name) || name.length > LAYOUT_NAME_MAX) return LAYOUT_NAME_RULE;
  if (WINDOWS_RESERVED.test(name.split(".")[0])) return `"${name.split(".")[0]}" is a reserved device name on Windows`;
  return null;
}

/** `AccountChanged` → `AccountChanged`: the name, unchanged. Throws when it cannot name a directory or file. */
export function layoutName(name: string): string {
  const s = String(name).trim();
  const problem = layoutNameProblem(s);
  if (problem) throw new Error(`"${name}" cannot be used as a file name: ${problem}`);
  return s;
}

/** `layoutName`, or null when delivery would refuse the name. */
export function layoutNameOrNull(name: string): string | null {
  try { return layoutName(name); } catch { return null; }
}

/** Names that would be the same directory or file on a case-insensitive file system (macOS, Windows). */
export const sameLayoutName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
