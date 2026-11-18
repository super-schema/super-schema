/**
 * Event files of the layout: `generated/<schema>.event.yaml` names the contract each embedded payload came from
 * (`x-superschema-payload: <tenant>/<domain>/<product>/<entity>/<version>`), and `<schema>.example.yaml` collects the messages'
 * examples. The embedded payloads stay: the generated document is complete on its own.
 */
import { parseDocument, stringify } from "yaml";

export const PAYLOAD_EXTENSION = "x-superschema-payload";

/** `pins`: source message key → positional contract path. A component message matches its key exactly, else the longest key it starts with (format variants). */
export function annotateEventPayloads(yaml: string, pins: Readonly<Record<string, string>>): string {
  const keys = Object.keys(pins).sort((a, b) => b.length - a.length);
  if (!keys.length) return yaml;
  const doc = parseDocument(yaml);
  const messages = doc.getIn(["components", "messages"]);
  const json = doc.toJS() as { components?: { messages?: Record<string, unknown> } };
  const names = Object.keys(json?.components?.messages ?? {});
  if (!messages || !names.length) return yaml;
  let changed = false;
  for (const name of names) {
    const key = pins[name] ? name : keys.find((k) => name.startsWith(k));
    if (!key) continue;
    const message = json.components!.messages![name];
    if (!message || typeof message !== "object" || Array.isArray(message)) continue;
    doc.setIn(["components", "messages", name, PAYLOAD_EXTENSION], pins[key]);
    changed = true;
  }
  return changed ? doc.toString({ lineWidth: 0 }) : yaml;
}

type Example = { name?: string; summary?: string; headers?: unknown; payload?: unknown };
/** `<schema>.example.yaml`: `{ <messageKey>: [example…] }`; undefined when no message has examples. */
export function eventExamplesFile(messages: readonly { key: string; examples?: readonly Example[] }[]): string | undefined {
  const entries = messages.filter((m) => m.examples?.length).map((m) => [m.key, m.examples!.map((e) => Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined)))] as const);
  return entries.length ? stringify(Object.fromEntries(entries), { lineWidth: 0 }) : undefined;
}
