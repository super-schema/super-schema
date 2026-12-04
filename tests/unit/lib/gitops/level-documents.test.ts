import { describe, it, expect } from "vitest";
import { parse } from "yaml";
import { isLevelFilePath, levelFilePath, parseLevelFiles, renderLevelDocument } from "@/lib/gitops/level-documents";

const tenant = { path: "schemas/acme/acme.tenant.yaml", content: "id: t_acme\nname: Acme\n" };
const domain = { path: "schemas/acme/payments/payments.domain.yaml", content: "id: d_pay\nname: Payments\n" };
const product = {
  path: "schemas/acme/payments/cards/cards.product.yaml",
  content: 'id: p_cards\nname: Cards\ntier: TIER_1\nowners:\n  team: cards\ncodeowners: ["@acme/cards"]\n',
};

describe("level documents", () => {
  it("parses a tenant file into a Tenant document", () => {
    const { documents, errors } = parseLevelFiles("schemas", [tenant]);
    expect(errors).toEqual([]);
    expect(documents[0].document).toEqual({
      apiVersion: "superschema.io/v1", kind: "Tenant", id: "t_acme",
      scope: { tenantId: "t_acme", tenantSlug: "acme" }, owners: [], references: [],
      spec: { record: { id: "t_acme", name: "Acme", slug: "acme" }, children: {} },
    });
  });
  it("reports a YAML syntax error by position only", () => {
    const { errors } = parseLevelFiles("schemas", [{ path: tenant.path, content: "id: t_acme\npassword: hunter2: x\n" }]);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toMatch(/^Invalid YAML at line 2, column \d+$/);
    expect(errors[0].message).not.toContain("hunter2");
  });
  it("scopes a product from its parent files", () => {
    const { documents, errors } = parseLevelFiles("schemas", [product, domain, tenant]);
    expect(errors).toEqual([]);
    const p = documents.find((d) => d.document.kind === "Product")!.document;
    expect(p.scope).toEqual({ tenantId: "t_acme", tenantSlug: "acme", domainId: "d_pay", domainSlug: "payments", productId: "p_cards", productSlug: "cards" });
    expect(p.owners).toEqual(["@acme/cards"]);
    expect(p.spec.record.tierName).toBe("TIER_1");
    expect(p.spec.record.ownerTeam).toBe("cards");
  });
  it("reports a level file without id", () => {
    const { errors } = parseLevelFiles("schemas", [{ path: tenant.path, content: "name: Acme\n" }]);
    expect(errors).toEqual([{ path: tenant.path, message: "Level file needs an id" }]);
  });
  it("reports a product whose domain file is missing", () => {
    const { errors } = parseLevelFiles("schemas", [tenant, product]);
    expect(errors).toEqual([{ path: product.path, message: "Parent level file is missing" }]);
  });
  it("isLevelFilePath rejects mismatched slug", () => {
    expect(isLevelFilePath("schemas", "schemas/acme/acme.tenant.yaml")).toBe(true);
    expect(isLevelFilePath("schemas", "schemas/acme/payments/cards/cards.product.yaml")).toBe(true);
    expect(isLevelFilePath("schemas", "schemas/acme/other.tenant.yaml")).toBe(false);
    expect(isLevelFilePath("schemas", "schemas/acme/payments/cards/card/card.yaml")).toBe(false);
  });
  it("builds level file paths", () => {
    expect(levelFilePath("schemas", { tenant: "acme", domain: "payments", product: "cards" })).toBe(product.path);
    expect(levelFilePath("", { tenant: "acme" })).toBe("acme/acme.tenant.yaml");
  });
  it("renderLevelDocument keeps unknown keys", () => {
    const { documents } = parseLevelFiles("schemas", [tenant]);
    const d = documents[0].document;
    const doc = { ...d, spec: { ...d.spec, record: { ...d.spec.record, name: "New" } } };
    const out = renderLevelDocument(doc, "name: Old\nx-team-note: keep\n");
    expect(out).toContain("x-team-note: keep");
    expect(out).toContain("name: New");
    expect(out).toContain("id:");
  });
  it("authoritative rendering removes managed keys the document no longer sets and keeps unknown keys", () => {
    const { documents } = parseLevelFiles("schemas", [tenant]);
    const d = { ...documents[0].document, owners: [] };
    const existing = 'id: t_acme\nname: Acme\ncodeowners: ["@a"]\nx-note: keep\n';
    expect(parse(renderLevelDocument(d, existing)).codeowners).toEqual(["@a"]);
    const out = parse(renderLevelDocument(d, existing, { authoritative: true }));
    expect(out).not.toHaveProperty("codeowners");
    expect(out["x-note"]).toBe("keep");
  });
  it("round-trips a product", () => {
    const { documents } = parseLevelFiles("schemas", [tenant, domain, product]);
    const p = documents.find((d) => d.document.kind === "Product")!.document;
    expect(parse(renderLevelDocument(p))).toMatchObject({ kind: "Product", id: "p_cards", tier: "TIER_1", owners: { team: "cards" }, codeowners: ["@acme/cards"] });
  });
});
