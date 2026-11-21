// src/lib/events/lifecycle.ts
// An event's lifecycle (gap report G11). Pure and client-safe: the lifecycle service validates and stores, the workspace shows the banner
// and the control, the deployment preview reads the status.
//
//   ACTIVE      publishes and deploys.
//   DEPRECATED  still deploys; the deployment preview warns. Carries a sunset date and, optionally, its replacement.
//   RETIRED     deployments refuse it. Reached only from DEPRECATED.
//
// Moving back to ACTIVE undoes a deprecation (the record is dropped). Dates are calendar dates ("2027-03-01"), compared as text.
import { z } from "zod";

export const EVENT_STATUSES = ["ACTIVE", "DEPRECATED", "RETIRED"] as const;
export type EventLifecycleStatus = (typeof EVENT_STATUSES)[number];

/** What a deprecated or retired event records. `since` is when it was deprecated; `sunset` is the calendar date it stops being supported. */
export interface EventDeprecation {
  since: string;
  sunset: string;
  replacementEventId?: string;
  reason?: string;
}

const ALLOWED: Record<EventLifecycleStatus, readonly EventLifecycleStatus[]> = {
  ACTIVE: ["DEPRECATED"],
  DEPRECATED: ["RETIRED", "ACTIVE"],
  RETIRED: [],
};

/** Whether the status may move to `to`. Staying where it is is not a transition (only DEPRECATED may be edited in place). */
export function canTransitionEvent(from: EventLifecycleStatus, to: EventLifecycleStatus): { allowed: boolean; reason?: string } {
  if (ALLOWED[from].includes(to)) return { allowed: true };
  if (from === to) return { allowed: false, reason: `The event is already ${from.toLowerCase()}` };
  const next = ALLOWED[from].map((s) => s.toLowerCase()).join(" or ");
  return { allowed: false, reason: `Cannot move the event from ${from.toLowerCase()} to ${to.toLowerCase()}${next ? `; from ${from.toLowerCase()} it can become ${next}` : ""}` };
}

/** Whether `value` is a calendar date that exists, written YYYY-MM-DD. */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const calendarDate = z.string().trim().refine(isCalendarDate, "Enter the sunset date as YYYY-MM-DD");

/** The input of a lifecycle change. Everything but `status` is optional and only read where it applies. */
export const EventLifecycleInputSchema = z.object({
  status: z.enum(EVENT_STATUSES),
  sunset: calendarDate.optional(),
  replacementEventId: z.string().trim().min(1).max(200).nullable().optional(),
  reason: z.string().trim().max(500).nullable().optional(),
}).strict();
export type EventLifecycleInput = z.infer<typeof EventLifecycleInputSchema>;

/**
 * The next status and deprecation record for `input`, from the current ones, on `today` (a calendar date). Returns the reason it cannot
 * happen instead of a state that breaks the rules: a DEPRECATED event needs its sunset date; RETIRED keeps the deprecation record as it was.
 */
export function nextLifecycle(
  current: { status: EventLifecycleStatus; deprecation: EventDeprecation | null },
  input: EventLifecycleInput,
  today: string
): { ok: true; status: EventLifecycleStatus; deprecation: EventDeprecation | null } | { ok: false; reason: string } {
  if (input.status !== current.status) {
    const moved = canTransitionEvent(current.status, input.status);
    if (!moved.allowed) return { ok: false, reason: moved.reason ?? "This change is not allowed" };
  } else if (input.status !== "DEPRECATED") {
    return { ok: false, reason: `The event is already ${current.status.toLowerCase()}` };
  }
  if (input.status === "ACTIVE") return { ok: true, status: "ACTIVE", deprecation: null };
  if (input.status === "RETIRED") {
    // The record of the deprecation that came before stays as it is: when it was announced and when it sunsets.
    return { ok: true, status: "RETIRED", deprecation: current.deprecation };
  }
  // DEPRECATED: a new deprecation starts today; editing an existing one keeps the day it was announced.
  if (!input.sunset) return { ok: false, reason: "A deprecated event needs a sunset date" };
  const since = current.status === "DEPRECATED" && current.deprecation ? current.deprecation.since : today;
  if (input.sunset < since) return { ok: false, reason: `The sunset date (${input.sunset}) cannot be before the deprecation date (${since})` };
  const deprecation: EventDeprecation = { since, sunset: input.sunset };
  if (input.replacementEventId) deprecation.replacementEventId = input.replacementEventId;
  const reason = input.reason?.trim();
  if (reason) deprecation.reason = reason;
  return { ok: true, status: "DEPRECATED", deprecation };
}

/**
 * The stored deprecation record, as a value: null unless it has the shape this module writes. A malformed stored value reads as no record
 * (the status still says what the event is), never as a guess.
 */
export function parseDeprecation(value: unknown): EventDeprecation | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.since !== "string" || typeof record.sunset !== "string") return null;
  if (!isCalendarDate(record.since) || !isCalendarDate(record.sunset)) return null;
  const out: EventDeprecation = { since: record.since, sunset: record.sunset };
  if (typeof record.replacementEventId === "string" && record.replacementEventId) out.replacementEventId = record.replacementEventId;
  if (typeof record.reason === "string" && record.reason) out.reason = record.reason;
  return out;
}

/** Whether the sunset date has passed on `today`. */
export function isPastSunset(deprecation: EventDeprecation | null, today: string): boolean {
  return deprecation !== null && deprecation.sunset < today;
}

/** What the deployment preview says about an event's status: a warning for DEPRECATED, a refusal for RETIRED, nothing for ACTIVE. */
export function deploymentLifecycleNote(
  status: EventLifecycleStatus,
  deprecation: EventDeprecation | null
): { refuse: true; message: string } | { refuse: false; warning: string | null } {
  if (status === "RETIRED") {
    return { refuse: true, message: `This event is retired${deprecation ? ` (sunset ${deprecation.sunset})` : ""}: deployments are refused. Deploy its replacement instead.` };
  }
  if (status === "DEPRECATED") {
    const sunset = deprecation ? ` It sunsets on ${deprecation.sunset}.` : "";
    const replacement = deprecation?.replacementEventId ? " A replacement event is named in its deprecation." : "";
    return { refuse: false, warning: `This event is deprecated.${sunset}${replacement} Consumers should move to its replacement before the sunset date.` };
  }
  return { refuse: false, warning: null };
}
