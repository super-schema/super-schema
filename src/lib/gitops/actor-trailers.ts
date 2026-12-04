export type CommitActor = { login?: string; email?: string };

const LOGIN_KEY = "SuperSchema-Actor";
const EMAIL_KEY = "SuperSchema-Actor-Email";

const clean = (value: string): string => value.replace(/[\r\n]/g, "");

/** Trailer lines (with a leading newline) naming the person a commit is made for. */
export function actorTrailers(actor: CommitActor | null | undefined): string {
  if (!actor) return "";
  let out = "";
  if (actor.login) out += `\n${LOGIN_KEY}: ${clean(actor.login)}`;
  if (actor.email) out += `\n${EMAIL_KEY}: ${clean(actor.email)}`;
  return out;
}

/** A commit message: a single-line subject (newlines in the title collapse to spaces), the marker, then the actor trailers. */
export function commitMessage(title: string, marker: string, trailers = ""): string {
  return `${title.replace(/\s*[\r\n]+\s*/g, " ").trim()}\n\n${marker}${trailers}`;
}

const TRAILER_LINE = /^[A-Za-z0-9-]+: /;

/**
 * Reads the actor trailers from a commit message. Only the final paragraph counts, and only when every line of it is a
 * trailer, so text in a title or body can never pass for one. The last occurrence of each key wins.
 */
export function parseActorTrailers(message: string): CommitActor | null {
  let login: string | undefined;
  let email: string | undefined;
  const paragraphs = message.replace(/\r\n/g, "\n").trimEnd().split("\n\n");
  if (paragraphs.length < 2) return null;
  const lines = paragraphs[paragraphs.length - 1].split("\n").filter((l) => l.trim() !== "");
  if (lines.length === 0 || !lines.every((l) => TRAILER_LINE.test(l))) return null;
  for (const line of lines) {
    const m = /^(SuperSchema-Actor(?:-Email)?):[ \t]*(.*?)[ \t]*$/.exec(line);
    if (!m || !m[2]) continue;
    if (m[1] === LOGIN_KEY) login = m[2];
    else email = m[2];
  }
  if (login === undefined && email === undefined) return null;
  const actor: CommitActor = {};
  if (login !== undefined) actor.login = login;
  if (email !== undefined) actor.email = email;
  return actor;
}
