import { describe, expect, it } from "vitest";
import { phraseCount, selectCases } from "@/lib/ai/bench/subset";
import type { CreateCase, EditCase, GoldenCase } from "@/lib/ai/bench/types";

const c = (id: string, n: number): CreateCase => ({ id, kind: "create", phrases: Array.from({ length: n }, (_, i) => `p${i}`), expect: { entityName: "X", fields: [] } });
const e = (id: string, n: number): EditCase => ({ id, kind: "edit", start: { name: "X", description: null, fields: [] }, steps: Array.from({ length: n }, () => ({ phrase: "p", ops: [] })) });
const cases: GoldenCase[] = [c("c1", 3), c("c2", 3), c("c3", 3), e("e1", 2), e("e2", 2), e("e3", 2)];

describe("selectCases", () => {
  it("counts phrases of create and edit cases", () => {
    expect(phraseCount(cases)).toBe(15);
  });
  it("returns every case when the budget covers them", () => {
    expect(selectCases(cases, 15)).toEqual(cases);
    expect(selectCases(cases, 99)).toEqual(cases);
  });
  it("keeps whole cases, alternates create and edit, and skips a create case that would overflow", () => {
    const picked = selectCases(cases, 7);
    expect(picked.map((x) => x.id)).toEqual(["c1", "e1", "e2"]);
    expect(phraseCount(picked)).toBeLessThanOrEqual(7);
  });
  it("skips a case that no longer fits and keeps filling with smaller ones", () => {
    expect(selectCases(cases, 9).map((x) => x.id)).toEqual(["c1", "e1", "c2"]);
    expect(selectCases(cases, 10).map((x) => x.id)).toEqual(["c1", "e1", "c2", "e2"]);
  });
  it("always runs at least one case", () => {
    expect(selectCases(cases, 1).map((x) => x.id)).toEqual(["c1"]);
    expect(selectCases(cases, 0).map((x) => x.id)).toEqual(["c1"]);
  });
});
