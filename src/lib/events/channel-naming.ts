// src/lib/events/channel-naming.ts
// The tenant's channel naming convention, rendered for a platform. The convention is a template of `/`-separated segments
// (default `{domain}/{product}/{event_name}`); each platform writes those segments the way it expects:
//   pulsar  persistent://compliance/onescm/scm-case-closed   (tenant / namespace / topic)
//   kafka   compliance.onescm.scm-case-closed                (joined with the domain's separator, optional prefix)
//   mqtt    compliance/onescm/scm-case-closed
//   amqp    compliance.onescm.scm-case-closed
//   nats    compliance.onescm.scm-case-closed
// The result is a starting point: the builder fills it in and flags a channel whose address differs, never refuses one.
import type { EventPlatform } from "@/types/schemas/event-platform";

export const CHANNEL_NAME_CASES = ["kebab", "snake", "camel", "pascal", "as-written"] as const;
export type ChannelNameCase = (typeof CHANNEL_NAME_CASES)[number];

export const CHANNEL_NAME_CASE_LABELS: Record<ChannelNameCase, string> = {
  kebab: "kebab-case (scm-case-closed)",
  snake: "snake_case (scm_case_closed)",
  camel: "camelCase (scmCaseClosed)",
  pascal: "PascalCase (ScmCaseClosed)",
  "as-written": "As written",
};

export interface ChannelNamingConvention {
  /** `/`-separated segments with `{tenant}`, `{domain}`, `{product}` and `{event_name}` placeholders. */
  template: string;
  /** How `{event_name}` is written. Tenant, domain and product slugs are already lowercase kebab-case. */
  eventNameCase: ChannelNameCase;
}

export const CHANNEL_NAMING_TOKENS = ["tenant", "domain", "product", "event_name"] as const;
export type ChannelNamingToken = (typeof CHANNEL_NAMING_TOKENS)[number];

export const DEFAULT_CHANNEL_NAMING: Readonly<ChannelNamingConvention> = Object.freeze({
  template: "{domain}/{product}/{event_name}",
  eventNameCase: "kebab",
});

export interface ChannelNamingScope {
  tenant: string;
  domain: string;
  product: string;
  /** The event's name as written (`AccountActivationDecisionEvent`, `scm-case-closed`). */
  eventName: string;
}

export type RenderedAddress =
  | { ok: true; address: string; segments: string[]; pulsar?: { persistence: string; tenant: string; namespace: string; topic: string } }
  | { ok: false; message: string };

/** The problem with a template, or null when it is usable. */
export function templateProblem(template: string): string | null {
  const value = template.trim();
  if (value === "") return "Enter a template.";
  if (value.length > 200) return "Keep the template under 200 characters.";
  for (const m of value.matchAll(/\{([^{}]*)\}/g)) {
    if (!(CHANNEL_NAMING_TOKENS as readonly string[]).includes(m[1])) return `Unknown placeholder {${m[1]}}. Use ${CHANNEL_NAMING_TOKENS.map((t) => `{${t}}`).join(", ")}.`;
  }
  if (/[{}]/.test(value.replace(/\{[^{}]*\}/g, ""))) return "A brace is not closed.";
  if (!value.includes("{event_name}")) return "Include {event_name}, or every event of a product gets the same topic.";
  if (!/^[A-Za-z0-9._\-/{}]+$/.test(value)) return "Use letters, digits, '-', '_', '.', '/' and placeholders only.";
  return null;
}

/** The words of a name: `AccountActivationDecisionEvent`, `HTTPRequestSent`, `scm-case-closed`, `order_placed.v2`. */
export function nameWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

export function applyNameCase(name: string, nameCase: ChannelNameCase): string {
  if (nameCase === "as-written") return name.trim();
  const words = nameWords(name);
  const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
  switch (nameCase) {
    case "kebab": return words.join("-");
    case "snake": return words.join("_");
    case "camel": return words.map((w, i) => (i === 0 ? w : cap(w))).join("");
    case "pascal": return words.map(cap).join("");
  }
}

/** The template's segments with every placeholder filled in; empty segments are dropped. */
export function conventionSegments(convention: ChannelNamingConvention, scope: ChannelNamingScope): string[] {
  const values: Record<ChannelNamingToken, string> = {
    tenant: scope.tenant,
    domain: scope.domain,
    product: scope.product,
    event_name: applyNameCase(scope.eventName, convention.eventNameCase),
  };
  return convention.template
    .trim()
    .replace(/\{([^{}]*)\}/g, (whole, token: string) => (token in values ? values[token as ChannelNamingToken] : whole))
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);
}

const KAFKA_TOPIC = /^[A-Za-z0-9._-]+$/;
const PULSAR_NAME = /^[A-Za-z0-9._\-=:]+$/;

