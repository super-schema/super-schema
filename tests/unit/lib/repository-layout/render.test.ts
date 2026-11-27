import { describe, it, expect } from "vitest";
import { parse } from "yaml";
import { renderSchemaLayout, type LayoutContext } from "@/lib/repository-layout";
import type { ArtifactBundle, ArtifactFile } from "@/lib/deployments/contracts";

const entity = { id: "acc", name: "Account", tenant: "acme", domain: "identity", product: "accounts", schema: "account" };
const address = { entityId: "addr", identity: { tenant: "acme", domain: "identity", product: "customer-profile", schema: "address" }, version: "1.2.0", logical: [{ path: ".superschema/address.tsp", content: "model Address {}" }] };
const levels: LayoutContext["levels"] = {
  tenant: { name: "Acme" }, domain: { name: "Identity" }, product: { name: "Accounts", owners: { team: "accounts" } }, schema: { kind: "Entity" },
};
const bundle = (format: string, files: ArtifactFile[], primaryFile: string, layout?: LayoutContext): ArtifactBundle => ({
  entity, format, version: 3, sourceEntityVersion: 2, generatedAt: "2026-11-18", files, primaryFile, contentHash: "sha256:x", referenceEntityIds: ["addr"], ...(layout ? { layout } : {}),
});
const paths = (files: ArtifactFile[]) => files.map((f) => f.path).sort();
const V = "schemas/acme/identity/accounts/account/1.0.0";

