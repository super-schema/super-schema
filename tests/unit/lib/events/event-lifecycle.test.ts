import { describe, expect, it } from "vitest";
import {
  canTransitionEvent, deploymentLifecycleNote, EventLifecycleInputSchema, isCalendarDate, nextLifecycle, parseDeprecation,
} from "@/lib/events/lifecycle";

const TODAY = "2026-11-20";
const ACTIVE = { status: "ACTIVE" as const, deprecation: null };
const DEPRECATED = {
  status: "DEPRECATED" as const,
  deprecation: { since: "2026-10-01", sunset: "2027-01-01", reason: "replaced by v2" },
};

describe("event lifecycle transitions", () => {
  it.each([
    ["ACTIVE", "DEPRECATED", true],
    ["DEPRECATED", "RETIRED", true],
    ["DEPRECATED", "ACTIVE", true],
    ["ACTIVE", "RETIRED", false],
    ["RETIRED", "ACTIVE", false],
    ["RETIRED", "DEPRECATED", false],
  ] as const)("%s → %s allowed: %s", (from, to, allowed) => {
    expect(canTransitionEvent(from, to).allowed).toBe(allowed);
  });

  it("explains a refused transition", () => {
    expect(canTransitionEvent("ACTIVE", "RETIRED").reason).toBe("Cannot move the event from active to retired; from active it can become deprecated");
  });
});

describe("calendar dates", () => {
  it("accepts real calendar dates only", () => {
    expect(isCalendarDate("2027-02-28")).toBe(true);
    expect(isCalendarDate("2027-02-30")).toBe(false);
    expect(isCalendarDate("2027-2-1")).toBe(false);
    expect(isCalendarDate("tomorrow")).toBe(false);
  });
});

describe("nextLifecycle", () => {
  it("deprecates an active event: the record starts today and names the sunset", () => {
    const next = nextLifecycle(ACTIVE, { status: "DEPRECATED", sunset: "2027-03-01", reason: "  moving to v2 " }, TODAY);
    expect(next).toEqual({ ok: true, status: "DEPRECATED", deprecation: { since: TODAY, sunset: "2027-03-01", reason: "moving to v2" } });
  });

  it("requires a sunset date to deprecate", () => {
    expect(nextLifecycle(ACTIVE, { status: "DEPRECATED" }, TODAY)).toEqual({ ok: false, reason: "A deprecated event needs a sunset date" });
  });

  it("refuses a sunset before the deprecation date", () => {
    const next = nextLifecycle(ACTIVE, { status: "DEPRECATED", sunset: "2026-11-01" }, TODAY);
    expect(next).toEqual({ ok: false, reason: "The sunset date (2026-11-01) cannot be before the deprecation date (2026-11-20)" });
  });

  it("edits a deprecation in place and keeps the day it was announced", () => {
    const next = nextLifecycle(DEPRECATED, { status: "DEPRECATED", sunset: "2027-06-30" }, TODAY);
    expect(next).toEqual({ ok: true, status: "DEPRECATED", deprecation: { since: "2026-10-01", sunset: "2027-06-30" } });
  });

  it("retires a deprecated event and keeps its record", () => {
    expect(nextLifecycle(DEPRECATED, { status: "RETIRED" }, TODAY)).toEqual({ ok: true, status: "RETIRED", deprecation: DEPRECATED.deprecation });
  });

  it("undoes a deprecation: back to ACTIVE with no record", () => {
    expect(nextLifecycle(DEPRECATED, { status: "ACTIVE" }, TODAY)).toEqual({ ok: true, status: "ACTIVE", deprecation: null });
  });

  it("refuses to retire an active event and to re-set a status it already has", () => {
    expect(nextLifecycle(ACTIVE, { status: "RETIRED" }, TODAY).ok).toBe(false);
    expect(nextLifecycle(ACTIVE, { status: "ACTIVE" }, TODAY)).toEqual({ ok: false, reason: "The event is already active" });
  });
});

describe("EventLifecycleInputSchema", () => {
  it("rejects unknown keys and a malformed sunset date", () => {
    expect(EventLifecycleInputSchema.safeParse({ status: "DEPRECATED", sunset: "2027-02-30" }).success).toBe(false);
    expect(EventLifecycleInputSchema.safeParse({ status: "DEPRECATED", sunset: "2027-02-01", extra: true }).success).toBe(false);
    expect(EventLifecycleInputSchema.safeParse({ status: "DEPRECATED", sunset: "2027-02-01", replacementEventId: "evt-2" }).success).toBe(true);
  });
});

describe("parseDeprecation", () => {
  it("reads the record this module writes and nothing else", () => {
    expect(parseDeprecation({ since: "2026-10-01", sunset: "2027-01-01", reason: "x" })).toEqual({ since: "2026-10-01", sunset: "2027-01-01", reason: "x" });
    expect(parseDeprecation({ since: "2026-10-01" })).toBeNull();
    expect(parseDeprecation({ since: "2026-10-01", sunset: "not a date" })).toBeNull();
    expect(parseDeprecation(null)).toBeNull();
    expect(parseDeprecation(["x"])).toBeNull();
  });
});

describe("deploymentLifecycleNote", () => {
  it("refuses a retired event", () => {
    const note = deploymentLifecycleNote("RETIRED", DEPRECATED.deprecation);
    expect(note).toEqual({ refuse: true, message: expect.stringMatching(/retired \(sunset 2027-01-01\): deployments are refused/) });
  });

  it("warns about a deprecated event and says when it sunsets", () => {
    const note = deploymentLifecycleNote("DEPRECATED", DEPRECATED.deprecation);
    expect(note).toEqual({ refuse: false, warning: expect.stringMatching(/deprecated\. It sunsets on 2027-01-01\./) });
  });

  it("says nothing about an active event", () => {
    expect(deploymentLifecycleNote("ACTIVE", null)).toEqual({ refuse: false, warning: null });
  });
});
