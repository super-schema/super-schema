/**
 * Schema change lifecycle: what re-pinning an event message's payload, key or headers entity does to the event's bump (characterization suite).
 *
 * An event pins an exact entity version. Within one entity MAJOR, a newer version is a compatible evolution (the entity's own bump says so),
 * so the event bumps MINOR; an older version can drop what consumers already read, so it is MAJOR, like another entity or another MAJOR.
 */
import { describe, expect, it } from "vitest";
import { comparePin, compareTraitHeaders, decide } from "@/lib/events/bump-rules";
import { blockingPayloadEntries, payloadCompatibility, payloadRefusalMessage } from "@/lib/events/payload-compatibility";
import type { ResolvedPin } from "@/lib/events/types";
import { findPinnedDependents } from "@/services/schema-dependents.service";

const pin = (label: string, entityId = "order"): ResolvedPin => ({
  entityId,
  entityName: entityId === "order" ? "Order" : "Invoice",
  entityVersionId: `${entityId}@${label}`,
  label,
  major: Number(label.split(".")[0]),
});
const bumpOf = (prev: ResolvedPin | null, next: ResolvedPin | null) => {
  const major: string[] = [];
  const minor: string[] = [];
  comparePin("Payload", prev, next, major, minor);
  return decide(major, minor);
};

describe("event change lifecycle: re-pin a message entity", () => {
  it.each([
    { scenario: "same version", prev: pin("1.3.0"), next: pin("1.3.0"), bump: "PATCH" },
    { scenario: "newer minor of the same entity", prev: pin("1.1.0"), next: pin("1.3.0"), bump: "MINOR" },
    { scenario: "newer patch of the same entity", prev: pin("1.1.0"), next: pin("1.1.2"), bump: "MINOR" },
    { scenario: "older minor of the same entity", prev: pin("1.3.0"), next: pin("1.1.0"), bump: "MAJOR", reason: /moved back from Order v1\.3\.0 to v1\.1\.0/ },
    { scenario: "older patch of the same entity", prev: pin("1.1.2"), next: pin("1.1.0"), bump: "MAJOR", reason: /moved back/ },
    { scenario: "new major of the same entity", prev: pin("1.3.0"), next: pin("2.0.0"), bump: "MAJOR", reason: /new major/ },
    { scenario: "another entity", prev: pin("1.0.0"), next: pin("1.0.0", "invoice"), bump: "MAJOR", reason: /instead of Order/ },
    { scenario: "pin removed", prev: pin("1.0.0"), next: null, bump: "MAJOR", reason: /removed/ },
  ])("$scenario → $bump", ({ prev, next, bump, reason }) => {
    const decision = bumpOf(prev, next);
    expect(decision.bump).toBe(bump);
    if (reason) expect(decision.reasons.join("\n")).toMatch(reason);
  });

  it("treats a trait's headers pin moved back within its major as MAJOR too", () => {
    const major: string[] = [];
    const minor: string[] = [];
    const headers = (label: string) => ({ entityId: "ce", entityName: "CloudEventsHeaders", entityVersionId: `ce@${label}`, major: 1, label });
    compareTraitHeaders("CloudEvents", headers("1.2.0"), headers("1.0.0"), major, minor);
    expect(decide(major, minor)).toEqual({ bump: "MAJOR", reasons: ["Trait CloudEvents: headers pin moved back from CloudEventsHeaders v1.2.0 to v1.0.0 (an older version may lack what consumers read)"] });
  });

  // G4: the same message's payload, compared with the previous release under the event's mode (the payload check itself is in payload-compatibility.test.ts).
  it("G4: a payload that breaks compatibility under an enforced mode is refused below MAJOR, and a MAJOR accepts it", () => {
    const record = (fields: unknown[]) => ({ type: "record", name: "OrderCreated", fields });
    const message = (payload: unknown) => ({ id: "OrderCreated", name: "OrderCreated", productSlug: "shop", traitRefs: [], payloads: [{ format: "avro", schema: payload }] });
    const releaseSpec = { messages: [message(record([{ name: "id", type: "string" }]))], traits: [] };
    const draftSpec = { messages: [message(record([{ name: "id", type: "string" }, { name: "total", type: "long" }]))], traits: [] };
    const entries = payloadCompatibility({ current: draftSpec, previous: { sequence: 1, label: "1.0.0", resolvedSpec: releaseSpec }, mode: "BACKWARD" });
    expect(blockingPayloadEntries(entries)).toHaveLength(1);
    expect(payloadRefusalMessage(blockingPayloadEntries(entries)[0]!)).toContain("Publish as a MAJOR version");
    // The same change under no mode is advisory: nothing is refused.
    expect(blockingPayloadEntries(payloadCompatibility({ current: draftSpec, previous: { sequence: 1, label: "1.0.0", resolvedSpec: releaseSpec }, mode: null }))).toEqual([]);
  });

  // Gaps closed by later phases (ids from the gap report).
  it("G9: a payload entity's new MAJOR reaches every event whose current release pins an older version", async () => {
    // The finder the release notification uses (DEPENDENCY_OUTDATED + schema.dependency.outdated), over a minimal in-memory store.
    const versions = [{ id: "addr@1", major: 1, minor: 2, patch: 0 }];
    const db = {
      entityVersion: { findMany: async () => versions },
      eventSpecVersion: {
        findMany: async () => [{ id: "ev@3", eventSpecId: "orders", publishedById: "ada", eventSpec: { id: "orders", name: "OrderCreated", tenantId: "t1", latestVersionId: "ev@3" } }],
      },
      trait: { findMany: async () => [] },
      schemaReference: { findMany: async () => [{ fromKind: "EVENT_SPEC_VERSION", fromId: "ev@3", role: "PAYLOAD", toId: "addr@1" }] },
    } as unknown as Parameters<typeof findPinnedDependents>[0];
    expect(await findPinnedDependents(db, { kind: "ENTITY", id: "addr", tenantId: "t1" }, { excludeVersionId: "addr@2" })).toEqual([
      { kind: "EVENT", id: "orders", name: "OrderCreated", ownerId: "ada", role: "PAYLOAD", pinnedVersion: "1.2.0", pinnedVersionId: "addr@1" },
    ]);
  });
});
