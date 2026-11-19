import { describe, expect, it } from "vitest";

import { ATTRIBUTE_COLUMNS, ENTITY_COLUMNS, detectRole, headerKey, isFlagValue, matchColumns, roleOfName } from "@/lib/enterprise-import/headers";

describe("headers", () => {
  it("ignores case, spaces, underscores and punctuation", () => {
    expect(headerKey("Data Type")).toBe("datatype");
    expect(headerKey("data_type")).toBe("datatype");
    expect(headerKey(" DATA-TYPE ")).toBe("datatype");
    expect(headerKey("Primary Identifier?")).toBe("primaryidentifier");
  });

  it("matches the synonyms of every attributes column", () => {
    const headers = ["Entity", "Column", "Type", "PK", "Foreign Key", "Required", "Domain", "Role", "Definition"];
    const { columns, ignored } = matchColumns(headers, ATTRIBUTE_COLUMNS);
    expect(columns).toEqual({ entity: 0, attribute: 1, dataType: 2, primary: 3, foreign: 4, mandatory: 5, domain: 6, role: 7, comment: 8 });
    expect(ignored).toEqual([]);
  });

  it("reports unmatched headers as ignored, and never claims one column twice", () => {
    const { columns, ignored } = matchColumns(["Entity Name", "Area", "Notes", "Comment", "Description"], ENTITY_COLUMNS);
    expect(columns).toEqual({ name: 0, domain: 1, comment: 3 });
    expect(ignored).toEqual(["Notes", "Description"]);
  });

  it("detects the role of a table from its headers", () => {
    expect(detectRole(["Entity", "Attribute", "Data Type", "Mandatory"])).toBe("attributes");
    expect(detectRole(["Attribute", "Type"])).toBe("attributes");
    expect(detectRole(["Entity", "Data Type"])).toBe("attributes");
    expect(detectRole(["Name", "Domain", "Comment"])).toBe("entities");
    expect(detectRole(["Entity", "Domain", "Comment"])).toBe("entities");
    expect(detectRole(["Foo", "Bar"])).toBeNull();
  });

  it("names sheets by their synonyms, case and space insensitive", () => {
    expect(roleOfName("Entities")).toBe("entities");
    expect(roleOfName("  TABLES ")).toBe("entities");
    expect(roleOfName("Attribute Sheet")).toBeNull();
    expect(roleOfName("columns")).toBe("attributes");
    expect(roleOfName("Fields")).toBe("attributes");
  });

  it("reads the flag values the spec lists, and nothing else", () => {
    for (const value of ["X", "y", "YES", "True", "1", " x "]) expect(isFlagValue(value)).toBe(true);
    for (const value of ["", "no", "0", "false", "n", "xx"]) expect(isFlagValue(value)).toBe(false);
  });
});