describe("renderSchemaLayout", () => {
  it("writes an Avro entity, its manifest, logical source, configured level files and the referenced contract", () => {
    const out = renderSchemaLayout(bundle("avro", [
      { path: "Account.avsc", content: '{"type":"record","name":"Account","fields":[{"name":"home","type":{"type":"record","name":"Address","fields":[]}}]}', entityId: "acc" },
      { path: "Address.avsc", content: '{"type":"record","name":"Address","fields":[]}', entityId: "addr" },
    ], "Account.avsc", { levels, logical: [{ path: ".superschema/account.tsp", content: "model Account {}" }], references: [address] }), "1.0.0", "schemas");
    expect(out.versionRoot).toBe(V);
    expect(paths(out.files)).toEqual([
      `${V}/.superschema/account.tsp`,
      `${V}/.superschema/avro.manifest.json`,
      `${V}/account.schema.avsc`,
      // An entity's schema file says `kind: Entity` (Event Schema Central reads a directory without one as a topic).
      "schemas/acme/identity/accounts/account/account.yaml",
      // Only the product carries configuration (owners); tenant and domain files would hold defaults only.
      "schemas/acme/identity/accounts/accounts.product.yaml",
      "schemas/acme/identity/customer-profile/address/1.2.0/.superschema/address.tsp",
      "schemas/acme/identity/customer-profile/address/1.2.0/.superschema/avro.reference.json",
      "schemas/acme/identity/customer-profile/address/1.2.0/address.schema.avsc",
      // So does a referenced entity's contract.
      "schemas/acme/identity/customer-profile/address/address.yaml",
    ]);
    expect(parse(out.files.find((f) => f.path.endsWith("address/address.yaml"))!.content)).toEqual({ version: "1.0.0", kind: "Entity" });
    const manifest = JSON.parse(out.files.find((f) => f.path.endsWith("avro.manifest.json"))!.content);
    expect(manifest).toMatchObject({ entityId: "acc", format: "avro", spec: { name: "Apache Avro", version: "1.12.2" }, payloadFile: "account.schema.avsc", references: [{ path: "schemas/acme/identity/customer-profile/address/1.2.0", version: "1.2.0" }] });
    expect(manifest.references[0].hash).toMatch(/^sha256:/);
    expect(parse(out.files.find((f) => f.path.endsWith("accounts.product.yaml"))!.content)).toEqual({ version: "1.0.0", kind: "Product", name: "Accounts", owners: { team: "accounts" } });
    // Every level file is still rendered, so a copy the repository already has is kept in sync.
    expect(out.levelFiles.map((l) => [l.kind, l.required])).toEqual([["Tenant", false], ["Domain", false], ["Product", true], ["Entity", true]]);
    expect(out.references).toEqual([{ entityId: "addr", versionRoot: "schemas/acme/identity/customer-profile/address/1.2.0", payloadPath: "schemas/acme/identity/customer-profile/address/1.2.0/address.schema.avsc", paths: expect.any(Array) }]);
  });
  it("bundles a JSON Schema closure into one payload and gives the reference its own bundle", () => {
    const D = "https://json-schema.org/draft/2020-12/schema";
    const out = renderSchemaLayout(bundle("json-schema", [
      { path: "Account.json", content: JSON.stringify({ $schema: D, $id: "Account.json", properties: { home: { $ref: "Address.json" } } }), entityId: "acc" },
      { path: "Address.json", content: JSON.stringify({ $schema: D, $id: "Address.json", properties: { geo: { $ref: "Geo.json#/x" } } }), entityId: "addr" },
      { path: "Geo.json", content: JSON.stringify({ $schema: D, $id: "Geo.json" }), entityId: "geo" },
    ], "Account.json", { references: [address] }), "1.0.0", "schemas");
    const root = JSON.parse(out.files.find((f) => f.path === `${V}/account.schema.json`)!.content);
    expect(Object.keys(root.$defs).sort()).toEqual(["Address", "Geo"]);
    const ref = JSON.parse(out.files.find((f) => f.path.endsWith("address/1.2.0/address.schema.json"))!.content);
    expect(Object.keys(ref.$defs)).toEqual(["Geo"]);
    expect(out.files.some((f) => /Address\.json|Geo\.json/.test(f.path))).toBe(false);
  });
  it("rewrites Protobuf imports of referenced entities to their positional paths", () => {
    const out = renderSchemaLayout(bundle("protobuf", [
      { path: "Identity/Accounts/Account.proto", content: 'syntax = "proto3";\nimport "Identity/CustomerProfile/Address.proto";\n', entityId: "acc" },
      { path: "Identity/CustomerProfile/Address.proto", content: 'syntax = "proto3";\n', entityId: "addr" },
    ], "Identity/Accounts/Account.proto", { references: [address] }), "1.0.0", "schemas");
    expect(out.files.find((f) => f.path === `${V}/account.proto`)!.content).toContain('import "schemas/acme/identity/customer-profile/address/1.2.0/address.proto";');
    expect(paths(out.files)).toContain("schemas/acme/identity/customer-profile/address/1.2.0/address.proto");
  });
  it("puts Java POJOs under generated/java and writes no reference contracts for code", () => {
    const out = renderSchemaLayout(bundle("java-pojo", [
      { path: "com/acme/Account.java", content: "class Account {}", entityId: "acc" },
      { path: "com/acme/Address.java", content: "class Address {}", entityId: "addr" },
    ], "com/acme/Account.java", { references: [address] }), "1.0.0", "schemas");
    expect(paths(out.files)).toEqual([`${V}/.superschema/java-pojo.manifest.json`, `${V}/generated/java/com/acme/Account.java`, `${V}/generated/java/com/acme/Address.java`]);
    expect(out.references).toEqual([]);
  });
  it("renames single-file targets and omits level files without configuration", () => {
    const out = renderSchemaLayout(bundle("bigquery", [{ path: "account.sql", content: "CREATE TABLE a ();", entityId: "acc" }], "account.sql"), "1.0.0_snapshot");
    expect(paths(out.files)).toEqual(["acme/identity/accounts/account/1.0.0_snapshot/.superschema/bigquery.manifest.json", "acme/identity/accounts/account/1.0.0_snapshot/account.bigquery.sql"]);
  });
  it("delivers the event's input files, its TypeSpec logical schema and annotated AsyncAPI, without a manifest", () => {
    const yaml = "asyncapi: 3.0.0\ncomponents:\n  messages:\n    AccountOpened:\n      payload: {}\n";
    const annotated = "asyncapi: 3.0.0\ncomponents:\n  messages:\n    AccountOpened:\n      payload: {}\n      x-superschema-input:\n        payload: account.schema.avsc\n";
    const out = renderSchemaLayout({ ...bundle("asyncapi", [{ path: "asyncapi.json", content: "{}" }, { path: "asyncapi.yaml", content: yaml }], "asyncapi.yaml", {
      levels: { ...levels, product: { name: "Accounts" }, schema: { kind: "Event" } },
      files: [{ path: "account.schema.avsc", content: "{}\n" }, { path: "account.metadata.yaml", content: "{}\n" }, { path: "generated/asyncapi/account.event.yaml", content: annotated }],
      logical: [{ path: ".superschema/account.tsp", content: "model AccountOpenedData {}\n" }], notes: ["Message AccountOpened has no example"], references: [address],
    }), subjectKind: "event", versionLabel: "1.0.0" }, "1.0.0", "schemas");
    // No configuration at any level: no tenant, domain, product or <event>.yaml file.
    expect(paths(out.files)).toEqual([`${V}/.superschema/account.tsp`, `${V}/account.metadata.yaml`, `${V}/account.schema.avsc`, `${V}/generated/asyncapi/account.event.yaml`]);
    expect(out.files.find((f) => f.path.endsWith("account.event.yaml"))!.content).toBe(annotated);
    expect(out.notes).toEqual(["Message AccountOpened has no example"]);
    expect(out.references).toEqual([]);
  });
  it("writes the published AsyncAPI as it is when no event inputs were prepared", () => {
    const yaml = "asyncapi: 3.0.0\n";
    const out = renderSchemaLayout({ ...bundle("asyncapi", [{ path: "asyncapi.yaml", content: yaml }], "asyncapi.yaml"), subjectKind: "event", versionLabel: "1.0.0" }, "1.0.0", "schemas");
    expect(out.files.find((f) => f.path === `${V}/generated/asyncapi/account.event.yaml`)!.content).toBe(yaml);
  });
  it("skips a reference whose entity has no file in the closure", () => {
    const out = renderSchemaLayout(bundle("avro", [{ path: "Account.avsc", content: "{}", entityId: "acc" }], "Account.avsc", { references: [address] }), "1.0.0", "schemas");
    expect(out.references).toEqual([]);
    expect(out.notes).toEqual(["Referenced address 1.2.0 has no avro file in this artifact; its contract was not added"]);
  });
});
