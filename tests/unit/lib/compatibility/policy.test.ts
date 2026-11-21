import { describe, expect, it } from "vitest";
import { describeCompatibility, majorApprovalRequired, resolveCompatibility } from "@/lib/compatibility/policy";

describe("effective compatibility policy", () => {
  it("takes the most specific level that sets a mode", () => {
    const levels = { entityMetadata: { compatibility: "FULL" }, productMode: "FORWARD", domainPolicy: { compatibility: "BACKWARD" }, tenantPolicy: { compatibility: "NONE" } };
    expect(resolveCompatibility(levels)).toEqual({ mode: "FULL", source: "entity" });
    expect(resolveCompatibility({ ...levels, entityMetadata: {} })).toEqual({ mode: "FORWARD", source: "product" });
    expect(resolveCompatibility({ ...levels, entityMetadata: null, productMode: null })).toEqual({ mode: "BACKWARD", source: "domain" });
    expect(resolveCompatibility({ tenantPolicy: { compatibility: "NONE" } })).toEqual({ mode: "NONE", source: "tenant" });
    expect(resolveCompatibility({ eventMode: "FULL_TRANSITIVE", domainPolicy: { compatibility: "BACKWARD" } })).toEqual({ mode: "FULL_TRANSITIVE", source: "event" });
  });
  it("reads malformed values as unset and is advisory when nothing is set", () => {
    expect(resolveCompatibility({ entityMetadata: { compatibility: "STRICT" }, productMode: 7, domainPolicy: "x", tenantPolicy: [] })).toEqual({ mode: null, source: null });
    expect(describeCompatibility({ mode: null, source: null })).toMatch(/advisory/);
    expect(describeCompatibility({ mode: "FULL", source: "domain" })).toBe("FULL (from the domain)");
  });
  it("lets the domain override the tenant's MAJOR approval setting", () => {
    expect(majorApprovalRequired({ tenantPolicy: { requireMajorApproval: true } })).toBe(true);
    expect(majorApprovalRequired({ domainPolicy: { requireMajorApproval: false }, tenantPolicy: { requireMajorApproval: true } })).toBe(false);
    expect(majorApprovalRequired({ domainPolicy: { requireMajorApproval: true } })).toBe(true);
    expect(majorApprovalRequired({})).toBe(false);
  });
});
