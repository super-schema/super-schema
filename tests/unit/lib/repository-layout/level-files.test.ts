import { describe, it, expect } from "vitest";
import { parse } from "yaml";
import { renderLevelFile, mergeLevelFile, levelFiles, type LevelConfigs } from "@/lib/repository-layout";

const configs: LevelConfigs = {
  tenant: { name: "Acme" },
  domain: { name: "Compliance", description: "Compliance portfolio", policyTemplate: { classification: "restricted" } },
  product: { name: "OneSCM", owners: { team: "onescm", manager: "" }, tier: "TIER_1" },
  schema: { kind: "Event", codegen: { packages: { java: "com.acme.scm" } } },
};
const id = { tenant: "acme", domain: "compliance", product: "onescm", schema: "scm-case-created" };

describe("level files", () => {
  it("renders version and kind first, then declared keys, without empty values", () => {
    const text = renderLevelFile("Tenant", configs.tenant);
    expect(text.split("\n").slice(0, 3)).toEqual(["version: 1.0.0", "kind: Tenant", "name: Acme"]);
    expect(parse(text)).toEqual({ version: "1.0.0", kind: "Tenant", name: "Acme" });
    // Code generation is chosen per PR, never written to the tenant file; settings Super Schema no longer manages are not written.
    expect(parse(renderLevelFile("Tenant", { ...configs.tenant, codegen: { packagePattern: "x" }, eventAuthoring: { a: 1 } } as never))).toEqual({ version: "1.0.0", kind: "Tenant", name: "Acme" });
    expect(parse(renderLevelFile("Product", configs.product))).toEqual({ version: "1.0.0", kind: "Product", name: "OneSCM", owners: { team: "onescm" }, tier: "TIER_1" });
  });
  it("writes one file per level at its positional path", () => {
    const files = levelFiles("schemas", id, configs);
    expect(files.map((f) => f.path)).toEqual([
      "schemas/acme/acme.tenant.yaml",
      "schemas/acme/compliance/compliance.domain.yaml",
      "schemas/acme/compliance/onescm/onescm.product.yaml",
      "schemas/acme/compliance/onescm/scm-case-created/scm-case-created.yaml",
    ]);
    expect(parse(files[3].content)).toEqual({ version: "1.0.0", kind: "Event", asyncapi: { source: "authored" }, codegen: { packages: { java: "com.acme.scm" } } });
  });
  it("keeps keys it does not manage and replaces the ones it does", () => {
    const existing = "version: 1.0.0\nkind: Product\nname: Old\nownership:\n  team: onescm\ncriticalityTier: 1\nowners:\n  team: old\ntier: TIER_3\n";
    const merged = parse(mergeLevelFile(existing, renderLevelFile("Product", { name: "OneSCM", owners: { team: "onescm" } }), "Product", "p.yaml"));
    expect(merged).toEqual({ version: "1.0.0", kind: "Product", name: "OneSCM", ownership: { team: "onescm" }, criticalityTier: 1, owners: { team: "onescm" } });
  });
  it("returns the rendered file when nothing exists and rejects invalid YAML", () => {
    const rendered = renderLevelFile("Domain", configs.domain);
    expect(mergeLevelFile(undefined, rendered, "Domain", "d.yaml")).toBe(rendered);
    expect(() => mergeLevelFile("a: [", rendered, "Domain", "d.yaml")).toThrow(/d.yaml is not valid YAML/);
    expect(() => mergeLevelFile("- a\n", rendered, "Domain", "d.yaml")).toThrow(/d.yaml/);
  });
  it("is byte-stable when the destination already holds the same content", () => {
    const rendered = renderLevelFile("Event", configs.schema);
    expect(mergeLevelFile(rendered, rendered, "Event", "s.yaml")).toBe(rendered);
  });
});
