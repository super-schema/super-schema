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

/** Reads the actor trailers from a commit message; the last occurrence of each wins. */
export function parseActorTrailers(message: string): CommitActor | null {
  let login: string | undefined;
  let email: string | undefined;
  for (const line of message.split(/\r?\n/)) {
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
