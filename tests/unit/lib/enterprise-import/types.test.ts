import { describe, expect, it } from "vitest";

import { describeMappedType, mapSourceType, sameMappedType, typeWidth } from "@/lib/enterprise-import/types";

describe("mapSourceType (spec §6)", () => {
  it.each([
    ["Variable characters (50)", { type: "string", maxLength: 50, known: true }],
    ["Characters (8)", { type: "string", maxLength: 8, known: true }],
    ["Varchar(120)", { type: "string", maxLength: 120, known: true }],
    ["Char(3)", { type: "string", maxLength: 3, known: true }],
    ["Text", { type: "string", known: true }],
    ["String", { type: "string", known: true }],
    ["Number", { type: "numeric", known: true }],
    ["Number (9)", { type: "integer", known: true }],
    ["Integer", { type: "integer", known: true }],
    ["Int", { type: "integer", known: true }],
    ["Number (25)", { type: "decimal", precision: 25, scale: 0, known: true }],
    ["Number (10,2)", { type: "decimal", precision: 10, scale: 2, known: true }],
    ["Decimal (12, 4)", { type: "decimal", precision: 12, scale: 4, known: true }],
    ["Numeric(5,0)", { type: "decimal", precision: 5, scale: 0, known: true }],
    ["Money", { type: "decimal", precision: 19, scale: 4, known: true }],
    ["Currency", { type: "decimal", precision: 19, scale: 4, known: true }],
    ["Date", { type: "plainDate", known: true }],
    ["Date & Time", { type: "utcDateTime", known: true }],
    ["Timestamp", { type: "utcDateTime", known: true }],
    ["DateTime", { type: "utcDateTime", known: true }],
    ["Time", { type: "plainTime", known: true }],
    ["Boolean", { type: "boolean", known: true }],
    ["Bit", { type: "boolean", known: true }],
    ["Variable binary", { type: "bytes", known: true }],
    ["Binary", { type: "bytes", known: true }],
    ["Blob", { type: "bytes", known: true }],
  ])("maps %j", (raw, expected) => {
    expect(mapSourceType(raw)).toEqual(expected);
  });

  it("maps a limit the field dictionary cannot hold to string, unknown (never to a type the dictionary would refuse)", () => {
    // scale above precision, a zero precision, a precision above the dictionary's 1000, a length above its 10 000 000
    expect(mapSourceType("Decimal (2,5)")).toEqual({ type: "string", known: false });
    expect(mapSourceType("Number (0,0)")).toEqual({ type: "string", known: false });
    expect(mapSourceType("Number (1500,2)")).toEqual({ type: "string", known: false });
    expect(mapSourceType("Number (1500)")).toEqual({ type: "string", known: false });
    expect(mapSourceType("Variable characters (20000000)")).toEqual({ type: "string", known: false });
    // the edges still map
    expect(mapSourceType("Number (1000,1000)")).toEqual({ type: "decimal", precision: 1000, scale: 1000, known: true });
    expect(mapSourceType("Number (1000)")).toEqual({ type: "decimal", precision: 1000, scale: 0, known: true });
    expect(mapSourceType("Variable characters (10000000)")).toEqual({ type: "string", maxLength: 10_000_000, known: true });
  });

  it("ignores case, surrounding and inner whitespace", () => {
    expect(mapSourceType("  VARCHAR ( 50 ) ")).toEqual({ type: "string", maxLength: 50, known: true });
    expect(mapSourceType("date   &   time")).toEqual({ type: "utcDateTime", known: true });
  });

  it("maps anything else, and an empty type, to string with known=false (no row is lost)", () => {
    expect(mapSourceType("Geometry")).toEqual({ type: "string", known: false });
    expect(mapSourceType("Decimal")).toEqual({ type: "string", known: false });
    expect(mapSourceType("")).toEqual({ type: "string", known: false });
    expect(mapSourceType(undefined)).toEqual({ type: "string", known: false });
  });

  it("describes and compares mapped types", () => {
    expect(describeMappedType(mapSourceType("Varchar(20)"))).toBe("string(20)");
    expect(describeMappedType(mapSourceType("Number (10,2)"))).toBe("decimal(10,2)");
    expect(describeMappedType(mapSourceType("Date"))).toBe("plainDate");
    expect(sameMappedType(mapSourceType("Varchar(20)"), mapSourceType("char(20)"))).toBe(true);
    expect(sameMappedType(mapSourceType("Varchar(20)"), mapSourceType("Varchar(21)"))).toBe(false);
  });

  it("orders widths: an unbounded string is the widest, then the length or precision", () => {
    expect(typeWidth(mapSourceType("Text"))).toBeGreaterThan(typeWidth(mapSourceType("Varchar(500)")));
    expect(typeWidth(mapSourceType("Varchar(500)"))).toBeGreaterThan(typeWidth(mapSourceType("Varchar(20)")));
    expect(typeWidth(mapSourceType("Number (10,2)"))).toBe(10);
  });
});