/**
 * The address the convention gives a channel on `protocol`. The domain's platform settings apply only when its type is that protocol;
 * any other protocol is written with that protocol's defaults.
 */
export function renderChannelAddress(
  convention: ChannelNamingConvention, scope: ChannelNamingScope, protocol: string, platform?: EventPlatform,
): RenderedAddress {
  const problem = templateProblem(convention.template);
  if (problem) return { ok: false, message: `The tenant's naming template is not usable: ${problem}` };
  const segments = conventionSegments(convention, scope);
  if (segments.length === 0) return { ok: false, message: "The naming template produced an empty name." };
  const settings = platform?.type === protocol ? platform : undefined;

  switch (protocol.trim().toLowerCase()) {
    case "pulsar": return renderPulsar(segments, settings?.pulsar);
    case "kafka": {
      const kafka = settings?.kafka;
      const parts = [kafka?.prefix?.trim(), ...segments].filter((s): s is string => Boolean(s));
      const address = parts.join(kafka?.separator ?? ".");
      if (!KAFKA_TOPIC.test(address)) return { ok: false, message: `"${address}" is not a valid Kafka topic: use letters, digits, '.', '_' and '-'.` };
      if (address.length > 249) return { ok: false, message: "The Kafka topic would be longer than 249 characters." };
      return { ok: true, address, segments };
    }
    case "amqp":
    case "amqp1":
    case "nats":
      return { ok: true, address: segments.join("."), segments };
    default:
      return { ok: true, address: segments.join("/"), segments };
  }
}

/**
 * Pulsar: `{persistence}://{tenant}/{namespace}/{topic}`. With three or more segments the first is the tenant, the second the namespace
 * and the rest (joined with `-`) the topic; with two, the namespace and the topic; with one, the topic. The domain's tenant and namespace
 * replace what the segments give, and fill in what they do not.
 */
function renderPulsar(segments: string[], settings: EventPlatform["pulsar"]): RenderedAddress {
  const [fromTenant, fromNamespace, topicParts] =
    segments.length >= 3 ? [segments[0], segments[1], segments.slice(2)]
      : segments.length === 2 ? [undefined, segments[0], segments.slice(1)]
        : [undefined, undefined, segments];
  const tenant = settings?.tenant?.trim() || fromTenant;
  const namespace = settings?.namespace?.trim() || fromNamespace;
  const topic = topicParts.join("-");
  const persistence = settings?.persistence ?? "persistent";
  if (!tenant || !namespace) {
    return { ok: false, message: "A Pulsar topic needs a tenant and a namespace: add segments to the naming template or set them on the domain's event platform." };
  }
  const bad = [tenant, namespace, topic].find((part) => !PULSAR_NAME.test(part));
  if (bad !== undefined) return { ok: false, message: `"${bad}" is not a valid Pulsar name: use letters, digits, '-', '_', '.', '=' and ':'.` };
  return {
    ok: true, address: `${persistence}://${tenant}/${namespace}/${topic}`, segments,
    pulsar: { persistence, tenant, namespace, topic },
  };
}

/** The channel bindings a new channel on the domain's platform starts with (filled from the domain settings and the rendered address). */
export function conventionChannelBindings(rendered: RenderedAddress, protocol: string, platform?: EventPlatform): Record<string, Record<string, unknown>> | undefined {
  if (!rendered.ok || platform?.type !== protocol) return undefined;
  if (protocol === "pulsar" && rendered.pulsar) {
    return { pulsar: { namespace: rendered.pulsar.namespace, persistence: rendered.pulsar.persistence, bindingVersion: "0.1.0" } };
  }
  if (protocol === "kafka") {
    const { partitions, replicas } = platform.kafka ?? {};
    if (partitions === undefined && replicas === undefined) return undefined;
    return { kafka: { ...(partitions !== undefined ? { partitions } : {}), ...(replicas !== undefined ? { replicas } : {}), bindingVersion: "0.5.0" } };
  }
  return undefined;
}

/** The server bindings a server suggested from the domain's platform starts with. */
export function conventionServerBindings(rendered: RenderedAddress, platform: EventPlatform): Record<string, Record<string, unknown>> | undefined {
  if (platform.type === "pulsar" && rendered.ok && rendered.pulsar) return { pulsar: { tenant: rendered.pulsar.tenant, bindingVersion: "0.1.0" } };
  return undefined;
}

/** Everything the builder needs to suggest a channel: the convention, the domain's platform and the event's scope. */
export interface ChannelNamingContext {
  convention: ChannelNamingConvention;
  platform?: EventPlatform;
  scope: ChannelNamingScope;
}

/** The convention address for `protocol` in this context, or null when it cannot be built. */
export function conventionAddress(context: ChannelNamingContext, protocol: string): string | null {
  const rendered = renderChannelAddress(context.convention, context.scope, protocol, context.platform);
  return rendered.ok ? rendered.address : null;
}
