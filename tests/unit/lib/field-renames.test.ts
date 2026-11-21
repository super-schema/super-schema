import { describe, expect, it } from "vitest";
import { renamedFromOldName, renameKeepsOldName } from "@/lib/field-renames";

describe("compatible renames", () => {
  it("reads renamedFrom from the panel's path and from an applied @renamedFrom", () => {
    expect(renamedFromOldName({ typespec: { versioning: { renamedFrom: { version: "2", oldName: "email" } } } })).toBe("email");
    expect(renamedFromOldName({ versioning: { renamedFrom: { version: "2", oldName: "mail" } } })).toBe("mail");
    expect(renamedFromOldName({ versioning: { renamedFrom: { oldName: " " } } })).toBeUndefined();
  });
  it("keeps the old name through an alias or renamedFrom, never for an enum field", () => {
    expect(renameKeepsOldName({ name: "email", type: "string" }, { type: "string", aliases: ["email"], decorators: {} })).toBe(true);
    expect(renameKeepsOldName({ name: "email", type: "string" }, { type: "string", aliases: [], decorators: { versioning: { renamedFrom: { oldName: "email" } } } })).toBe(true);
    expect(renameKeepsOldName({ name: "status", type: "enum" }, { type: "enum", aliases: ["status"], decorators: {} })).toBe(false);
  });
});
