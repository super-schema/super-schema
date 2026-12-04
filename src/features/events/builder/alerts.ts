// src/features/events/builder/alerts.ts
// The Event page's Alerts tab as data: every open problem, warning and suggestion about the draft in one list, each pointing at the
// builder section (and item) that fixes it. The Design sections keep showing the same things inline where they apply; this list
// gathers them so nothing is missed. Recomputed from the draft on every edit, so an alert disappears as soon as it is addressed.
// Pure — no React.
import type { ChannelNamingContext } from "@/lib/events/channel-naming";
import { isLibraryTrait, type DocumentProblem, type EventDocument } from "@/lib/events/document/types";
import type { JsonObject } from "@/lib/event-specs/types";
import { eventIdentifierProblem, identifierStyleOf, toIdentifier } from "@/lib/events/identifier";
import { eventNameGitAdvice, messageKeyGitAdvice } from "@/lib/events/name-rules";
import { conventionState } from "./channel-suggestion";
import type { LibraryTraitOption } from "./EventBuilder";
import { extensionAdvisor } from "./extension-advice";
import { SECTION_LABELS } from "./outline";
import { locateProblem, uniqueProblems } from "./problems";
import type { BuilderSection } from "./sections";
import { optionOf, traitLabel } from "./traits";

/**
 * - `error`: the draft cannot be saved or published until it is fixed (the parser's problems).
 * - `warning`: saves, but something downstream refuses or ignores it (Git delivery's rules, a set the event can no longer use).
 * - `suggestion`: works as it is; following it makes the event clearer or more consistent.
 */
export type AlertSeverity = "error" | "warning" | "suggestion";
export const ALERT_SEVERITIES: readonly AlertSeverity[] = ["error", "warning", "suggestion"];

export type AlertCategory = "validation" | "git-delivery" | "references" | "convention" | "documentation";

export interface EventAlert {
  /** Stable while the alert stands: React key and test id. */
  id: string;
  severity: AlertSeverity;
  category: AlertCategory;
  message: string;
  /** The builder section that fixes it, and the item inside it (null: the section itself). Null section: nowhere specific. */
  section: BuilderSection | null;
  item: string | null;
  /** Where it is, for people: "Messages › OrderCreated". */
  where: string;
}

export interface AlertContext {
  /** The event's name as stored (Git delivery names the event folder after it). */
  eventName: string;
  libraryTraits: LibraryTraitOption[];
  /** The tenant's channel naming convention; absent = no convention to compare against. */
  channelNaming?: ChannelNamingContext;
}

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
const blank = (v: unknown) => typeof v !== "string" || v.trim() === "";

function whereOf(section: BuilderSection | null, item: string | null): string {
  if (section === null) return "Event";
  return item ? `${SECTION_LABELS[section]} › ${item}` : SECTION_LABELS[section];
}

const SEVERITY_ORDER: Record<AlertSeverity, number> = { error: 0, warning: 1, suggestion: 2 };

