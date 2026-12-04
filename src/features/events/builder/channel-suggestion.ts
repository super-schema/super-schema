// src/features/events/builder/channel-suggestion.ts
// What a new channel starts with, and how its address follows the naming convention afterwards. The convention is a starting point:
// an address the user typed is kept (and shown as custom), never rewritten. Pure — no React.
import type { DocChannel, DocChannelProtocol, DocServer, EventDocument } from "@/lib/events/document/types";
import type { JsonObject } from "@/lib/event-specs/types";
import {
  conventionChannelBindings, conventionServerBindings, renderChannelAddress, type ChannelNamingContext,
} from "@/lib/events/channel-naming";
import { suggestKey } from "@/lib/events/templates/keys";
import { takenKeys } from "./auto-key";

export const DEFAULT_CHANNEL_PROTOCOL = "kafka";

/**
 * The document with a new channel added. Its protocol is the domain's platform, else the first server's, else Kafka; its address and
 * bindings come from the convention when there is one. When the domain names a broker host and servers may be edited, the channel is
 * placed on the server with that host (added when the event has none). Returns the document and the new channel's key.
 */
export function addSuggestedChannel(
  doc: EventDocument, naming: ChannelNamingContext | undefined, options: { serversEditable: boolean },
): { doc: EventDocument; key: string } {
  const platform = naming?.platform;
  const protocol = platform?.type ?? (doc.servers[0]?.protocol || DEFAULT_CHANNEL_PROTOCOL);
  const rendered = naming ? renderChannelAddress(naming.convention, naming.scope, protocol, platform) : null;
  const address = rendered?.ok ? rendered.address : null;
  // A readable key straight away when the address gives one; otherwise the placeholder, named when the user leaves the form.
  // Named after the topic (the last part of the address), e.g. `scm-case-closed`.
  const topic = address?.split(/[/.]/).filter(Boolean).pop();
  const key = suggestKey("channel", topic ? { address: topic } : {}, takenKeys(doc, "channel"));

  let servers = doc.servers;
  const serverKeys: string[] = [];
  const host = platform?.host?.trim();
  if (options.serversEditable && platform && host) {
    const existing = doc.servers.find((s) => s.host.trim() === host && s.protocol === protocol);
    if (existing) serverKeys.push(existing.key);
    else {
      const serverKey = suggestKey("server", { host }, takenKeys(doc, "server"));
      const bindings = rendered ? conventionServerBindings(rendered, platform) : undefined;
      const server: DocServer = { key: serverKey, protocol, host, ...(bindings ? { bindings: bindings as JsonObject } : {}) } as DocServer;
      servers = [...doc.servers, server];
      serverKeys.push(serverKey);
    }
  }

  const box: DocChannelProtocol = { ...suggestedBox(protocol, naming, rendered), serverKeys };
  const channel: DocChannel = { key, protocols: [box], messageKeys: [] };
  return { doc: { ...doc, servers, channels: [...doc.channels, channel] }, key };
}

/**
 * A new box for `protocol`: the naming convention's address and convention bindings for it when there are any, no servers. The
 * builder adds it to a channel's `protocols`. `rendered` is passed when the caller already rendered the address.
 */
export function suggestedBox(
  protocol: string, naming: ChannelNamingContext | undefined, rendered?: ReturnType<typeof renderChannelAddress> | null,
): DocChannelProtocol {
  const r = rendered !== undefined ? rendered : naming ? renderChannelAddress(naming.convention, naming.scope, protocol, naming.platform) : null;
  const address = r?.ok ? r.address : null;
  const all = r ? conventionChannelBindings(r, protocol, naming?.platform) : undefined;
  const own = all?.[protocol];
  const fields = own ? Object.fromEntries(Object.entries(own).filter(([k]) => k !== "bindingVersion")) : undefined;
  return { protocol, address, serverKeys: [], ...(fields && Object.keys(fields).length > 0 ? { bindings: fields as JsonObject } : {}) };
}

export type ConventionState =
  | { kind: "none" }
  | { kind: "follows"; address: string }
  | { kind: "custom"; address: string }
  | { kind: "unavailable"; message: string };

/** How a box's address relates to the convention for its protocol. */
export function conventionState(channel: Pick<DocChannelProtocol, "address" | "protocol">, naming: ChannelNamingContext | undefined): ConventionState {
  if (!naming || channel.protocol.trim() === "") return { kind: "none" };
  const rendered = renderChannelAddress(naming.convention, naming.scope, channel.protocol.trim(), naming.platform);
  if (!rendered.ok) return { kind: "unavailable", message: rendered.message };
  return channel.address === rendered.address ? { kind: "follows", address: rendered.address } : { kind: "custom", address: rendered.address };
}
