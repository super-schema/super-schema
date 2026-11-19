import { describe, it, expect } from "vitest";
import { parse } from "yaml";
import { renderLevelFile, mergeLevelFile, levelFiles, escLevelKeys, criticalityTier, type LevelConfigs } from "@/lib/repository-layout";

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
  it("parses criticality tiers that end in 1–4", () => {
    expect(["TIER_1", "Tier 2", "3", "tier-4"].map(criticalityTier)).toEqual([1, 2, 3, 4]);
    expect(["Gold", "TIER_5", "TIER_12", "", null, undefined].map(criticalityTier)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
  });
  it("maps Super Schema settings to Event Schema Central's required keys and names what is missing", () => {
    expect(escLevelKeys("Tenant", configs)).toEqual({ keys: { displayName: "Acme" }, problems: [] });
    expect(escLevelKeys("Product", configs, "avro")).toEqual({ keys: { displayName: "OneSCM", ownership: { team: "onescm" }, criticalityTier: 1, payload: { schemaFormat: "application/vnd.apache.avro+json;version=1.9.0" }, schemaPolicy: { validity: "FULL", compatibility: "BACKWARD_TRANSITIVE" } }, problems: [] });
    const domain = escLevelKeys("Domain", configs);
    expect(domain.keys).toEqual({ displayName: "Compliance" });
    expect(domain.problems).toEqual(["Event Schema Central requires an owner team for domain Compliance: set the owner team of one of its products"]);
    expect(escLevelKeys("Product", { ...configs, product: { name: "P", tier: null } }).problems).toEqual([
      "Event Schema Central requires an owner team for product P: set it in the product settings",
      "Event Schema Central requires a criticality tier from 1 to 4 for product P: set its tier",
      "Event Schema Central requires the payload format of product P; only an event delivery sets it",
    ]);
  });
  it("renders ESC keys after kind and never as managed keys of a merge", () => {
    const files = levelFiles("schemas", id, { ...configs, domain: { ...configs.domain, ownerTeam: "compliance" } }, { esc: { payloadFormat: "json-schema" } });
    expect(parse(files[1].content)).toEqual({ version: "1.0.0", kind: "Domain", displayName: "Compliance", ownership: { team: "compliance" }, name: "Compliance", description: "Compliance portfolio", policyTemplate: { classification: "restricted" } });
    expect(files[1].escProblems).toBeUndefined();
    const existing = "version: 1.0.0\nkind: Domain\ndisplayName: Kept\n";
    expect(parse(mergeLevelFile(existing, files[1].content, "Domain", files[1].path))).toMatchObject({ displayName: "Kept", name: "Compliance" });
    expect(parse(mergeLevelFile(existing, files[1].content, "Domain", files[1].path))).not.toHaveProperty("ownership");
  });
});