/** Every alert of the draft: errors first, then warnings, then suggestions; within a severity, in document order. */
export function collectEventAlerts(doc: EventDocument, problems: DocumentProblem[], ctx: AlertContext): EventAlert[] {
  const alerts: EventAlert[] = [];
  const seen = new Set<string>();
  const add = (a: Omit<EventAlert, "where" | "id"> & { id: string }) => {
    if (seen.has(a.id)) return;
    seen.add(a.id);
    alerts.push({ ...a, where: whereOf(a.section, a.item) });
  };

  // ----- errors: what the parser refuses (client and server problems, de-duplicated) -----
  for (const p of uniqueProblems(problems)) {
    const { section, item } = locateProblem(doc, p.pointer);
    add({ id: `error:${p.pointer}:${p.message}`, severity: "error", category: "validation", message: p.message, section, item });
  }

  // ----- warnings: Git delivery -----
  const nameAdvice = eventNameGitAdvice(ctx.eventName);
  if (nameAdvice) add({ id: "git:event-name", severity: "warning", category: "git-delivery", message: `${nameAdvice} Change the identifier in Metadata.`, section: "metadata", item: null });

  doc.messages.forEach((m, i) => {
    if (m.key === "") return; // a missing key is the parser's problem
    const advice = messageKeyGitAdvice(m.key, doc.messages.filter((_, j) => j !== i).map((o) => o.key));
    if (advice) add({ id: `git:message-key:${i}`, severity: "warning", category: "git-delivery", message: advice, section: "messages", item: m.key });
  });

  // Each property of a local message set becomes a CloudEvents extension on Git delivery: the same advice its Properties table shows.
  doc.traits.forEach((t, i) => {
    if (isLibraryTrait(t) || t.kind !== "MESSAGE") return;
    const headers = t.spec.headers;
    const properties = isObject(headers) && isObject(headers.properties) ? headers.properties : {};
    const advisor = extensionAdvisor(t.spec);
    for (const [name, schema] of Object.entries(properties)) {
      for (const advice of advisor.check(name, schema)) {
        add({
          id: `git:extension:${i}:${name}:${advice.field}`, severity: "warning", category: "git-delivery",
          message: `Property ${name}: ${advice.message}`, section: "traits", item: t.key || null,
        });
      }
    }
  });

  // ----- warnings: references the event can no longer use -----
  doc.traits.forEach((t, i) => {
    if (!isLibraryTrait(t) || optionOf(t, ctx.libraryTraits)) return;
    add({
      id: `ref:library-trait:${i}`, severity: "warning", category: "references",
      message: `${traitLabel(t, ctx.libraryTraits)} is not offered to this event any more (it may have been deleted, or it belongs to a product or another domain). Take it off, or choose another.`,
      section: "traits", item: t.key || null,
    });
  });

  if (doc.channels.length > 1) {
    const extra = doc.channels.slice(1).map((c) => c.key).join(", ");
    add({
      id: "ref:extra-channels", severity: "warning", category: "references",
      message: `An event has one channel; this one has ${doc.channels.length}. ${extra} ${doc.channels.length === 2 ? "is" : "are"} still published but cannot be edited. Remove ${doc.channels.length === 2 ? "it" : "them"} when you can.`,
      section: "channels", item: null,
    });
  }

  // ----- suggestions: naming convention -----
  doc.channels.forEach((c, i) => {
    c.protocols.forEach((box, j) => {
      const state = conventionState(box, ctx.channelNaming);
      if (state.kind !== "custom") return;
      add({
        id: `convention:channel:${i}:${j}`, severity: "suggestion", category: "convention",
        message: box.address
          ? `The ${box.protocol} address ${box.address} differs from the tenant's naming convention, which gives ${state.address}.`
          : `The ${box.protocol} address is empty; the tenant's naming convention gives ${state.address}.`,
        section: "channels", item: c.key || null,
      });
    });
  });

  // ----- suggestions: documentation (what the generated docs and AsyncAPI readers show) -----
  if (blank(doc.info.description)) {
    add({ id: "docs:info-description", severity: "suggestion", category: "documentation", message: "Add a description: it opens the generated docs and tells consumers what the event is for.", section: "metadata", item: null });
  }
  doc.messages.forEach((m, i) => {
    if (m.key === "") return;
    if (blank(m.summary) && blank(m.description)) {
      add({ id: `docs:message-description:${i}`, severity: "suggestion", category: "documentation", message: `Message ${m.key} has no summary or description.`, section: "messages", item: m.key });
    }
    if (!m.examples || m.examples.length === 0) {
      add({ id: `docs:message-examples:${i}`, severity: "suggestion", category: "documentation", message: `Message ${m.key} has no example: one shows consumers a real payload.`, section: "messages", item: m.key });
    }
  });
  // A message's `name` is its identifier, like the event's: lowercase words. One written otherwise works, but reads unlike the rest.
  doc.messages.forEach((m, i) => {
    if (m.key === "" || blank(m.name)) return;
    const name = (m.name ?? "").trim();
    if (!eventIdentifierProblem(name)) return;
    const fix = toIdentifier(name, identifierStyleOf(name));
    add({
      id: `convention:message-name:${i}`, severity: "suggestion", category: "convention",
      message: `Message ${m.key}'s identifier ${name} is not lowercase words${fix ? `; ${fix} would be` : ""}.`, section: "messages", item: m.key,
    });
  });
  doc.operations.forEach((o, i) => {
    if (o.key === "") return;
    if (blank(o.summary) && blank(o.description)) {
      add({ id: `docs:operation-description:${i}`, severity: "suggestion", category: "documentation", message: `Operation ${o.key} has no summary or description.`, section: "operations", item: o.key });
    }
  });

  // Stable sort: document order is kept within a severity.
  return alerts.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}

/** How many alerts of each severity. */
export function countAlerts(alerts: readonly EventAlert[]): Record<AlertSeverity, number> {
  const counts: Record<AlertSeverity, number> = { error: 0, warning: 0, suggestion: 0 };
  for (const a of alerts) counts[a.severity] += 1;
  return counts;
}
