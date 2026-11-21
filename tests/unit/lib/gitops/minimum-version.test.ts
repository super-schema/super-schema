import { describe, expect, it } from "vitest";
import { minimumVersion } from "@/lib/gitops/versioning";
import type { CanonicalDocument } from "@/lib/gitops/contracts";

// A GitOps change gets the same minimum bump as the same change published from the UI.
const field = (name: string, extra: Record<string, unknown> = {}) => ({ id: `f-${name}`, name, type: "string", precision: null, scale: null, nullable: true, isKey: false, fieldNumber: 1, description: "", classification: null, aliases: [], decorators: {}, sortOrder: 0, ...extra });
const doc = (over: { fields?: unknown[]; record?: Record<string, unknown>; references?: unknown[] } = {}): CanonicalDocument =>
  ({
    kind: "Entity", id: "e1", version: "1.2.0", scope: {}, owners: [],
    spec: { record: { name: "Account", ...(over.record ?? {}) }, children: { fields: over.fields ?? [field("id")] } },
    references: over.references ?? [{ kind: "Entity", id: "addr", version: "1.0.0", role: "FIELD" }],
  }) as unknown as CanonicalDocument;

describe("minimumVersion (GitOps) follows the publish rules", () => {
  it("no change is a patch; a description edit too", () => {
    expect(minimumVersion(doc(), doc())).toBe("1.2.1_snapshot");
    expect(minimumVersion(doc(), doc({ fields: [field("id", { description: "x" })] }))).toBe("1.2.1_snapshot");
  });
  it("an added optional field is MINOR, a removed one MAJOR", () => {
    expect(minimumVersion(doc(), doc({ fields: [field("id"), field("email")] }))).toBe("1.3.0_snapshot");
    expect(minimumVersion(doc({ fields: [field("id"), field("email")] }), doc())).toBe("2.0.0_snapshot");
  });
  it("a reference pinned at another version is MINOR; another target or role is MAJOR", () => {
    expect(minimumVersion(doc(), doc({ references: [{ kind: "Entity", id: "addr", version: "1.1.0", role: "FIELD" }] }))).toBe("1.3.0_snapshot");
    expect(minimumVersion(doc(), doc({ references: [{ kind: "Entity", id: "addr2", version: "1.0.0", role: "FIELD" }] }))).toBe("2.0.0_snapshot");
  });
  it("renaming the entity is MAJOR; other record changes are MINOR", () => {
    expect(minimumVersion(doc(), doc({ record: { name: "Customer" } }))).toBe("2.0.0_snapshot");
    expect(minimumVersion(doc(), doc({ record: { status: "DEPRECATED" } }))).toBe("1.3.0_snapshot");
  });
});
