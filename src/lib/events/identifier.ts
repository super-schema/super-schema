// src/lib/events/identifier.ts
// An event's identifier and its title. The TITLE is what people read (page header, lists, the generated docs: it is written to
// `info.title`). The IDENTIFIER is the event's catalog name: lowercase words joined by one separator, generated from the title and used
// everywhere a machine needs a name: the URL, the Git folder, the channel naming convention's `{event_name}`. Messages follow the same
// split (`title` for people, `name` as identifier). Pure — client-safe.
import { nameWords } from "./channel-naming";

/** How a generated identifier joins its words. kebab is the default. */
export const IDENTIFIER_STYLES = ["kebab", "snake", "dot"] as const;
export type IdentifierStyle = (typeof IDENTIFIER_STYLES)[number];
export const DEFAULT_IDENTIFIER_STYLE: IdentifierStyle = "kebab";

const SEPARATOR: Record<IdentifierStyle, string> = { kebab: "-", snake: "_", dot: "." };
export const IDENTIFIER_STYLE_LABELS: Record<IdentifierStyle, string> = { kebab: "kebab-case", snake: "snake_case", dot: "dot.case" };

/** Lowercase letters and digits in words joined by single ".", "_" or "-": no capitals, spaces, or leading/trailing separator. */
export const EVENT_IDENTIFIER_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
/** The Git layout's file-name limit: the identifier names the event's folder. */
export const EVENT_IDENTIFIER_MAX = 100;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/;

export const EVENT_IDENTIFIER_RULE =
  `Use lowercase letters and digits, words joined by "-", "_" or "." (no spaces or capitals), up to ${EVENT_IDENTIFIER_MAX} characters.`;

/** Why `identifier` is not a valid event identifier, or null. A blank one is the caller's "required" message (null here). */
export function eventIdentifierProblem(identifier: string): string | null {
  const s = identifier.trim();
  if (s === "") return null;
  if (s.length > EVENT_IDENTIFIER_MAX || !EVENT_IDENTIFIER_PATTERN.test(s)) return EVENT_IDENTIFIER_RULE;
  if (WINDOWS_RESERVED.test(s.split(".")[0])) return `"${s.split(".")[0]}" is a reserved device name on Windows, so Git delivery cannot name a folder after it.`;
  return null;
}

/**
 * The identifier for `text` (a title, or an old name written in any case): its words, lowercased, joined in `style`.
 * `Account Activation Decision` → `account-activation-decision`; `AccountActivationDecisionEvent` → `account-activation-decision-event`.
 * Accents are dropped (`Café` → `cafe`); "" when the text has no letter or digit.
 */
export function toIdentifier(text: string, style: IdentifierStyle = DEFAULT_IDENTIFIER_STYLE): string {
  const ascii = text.normalize("NFKD").replace(/[̀-ͯ]/g, "");
  const sep = SEPARATOR[style];
  let out = nameWords(ascii).join(sep);
  if (out.length > EVENT_IDENTIFIER_MAX) out = out.slice(0, EVENT_IDENTIFIER_MAX).replace(/[._-]+$/, "");
  if (out !== "" && WINDOWS_RESERVED.test(out.split(".")[0])) out = `${out}${sep}event`;
  return out;
}

/** The style an identifier is written in (its first separator); kebab when it has none. */
export function identifierStyleOf(identifier: string): IdentifierStyle {
  const sep = /[._-]/.exec(identifier)?.[0];
  return sep === "_" ? "snake" : sep === "." ? "dot" : "kebab";
}

/** The title people see: the document's `info.title` when set, else the identifier. */
export function eventTitle(infoTitle: string | undefined | null, identifier: string): string {
  return typeof infoTitle === "string" && infoTitle.trim() !== "" ? infoTitle.trim() : identifier;
}
