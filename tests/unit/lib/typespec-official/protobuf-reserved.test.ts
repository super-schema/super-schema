/**
 * A field number or name an earlier version used stays reserved in the generated Protobuf message, so nothing can reuse it
 * (closure member `protobufReserved`, from the versions' frozen field snapshots).
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import type { PrismaEntityInput, PrismaFieldInput } from "@/lib/compiler/compiler.service";
import { protobufReserved, retiredNumberHolder, numberNewFields } from "@/lib/entity-versioning/field-numbers";

vi.mock("server-only", () => ({}));

let closureEmit: typeof import("@/lib/typespec-official/closure-emit");
let injectProtobufReserved: typeof import("@/lib/typespec-official/emitter.service").injectProtobufReserved;
beforeAll(async () => {
  closureEmit = await import("@/lib/typespec-official/closure-emit");
  ({ injectProtobufReserved } = await import("@/lib/typespec-official/emitter.service"));
});

const entity: PrismaEntityInput = {
  id: "e1", name: "Account", description: "", status: "DRAFT", version: 1, domainId: "d1", metadata: {},
  domain: { id: "d1", name: "Sales", slug: "sales" },
};
const field = (name: string, fieldNumber: number, sortOrder: number): PrismaFieldInput => ({
  id: `f-${name}`, name, type: "string", precision: null, scale: null, nullable: false, isKey: false, fieldNumber,
  description: "", classification: null, aliases: [], decorators: {}, sortOrder,
});

describe("protobufReserved", () => {
  const v1 = { major: 1, minor: 0, patch: 0, fieldSnapshot: [{ id: "f-id", name: "id", fieldNumber: 1 }, { id: "f-phone", name: "phone", fieldNumber: 2 }, { id: "f-email", name: "email", fieldNumber: 3 }] };
  it("reserves numbers and names earlier versions used that no current field holds", () => {
    expect(protobufReserved([v1], [{ name: "id", fieldNumber: 1 }, { name: "mail", fieldNumber: 3 }])).toEqual({ numbers: [2], names: ["email", "phone"] });
  });
  it("names who held a number, but lets the same field keep it after a rename or re-add it", () => {
    expect(retiredNumberHolder([v1], 2, { name: "mobile" })).toEqual({ fieldName: "phone", version: "1.0.0" });
    expect(retiredNumberHolder([v1], 3, { id: "f-email", name: "mail" })).toBeNull();
    expect(retiredNumberHolder([v1], 2, { name: "phone" })).toBeNull();
    expect(retiredNumberHolder([v1], 9, { name: "x" })).toBeNull();
  });
  it("numbers a new batch past the highest stated number, skipping 19000-19999", () => {
    expect(numberNewFields([{ fieldNumber: null }, { fieldNumber: 5 }, {}]).map((f) => f.fieldNumber)).toEqual([6, 5, 7]);
    expect(numberNewFields([{ fieldNumber: 18999 }, { fieldNumber: null }]).map((f) => f.fieldNumber)).toEqual([18999, 20000]);
  });
});

describe("Protobuf emission declares reserved numbers and names (real @typespec/protobuf)", () => {
  it("puts @reserve on the model only when something is reserved", () => {
    const src = "namespace S;\n\nmodel Account {\n  id: string;\n}\n";
    expect(injectProtobufReserved(src, "Account", { numbers: [2], names: ["phone"] })).toBe('namespace S;\n\n@reserve(2, "phone")\nmodel Account {\n  id: string;\n}\n');
    expect(injectProtobufReserved(src, "Account", { numbers: [], names: [] })).toBe(src);
    expect(injectProtobufReserved(src, "Account", undefined)).toBe(src);
  });

  it("emits `reserved` for a deleted field's number and name", async () => {
    const closure = closureEmit.standaloneClosure(entity, [field("id", 1, 0), field("email", 3, 1)]);
    closure.entities[0].protobufReserved = { numbers: [2], names: ["phone"] };
    const emitted = await closureEmit.emitClosure(closure, "protobuf");
    if (!emitted.success) throw new Error(JSON.stringify(emitted.error));
    const proto = emitted.data.files.map((f) => f.content).join("\n");
    expect(proto).toMatch(/reserved 2;/);
    expect(proto).toMatch(/reserved "phone";/);
    expect(proto).toContain("string email = 3;");
  }, 120_000);
});
