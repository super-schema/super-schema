import { describe, it, expect } from "vitest";
import { eventLogicalSources, kebabName, payloadFileName, renderSchemaLayout, artifactTargetFiles } from "@/lib/repository-layout";
import { isCanonicalPath } from "@/lib/gitops/canonical";
import type { ArtifactBundle } from "@/lib/deployments/contracts";

describe("review fixes", () => {
  it("C1: an event's logical schema never takes the GitOps canonical file name", () => {
    expect(eventLogicalSources("order-placed", ["OrderPlaced"], { OrderPlaced: "model Order {}\n" })).toEqual([{ path: ".superschema/order-placed.tsp", content: "model Order {}\n" }]);
    expect(isCanonicalPath("t/d/p/order-placed/1.0.0/.superschema/order-placed.tsp")).toBe(false);
  });
  it("names one TypeSpec file per message of a multi-message event and none for an inline payload", () => {
    expect(eventLogicalSources("account", ["AccountOpened", "AccountClosed"], { AccountOpened: "a\n" }).map((f) => f.path)).toEqual([".superschema/account.account-opened.tsp"]);
  });
  it("I3: transliterates accents and rejects any other non-ASCII name", () => {
    expect(kebabName("Événement Créé")).toBe("evenement-cree");
    expect(kebabName("Café Opened")).toBe("cafe-opened");
    expect(() => kebabName("Order ✓ Placed")).toThrow(/kebab-case/);
    expect(() => kebabName("注文作成")).toThrow(/kebab-case/);
  });
  it("I7: SQL targets get distinct owner-prefixed names", () => {
    expect(payloadFileName("account", "bigquery")).toBe("account.bigquery.sql");
    expect(payloadFileName("account", "postgresql")).toBe("account.postgresql.sql");
    expect(payloadFileName("account", "spanner")).toBe("account.spanner.sql");
    expect(artifactTargetFiles("account", "postgresql", [{ path: "account.postgresql", content: "x" }], "a")).toEqual([{ path: "account.postgresql.sql", content: "x" }]);
  });
  const entity = { id: "acc", name: "Account", tenant: "t", domain: "d", product: "p", schema: "account" };
  const bundle = (files: ArtifactBundle["files"], primaryFile: string, references: NonNullable<ArtifactBundle["layout"]>["references"] = []): ArtifactBundle =>
    ({ entity, format: "protobuf", version: 1, sourceEntityVersion: 1, generatedAt: "x", files, primaryFile, contentHash: "sha256:x", referenceEntityIds: [], layout: { references } });
  it("I5: Protobuf support files and closure files without a reference context stay in the version directory, imports rewritten", () => {
    const out = renderSchemaLayout(bundle([
      { path: "D/P/Account.proto", content: 'import "superschema/metadata_options.proto";\nimport "D/Q/Geo.proto";\nimport "D/P/Address.proto";\n', entityId: "acc" },
      { path: "superschema/metadata_options.proto", content: "options" },
      { path: "D/Q/Geo.proto", content: "geo", entityId: "geo" },
      { path: "D/P/Address.proto", content: 'import "superschema/metadata_options.proto";\n', entityId: "addr" },
    ], "D/P/Account.proto", [{ entityId: "addr", identity: { tenant: "t", domain: "d", product: "q", schema: "address" }, version: "1.0.0" }]), "1.0.0", "schemas");
    const V = "schemas/t/d/p/account/1.0.0";
    const byPath = new Map(out.files.map((f) => [f.path, f.content]));
    expect(byPath.get(`${V}/account.proto`)).toBe(`import "${V}/superschema/metadata_options.proto";\nimport "${V}/D/Q/Geo.proto";\nimport "schemas/t/d/q/address/1.0.0/address.proto";\n`);
    expect(byPath.get(`${V}/superschema/metadata_options.proto`)).toBe("options");
    expect(byPath.get(`${V}/D/Q/Geo.proto`)).toBe("geo");
    expect(byPath.get("schemas/t/d/q/address/1.0.0/address.proto")).toBe(`import "${V}/superschema/metadata_options.proto";\n`);
  });
  it("I6: reference contracts carry a marker that their schema's own deployment may supersede", () => {
    const out = renderSchemaLayout({ ...bundle([{ path: "A.avsc", content: "{}", entityId: "acc" }, { path: "B.avsc", content: "{}", entityId: "addr" }], "A.avsc", [{ entityId: "addr", identity: { tenant: "t", domain: "d", product: "q", schema: "address" }, version: "1.0.0" }]), format: "avro" }, "1.0.0", "schemas");
    const marker = out.files.find((f) => f.path === "schemas/t/d/q/address/1.0.0/.superschema/avro.reference.json");
    expect(JSON.parse(marker!.content)).toMatchObject({ referencedBy: "schemas/t/d/p/account/1.0.0", format: "avro" });
    expect(out.references[0].paths).toContain("schemas/t/d/q/address/1.0.0/.superschema/avro.reference.json");
  });
});
