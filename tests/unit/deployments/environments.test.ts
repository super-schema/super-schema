import { describe, expect, it } from "vitest";
import { isProductionEnvironment, productionEnvironments, snapshotInProductionMessage } from "@/lib/deployments/environments";

describe("production environments", () => {
  it("follows the tenant's mark, else the name", () => {
    expect(isProductionEnvironment("production", undefined)).toBe(true);
    expect(isProductionEnvironment("PROD", {})).toBe(true);
    expect(isProductionEnvironment("staging", {})).toBe(false);
    expect(isProductionEnvironment("live", { live: { production: true } })).toBe(true);
    expect(isProductionEnvironment("production", { production: { production: false } })).toBe(false);
    expect(productionEnvironments(["development", "qa", "staging", "production"], {})).toEqual(["production"]);
  });
  it("explains a snapshot refusal and where it may go instead", () => {
    expect(snapshotInProductionMessage("1.2.0_snapshot", "production")).toMatch(/v1\.2\.0_snapshot is a snapshot, and production is a production environment: only released versions go to production/);
  });
});
