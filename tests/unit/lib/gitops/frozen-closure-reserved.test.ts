import { describe, expect, it } from "vitest";
import { frozenClosure } from "@/lib/gitops/render";
import type { CanonicalDocument } from "@/lib/gitops/contracts";

// In Git storage too, a field number or name an earlier version used is reserved for the Protobuf target.
const field = (name: string, fieldNumber: number) => ({ id: `f-${name}`, name, type: "string", precision: null, scale: null, nullable: true, isKey: false, fieldNumber, description: "", classification: null, aliases: [], decorators: {}, sortOrder: fieldNumber });
const entity = (version: string, fields: unknown[]): CanonicalDocument =>
  ({ kind: "Entity", id: "acct", version, stage: "RELEASED", scope: { tenantId: "t", domainId: "d", productId: "p" }, owners: [], spec: { record: { id: "acct", name: "Account", slug: "account", status: "ACTIVE", metadata: {} }, children: { fields } }, references: [] }) as unknown as CanonicalDocument;

describe("frozenClosure: Protobuf reserved numbers from the canonical history", () => {
  const v1 = entity("1.0.0", [field("id", 1), field("phone", 2)]);
  const v2 = entity("2.0.0", [field("id", 1), field("email", 3)]);
  const v3 = entity("3.0.0", [field("id", 1)]);
  it("reserves what versions up to the one used held and it no longer does", () => {
    expect(frozenClosure(v2, [v1, v2, v3]).entities[0].protobufReserved).toEqual({ numbers: [2], names: ["phone"] });
    expect(frozenClosure(v3, [v1, v2, v3]).entities[0].protobufReserved).toEqual({ numbers: [2, 3], names: ["email", "phone"] });
  });
  it("reserves nothing for a first version", () => {
    expect(frozenClosure(v1, [v1, v2, v3]).entities[0].protobufReserved).toBeUndefined();
  });
});
