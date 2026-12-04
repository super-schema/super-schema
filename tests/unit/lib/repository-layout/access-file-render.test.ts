import { describe, it, expect } from "vitest";
import { renderSchemaLayout, type LayoutContext } from "@/lib/repository-layout";
import { serializeProductAccess } from "@/lib/gitops/product-access";
import type { ArtifactBundle } from "@/lib/deployments/contracts";

const entity = { id: "c", name: "Card", tenant: "acme", domain: "payments", product: "cards", schema: "card" };
const levels = (requiredRoles?: string[]): LayoutContext["levels"] => ({
  tenant: { name: "Acme" }, domain: { name: "Payments" }, product: { name: "Cards", owners: { team: "cards" }, requiredRoles }, schema: { kind: "Entity" },
});
const bundle = (layout: LayoutContext): ArtifactBundle => ({
  entity, format: "avro", version: 1, sourceEntityVersion: 1, generatedAt: "2026-12-04",
  files: [{ path: "Card.avsc", content: '{"type":"record","name":"Card","fields":[]}', entityId: "c" }],
  primaryFile: "Card.avsc", contentHash: "sha256:x", referenceEntityIds: [], layout,
});
const PATH = "schemas/acme/payments/cards/.config/access.yaml";

describe("access file in the layout", () => {
  it("writes .config/access.yaml when roles are required, and keeps them out of the product level file", () => {
    const out = renderSchemaLayout(bundle({ levels: levels(["roles/a"]) }), "1.0.0", "schemas");
    const file = out.files.find((f) => f.path === PATH);
    expect(file?.content).toBe(serializeProductAccess(["roles/a"]));
    expect(out.accessFile).toEqual({ path: PATH, content: file!.content });
    const product = out.levelFiles.find((l) => l.kind === "Product")!;
    expect(product.content).not.toContain("roles/a");
    expect(product.content).not.toContain("requiredRoles");
  });

  it("reports no access file when the layout has no level configuration", () => {
    const out = renderSchemaLayout(bundle({}), "1.0.0", "schemas");
    expect(out.accessFile).toBeUndefined();
    expect(out.files.some((f) => f.path === PATH)).toBe(false);
  });

  it("writes nothing and reports null content when no roles are required", () => {
    const out = renderSchemaLayout(bundle({ levels: levels([]) }), "1.0.0", "schemas");
    expect(out.files.some((f) => f.path === PATH)).toBe(false);
    expect(out.accessFile).toEqual({ path: PATH, content: null });
  });

  it("reports no access file when the roles are unknown", () => {
    const out = renderSchemaLayout(bundle({ levels: levels(undefined) }), "1.0.0", "schemas");
    expect(out.files.some((f) => f.path === PATH)).toBe(false);
    expect(out.accessFile).toBeUndefined();
  });
});
