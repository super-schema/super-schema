// src/lib/events/document/channel-protocols.ts
// The protocol entries ("boxes") of a channel. A box is published as its own AsyncAPI channel keyed by its box name: the lowercase
// protocol for the first entry of that protocol, then `<protocol>-2`, `<protocol>-3`, … in list order. Names are derived, never
// stored. Pure — client-safe.
import { bindingProtocolLabel } from "@/lib/events/templates/bindings";
import type { DocChannel } from "./types";

type HasProtocol = { protocol: string };

const normal = (protocol: string) => protocol.trim().toLowerCase();

/** The box name of every entry, in order: `["kafka", "pulsar", "kafka-2"]`. An entry without a protocol is named `channel`. */
export function boxNames(protocols: ReadonlyArray<HasProtocol>): string[] {
  const seen = new Map<string, number>();
  return protocols.map((p) => {
    const base = normal(p.protocol) || "channel";
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}-${n}`;
  });
}

/** What a box is titled: the protocol's label, then " 2", " 3" for repeats ("Kafka", "Kafka 2"). */
export function boxLabel(protocols: ReadonlyArray<HasProtocol>, index: number): string {
  const base = normal(protocols[index]?.protocol ?? "");
  const label = base ? bindingProtocolLabel(base) : "Channel";
  const n = protocols.slice(0, index + 1).filter((p) => normal(p.protocol) === base).length;
  return n === 1 ? label : `${label} ${n}`;
}

/** The published key of an operation on the local channel's box. */
export const fannedOperationKey = (operationKey: string, boxName: string): string => `${operationKey}-${boxName}`;

/** Every server key the channel's boxes use, first use first. */
export function channelServerKeys(channel: Pick<DocChannel, "protocols">): string[] {
  return [...new Set(channel.protocols.flatMap((p) => p.serverKeys))];
}

/** The channel's protocols for display, in order and without repeats: "kafka, pulsar". */
export function channelProtocolsText(channel: Pick<DocChannel, "protocols">): string {
  return [...new Set(channel.protocols.map((p) => normal(p.protocol)).filter(Boolean))].join(", ");
}

/** The protocol of the channel's first box: it decides the payload format default (Kafka → Avro) for every box. */
export const primaryProtocol = (channel: Pick<DocChannel, "protocols">): string => channel.protocols[0]?.protocol.trim().toLowerCase() ?? "";
