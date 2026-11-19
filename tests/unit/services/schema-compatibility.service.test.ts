import { describe, expect, it, vi } from "vitest";
import { evaluateSchemaVersionCompatibility, domainCompatibilityMode } from "@/services/schema-compatibility.service";
import { previousInGroup, schemaVersionBundle } from "@/lib/compatibility/schema-versions";
import type { SchemaVersion } from "@/types/schema-version";

const record = (fields: unknown[]) => JSON.stringify({ type: "record", name: "Account", fields });
const version = (n: number, entityVersion: number, fields: unknown[], status: SchemaVersion["status"] = "published"): SchemaVersion => ({
  version: n, status, entityVersion, generatedAt: "now", output: record(fields),
  files: [{ path: "Account.avsc", content: record(fields), target: "avro", entityId: "e1" }], primaryFile: "Account.avsc",
});
const db = (policyTemplate: unknown, majors: Record<number, number>) => ({
  entity: { findUnique: vi.fn(async () => ({ domain: { policyTemplate } })) },
  entityVersion: { findMany: vi.fn(async () => Object.entries(majors).map(([sequence, major]) => ({ sequence: Number(sequence), major }))) },
}) as unknown as Parameters<typeof evaluateSchemaVersionCompatibility>[0];

const id = [{ name: "id", type: "string" }];
const required = [...id, { name: "age", type: "int" }];

describe("compatibility groups", () => {
  it("compares only earlier published versions of the same entity MAJOR, newest first", () => {
    const versions = [version(1, 1, id), version(2, 2, id), version(3, 3, id, "draft"), version(4, 4, id)];
    const majors = new Map([[1, 1], [2, 1], [3, 1], [4, 2]]);
    expect(previousInGroup(versions[2], versions, majors).previous.map((v) => v.version)).toEqual([2, 1]);
    expect(previousInGroup({ ...version(5, 4, id), version: 5 }, versions, majors)).toMatchObject({ group: 2, previous: [{ version: 4 }] });
  });
  it("puts versions with an unknown MAJOR in every group", () => {
    const versions = [version(1, 9, id), version(2, 2, id)];
    expect(previousInGroup(version(3, 2, id, "draft"), versions, new Map([[2, 1]])).previous.map((v) => v.version)).toEqual([2, 1]);
  });
  it("skips legacy bundled output", () => {
    expect(schemaVersionBundle({ ...version(1, 1, id), files: undefined, output: "===== a =====\n{}" }, "e1")).toBeNull();
  });
});

describe("evaluateSchemaVersionCompatibility", () => {
  const versions = [version(1, 1, id), version(2, 2, required, "draft")];
  it("enforces the domain mode", async () => {
    const report = await evaluateSchemaVersionCompatibility(db({ compatibility: "BACKWARD" }, { 1: 1, 2: 1 }), { entityId: "e1", target: "avro", candidate: versions[1], versions });
    expect(report).toMatchObject({ mode: "BACKWARD", enforced: true, compatible: false, checkedAgainst: [1], group: 1 });
  });
  it("is advisory without a domain mode", async () => {
    const report = await evaluateSchemaVersionCompatibility(db({}, { 1: 1, 2: 1 }), { entityId: "e1", target: "avro", candidate: versions[1], versions });
    expect(report).toMatchObject({ mode: "BACKWARD", enforced: false, compatible: false });
  });
  it("starts a new group at a new MAJOR, and ignores targets without rules", async () => {
    const report = await evaluateSchemaVersionCompatibility(db({ compatibility: "FULL_TRANSITIVE" }, { 1: 1, 2: 2 }), { entityId: "e1", target: "avro", candidate: versions[1], versions });
    expect(report).toMatchObject({ compatible: true, checkedAgainst: [] });
    expect(await evaluateSchemaVersionCompatibility(db({}, {}), { entityId: "e1", target: "bigquery", candidate: versions[1], versions })).toBeNull();
  });
  it("reads a malformed policy as advisory", () => {
    expect(domainCompatibilityMode({ compatibility: "SOMETIMES" })).toBeNull();
    expect(domainCompatibilityMode(null)).toBeNull();
  });
});
