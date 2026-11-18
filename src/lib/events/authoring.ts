import type { BuilderSection } from "@/lib/navigation/asset-href";

/** Tenant controls for the event builder. Stored definitions are never removed by these switches. */
export interface EventAuthoringConfiguration {
  servers: boolean;
  channels: boolean;
  apis?: boolean;
  serversTooltip?: string;
  channelsTooltip?: string;
  schemaBasePath?: string;
}

export const DEFAULT_EVENT_AUTHORING: Readonly<EventAuthoringConfiguration> = Object.freeze({ servers: false, channels: false });

export function normalizeEventAuthoring(value: unknown): EventAuthoringConfiguration {
  const source = value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return {
    servers: source.servers === true, channels: source.channels === true,
    ...(typeof source.apis === "boolean" ? { apis: source.apis } : {}),
    ...(typeof source.serversTooltip === "string" ? { serversTooltip: source.serversTooltip.trim() } : {}),
    ...(typeof source.channelsTooltip === "string" ? { channelsTooltip: source.channelsTooltip.trim() } : {}),
    ...(typeof source.schemaBasePath === "string" ? { schemaBasePath: source.schemaBasePath.trim().replace(/\/+$/, "") } : {}),
  };
}

export function eventSectionTooltip(section: BuilderSection, label: string, configuration: EventAuthoringConfiguration): string {
  const custom = section === "servers" ? configuration.serversTooltip : section === "channels" ? configuration.channelsTooltip : undefined;
  return custom?.trim() || (isEventSectionEnabled(section, configuration) ? label : `${label} editing is disabled in Tenant → Authoring`);
}

export function isEventSectionEnabled(section: BuilderSection, configuration: EventAuthoringConfiguration = DEFAULT_EVENT_AUTHORING): boolean {
  return section !== "servers" && section !== "channels" || configuration[section] === true;
}
