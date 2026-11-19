import { describe, expect, it } from "vitest";
import { fieldListHref, parseFieldListQuery } from "@/lib/field-dictionary/list-query";

describe("the field list query in the URL", () => {
  it("reads the defaults when nothing is given", () => {
    expect(parseFieldListQuery({})).toEqual({ q: "", page: 1, pageSize: 25 });
    expect(parseFieldListQuery()).toEqual({ q: "", page: 1, pageSize: 25 });
  });

  it("trims and cuts the search text, and takes the first value of a repeated parameter", () => {
    expect(parseFieldListQuery({ q: ["  mail  ", "other"] }).q).toBe("mail");
    expect(parseFieldListQuery({ q: "x".repeat(500) }).q).toHaveLength(200);
  });

  it("falls back to the defaults for an unusable page or page size", () => {
    expect(parseFieldListQuery({ page: "0", pageSize: "7" })).toEqual({ q: "", page: 1, pageSize: 25 });
    expect(parseFieldListQuery({ page: "abc", pageSize: "-5" })).toEqual({ q: "", page: 1, pageSize: 25 });
    expect(parseFieldListQuery({ page: "3", pageSize: "100" })).toEqual({ q: "", page: 3, pageSize: 100 });
  });

  it("writes only the non-default parts of the query into the address", () => {
    expect(fieldListHref("/admin/tenant/dictionaries", { q: "", page: 1, pageSize: 25 })).toBe("/admin/tenant/dictionaries");
    expect(fieldListHref("/admin/tenant/dictionaries", { q: "e mail", page: 2, pageSize: 50 })).toBe(
      "/admin/tenant/dictionaries?q=e+mail&page=2&pageSize=50",
    );
  });

  it("round-trips: the address a state writes reads back as the same state", () => {
    const state = { q: "amount", page: 4, pageSize: 10 };
    const href = fieldListHref("/p", state);
    expect(parseFieldListQuery(Object.fromEntries(new URL(href, "http://x").searchParams))).toEqual(state);
  });
});
