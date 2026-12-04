import { describe, it, expect } from "vitest";
import { parse } from "yaml";
import { renderLevelFile, mergeLevelFile, levelFiles, hasLevelConfiguration, type LevelConfigs } from "@/lib/repository-layout";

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
  it("renders one file per level at its positional path, required only when it carries configuration", () => {
    const files = levelFiles("schemas", id, configs);
    expect(files.map((f) => [f.path, f.required])).toEqual([
      ["schemas/acme/acme.tenant.yaml", false],
      ["schemas/acme/compliance/compliance.domain.yaml", true],
      ["schemas/acme/compliance/onescm/onescm.product.yaml", true],
      ["schemas/acme/compliance/onescm/scm-case-created/scm-case-created.yaml", true],
    ]);
    expect(parse(files[3].content)).toEqual({ version: "1.0.0", kind: "Event", codegen: { packages: { java: "com.acme.scm" } } });
  });
  it("requires no file when a level holds only its name and description", () => {
    const bare: LevelConfigs = { tenant: { name: "Default Tenant", description: "Auto-created" }, domain: { name: "identity", policyTemplate: null }, product: { name: "Accounts", owners: { team: null, manager: "" }, tier: null }, schema: { kind: "Event", codegen: { packages: {} } } };
    expect(levelFiles("schemas", id, bare).map((f) => f.required)).toEqual([false, false, false, false]);
    expect(hasLevelConfiguration("Product", { name: "Accounts", tier: "TIER_1" })).toBe(true);
    expect(hasLevelConfiguration("Tenant", { name: "Acme", description: "x" })).toBe(false);
    // Hierarchy identity: a level file that carries an id is created.
    expect(hasLevelConfiguration("Tenant", { id: "t_acme", name: "Acme" })).toBe(true);
    expect(hasLevelConfiguration("Domain", { id: "d_pay", name: "Payments" })).toBe(true);
  });
  it("keeps keys it does not manage and replaces the ones it does", () => {
    const existing = "version: 1.0.0\nkind: Product\nname: Old\nownership:\n  team: onescm\ncriticalityTier: 1\nowners:\n  team: old\ntier: TIER_3\n";
    const merged = parse(mergeLevelFile(existing, renderLevelFile("Product", { name: "OneSCM", owners: { team: "onescm" } }), "Product", "p.yaml"));
    expect(merged).toEqual({ version: "1.0.0", kind: "Product", name: "OneSCM", ownership: { team: "onescm" }, criticalityTier: 1, owners: { team: "onescm" }, tier: "TIER_3" });
  });
  it("keeps values Super Schema does not set (tier, owners, policy template), and removes a cleared codegen override", () => {
    const product = "version: 1.0.0\nkind: Product\nname: OneSCM\ntier: TIER_1\nowners:\n  team: onescm\n";
    expect(mergeLevelFile(product, renderLevelFile("Product", { name: "OneSCM" }), "Product", "p.yaml")).toBe(product);
    const domain = "version: 1.0.0\nkind: Domain\nname: Compliance\npolicyTemplate:\n  classification: restricted\n";
    expect(parse(mergeLevelFile(domain, renderLevelFile("Domain", { name: "Compliance", description: "New" }), "Domain", "d.yaml"))).toEqual({ version: "1.0.0", kind: "Domain", name: "Compliance", policyTemplate: { classification: "restricted" }, description: "New" });
    const schema = renderLevelFile("Event", configs.schema);
    expect(parse(mergeLevelFile(schema, renderLevelFile("Event", { kind: "Event" }), "Event", "s.yaml"))).toEqual({ version: "1.0.0", kind: "Event" });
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
