import type { BuilderSection } from "@/lib/navigation/asset-href";
import { CHANNEL_NAME_CASES, DEFAULT_CHANNEL_NAMING, type ChannelNameCase, type ChannelNamingConvention } from "@/lib/events/channel-naming";

/** Tenant controls for the event builder. Stored definitions are never removed by these switches. */
export interface EventAuthoringConfiguration {
  servers: boolean;
  channels: boolean;
  apis?: boolean;
  serversTooltip?: string;
  channelsTooltip?: string;
  schemaBasePath?: string;
  /** How a new channel's address is suggested (absent = `DEFAULT_CHANNEL_NAMING`). A suggestion only: authors may override it. */
  channelNaming?: ChannelNamingConvention;
  /**
   * Whether authors may give a channel binding its own topic name (Kafka `topic`), different from the box's address. Off by default:
   * the address is the topic. A stored value stays visible, read-only, so it can be removed.
   */
  channelTopicOverride?: boolean;
}

export const DEFAULT_EVENT_AUTHORING: Readonly<EventAuthoringConfiguration> = Object.freeze({ servers: false, channels: false });

export function normalizeEventAuthoring(value: unknown): EventAuthoringConfiguration {
  const source = value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const channelNaming = normalizeChannelNaming(source.channelNaming);
  return {
    servers: source.servers === true, channels: source.channels === true,
    ...(typeof source.apis === "boolean" ? { apis: source.apis } : {}),
    ...(typeof source.serversTooltip === "string" ? { serversTooltip: source.serversTooltip.trim() } : {}),
    ...(typeof source.channelsTooltip === "string" ? { channelsTooltip: source.channelsTooltip.trim() } : {}),
    ...(typeof source.schemaBasePath === "string" ? { schemaBasePath: source.schemaBasePath.trim().replace(/\/+$/, "") } : {}),
    ...(channelNaming ? { channelNaming } : {}),
    ...(source.channelTopicOverride === true ? { channelTopicOverride: true } : {}),
  };
}

function normalizeChannelNaming(value: unknown): ChannelNamingConvention | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  if (typeof source.template !== "string" || source.template.trim() === "") return undefined;
  const eventNameCase = (CHANNEL_NAME_CASES as readonly unknown[]).includes(source.eventNameCase) ? source.eventNameCase as ChannelNameCase : DEFAULT_CHANNEL_NAMING.eventNameCase;
  return { template: source.template.trim(), eventNameCase };
}

/** The tenant's channel naming convention, or the default when it has none. */
export function channelNamingOf(configuration: EventAuthoringConfiguration | undefined): ChannelNamingConvention {
  return configuration?.channelNaming ?? { ...DEFAULT_CHANNEL_NAMING };
}

/** Per protocol, the channel binding keys that name the topic apart from the address: offered only with `channelTopicOverride`. */
export const TOPIC_OVERRIDE_BINDING_KEYS: Readonly<Record<string, readonly string[]>> = Object.freeze({ kafka: ["topic"] });

/** The channel binding keys of `protocol` an author may not set under this configuration (empty when overrides are allowed). */
export function lockedChannelBindingKeys(protocol: string, configuration: EventAuthoringConfiguration = DEFAULT_EVENT_AUTHORING): readonly string[] {
  if (configuration.channelTopicOverride === true) return [];
  return TOPIC_OVERRIDE_BINDING_KEYS[protocol.trim().toLowerCase()] ?? [];
}

export function eventSectionTooltip(section: BuilderSection, label: string, configuration: EventAuthoringConfiguration): string {
  const custom = section === "servers" ? configuration.serversTooltip : section === "channels" ? configuration.channelsTooltip : undefined;
  return custom?.trim() || (isEventSectionEnabled(section, configuration) ? label : `${label} editing is disabled in Tenant → Authoring`);
}

export function isEventSectionEnabled(section: BuilderSection, configuration: EventAuthoringConfiguration = DEFAULT_EVENT_AUTHORING): boolean {
  return section !== "servers" && section !== "channels" || configuration[section] === true;
}
