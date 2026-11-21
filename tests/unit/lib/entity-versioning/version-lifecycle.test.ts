import { describe, expect, it } from "vitest";
import { deprecatedPinNotice, entitySunset, readVersionDeprecations, sunsetText } from "@/lib/entity-versioning/version-lifecycle";

describe("version and entity deprecation notices", () => {
  const metadata = { versionDeprecations: { "1.0.0": { deprecatedAt: "2026-11-01T00:00:00Z", sunset: "2027-01-31", reason: "Use 2.x" }, bad: 7, "1.1.0": { deprecatedAt: "x", sunset: "soon" } } };
  it("reads valid entries and drops malformed parts", () => {
    expect(readVersionDeprecations(metadata)).toEqual({ "1.0.0": { deprecatedAt: "2026-11-01T00:00:00Z", sunset: "2027-01-31", reason: "Use 2.x" }, "1.1.0": { deprecatedAt: "x" } });
    expect(readVersionDeprecations(null)).toEqual({});
    expect(entitySunset({ deprecation: { deprecated: true, sunset: "2027-02-01" } })).toBe("2027-02-01");
  });
  it("says whether a sunset has passed", () => {
    expect(sunsetText("2027-01-31", "2026-11-21")).toBe("sunset 2027-01-31");
    expect(sunsetText("2026-10-01", "2026-11-21")).toBe("its sunset date 2026-10-01 has passed");
  });
  it("names a pinned deprecated version, a deprecated or retired entity, and nothing otherwise", () => {
    expect(deprecatedPinNotice({ entityName: "Address", version: "1.0.0", status: "ACTIVE", metadata }, "2026-11-21")).toBe("Address v1.0.0 is deprecated (sunset 2027-01-31): Use 2.x. Pin a newer version.");
    expect(deprecatedPinNotice({ entityName: "Address", version: "1.2.0", status: "ACTIVE", metadata }, "2026-11-21")).toBeNull();
    expect(deprecatedPinNotice({ entityName: "Address", version: "1.2.0", status: "DEPRECATED", metadata: { deprecation: { sunset: "2026-01-01" } } }, "2026-11-21")).toMatch(/Address is deprecated \(its sunset date 2026-01-01 has passed\)/);
    expect(deprecatedPinNotice({ entityName: "Address", version: "1.2.0", status: "RETIRED", metadata: {} }, "2026-11-21")).toMatch(/is retired/);
  });
});
