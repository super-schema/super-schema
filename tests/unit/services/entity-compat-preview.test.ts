/**
 * The format-native check of an entity's draft before it is published (gap report G3), with the real emitters: the draft's JSON Schema
 * and Avro against the published schema versions of the latest release's MAJOR, and how the verdict moves the suggested bump.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaEntityInput, PrismaFieldInput } from "@/lib/compiler/compiler.service";
import { analyzePublish, planPublish, type PublishState } from "@/lib/entity-versioning/publish-plan";
import type { CompatibilityReport } from "@/lib/compatibility";
import type { FieldSnapshot } from "@/services/version-history/version.types";

vi.mock("server-only", () => ({}));

let checkDraftCompatibility: typeof import("@/services/entity-compat-preview.service").checkDraftCompatibility;
let closureEmit: typeof import("@/lib/typespec-official/closure-emit");
let generation: typeof import("@/lib/emission/closure-generation");
beforeAll(async () => {
  ({ checkDraftCompatibility } = await import("@/services/entity-compat-preview.service"));
  closureEmit = await import("@/lib/typespec-official/closure-emit");
  generation = await import("@/lib/emission/closure-generation");
});

const entity: PrismaEntityInput = {
  id: "e1", name: "Account", description: "", status: "ACTIVE", version: 1, domainId: "d1", metadata: {},
  domain: { id: "d1", name: "Sales", slug: "sales" },
};
const field = (name: string, nullable: boolean, sortOrder: number): PrismaFieldInput => ({
  id: `f-${name}`, name, type: "string", precision: null, scale: null, nullable, isKey: false, fieldNumber: sortOrder + 1,
  description: "", classification: null, aliases: [], decorators: {}, sortOrder,
});
const db = { entityVersion: { findMany: vi.fn(async () => [{ sequence: 1, major: 1 }]) } };

/** Metadata with one published schema version of `target`, generated from `fields` as entity version sequence 1 (major 1). */
async function publishedMetadata(target: "json-schema" | "avro", fields: PrismaFieldInput[]) {
  const emitted = await generation.emitClosureTarget(closureEmit.standaloneClosure(entity, fields), target);
  return { schemaVersions: { [target]: [{ version: 1, status: "published", entityVersion: 1, output: emitted.output, generatedAt: "", files: emitted.files, primaryFile: emitted.primaryFile }] } };
}

describe("checkDraftCompatibility (real emitters)", () => {
  it("finds an added optional property incompatible for JSON Schema under BACKWARD (open content model) and enforces a set mode", async () => {
    const metadata = await publishedMetadata("json-schema", [field("id", false, 0)]);
    const draft = closureEmit.standaloneClosure(entity, [field("id", false, 0), field("email", true, 1)]);
    const result = await checkDraftCompatibility(db as never, { entityId: "e1", versions: metadata.schemaVersions as never, closure: draft, latestRelease: { major: 1, sequence: 1 }, policy: { mode: "BACKWARD", source: "domain" } });
    expect(result.targets).toEqual(["json-schema"]);
    expect(result.reports["json-schema"]).toMatchObject({ mode: "BACKWARD", enforced: true, compatible: false, checkedAgainst: [1], group: 1 });
  }, 120_000);

  it("accepts the same change for Avro (nullable with a null default) and is advisory without a mode", async () => {
    const metadata = await publishedMetadata("avro", [field("id", false, 0)]);
    const draft = closureEmit.standaloneClosure(entity, [field("id", false, 0), field("email", true, 1)]);
    const result = await checkDraftCompatibility(db as never, { entityId: "e1", versions: metadata.schemaVersions as never, closure: draft, latestRelease: { major: 1, sequence: 1 }, policy: { mode: null, source: null } });
    expect(result.reports.avro).toMatchObject({ mode: "BACKWARD", enforced: false, compatible: true });
  }, 120_000);

  it("checks nothing before a first release or for a target without a published version", async () => {
    const draft = closureEmit.standaloneClosure(entity, [field("id", false, 0)]);
    const metadata = { schemaVersions: { avro: [{ version: 1, status: "draft", entityVersion: 1, output: "{}", generatedAt: "" }] } };
    expect((await checkDraftCompatibility(db as never, { entityId: "e1", versions: metadata.schemaVersions as never, closure: draft, latestRelease: { major: 1, sequence: 1 }, policy: { mode: "FULL", source: "tenant" } })).reports).toEqual({});
    expect((await checkDraftCompatibility(db as never, { entityId: "e1", versions: metadata.schemaVersions as never, closure: draft, latestRelease: null, policy: { mode: "FULL", source: "tenant" } })).reports).toEqual({});
  });
});

describe("the verdict in the publish plan", () => {
  const snap = (name: string, nullable: boolean, sortOrder: number): FieldSnapshot => ({ ...field(name, nullable, sortOrder), decorators: {} });
  const base: PublishState = {
    entity: { id: "e1", name: "Account", status: "ACTIVE", version: 1, hasUnpublishedChanges: true, typespecSource: null },
    latestRelease: { id: "v1", major: 1, minor: 0, patch: 0, sequence: 1, fieldSnapshot: [snap("id", false, 0)] },
    openSnapshot: null,
    currentFields: [snap("id", false, 0), snap("email", true, 1)],
    references: [],
  };
  const report = (enforced: boolean): CompatibilityReport => ({
    mode: "BACKWARD", enforced, compatible: false, checkedAgainst: [1], group: 1, checkedAt: "now",
    findings: [{ path: "$.email", message: "Property email is declared by the new schema but not by the previous version", severity: "breaking", against: 1, direction: "backward" }],
  });

  it("raises MINOR to MAJOR under an enforced mode, says why, and refuses a lower bump", () => {
    const analysis = analyzePublish({ ...base, policy: { mode: "BACKWARD", source: "domain" }, formatCompatibility: { "json-schema": report(true) } });
    expect(analysis.suggestedBump).toBe("MAJOR");
    expect(analysis.reasons.join("\n")).toMatch(/json-schema: incompatible under BACKWARD with published schema version 1 — \$\.email/);
    expect(planPublish({ ...base, policy: { mode: "BACKWARD", source: "domain" }, formatCompatibility: { "json-schema": report(true) } }, "MINOR")).toMatchObject({ success: false, error: { code: "BUMP_TOO_LOW" } });
  });

  it("keeps the field-rule bump and warns when the check is advisory", () => {
    const analysis = analyzePublish({ ...base, formatCompatibility: { "json-schema": report(false) } });
    expect(analysis.suggestedBump).toBe("MINOR");
    expect(analysis.warnings).toEqual([expect.objectContaining({ kind: "INCOMPATIBLE_FORMAT", target: "json-schema", message: expect.stringMatching(/No compatibility mode is set/) })]);
  });

  it("returns the field-level diff and the policy for the dialog", () => {
    const analysis = analyzePublish({ ...base, policy: { mode: "FULL", source: "tenant" } });
    expect(analysis.diff?.fields.find((f) => f.fieldName === "email")?.changeType).toBe("added");
    expect(analysis.policy).toEqual({ mode: "FULL", source: "tenant" });
  });
});
