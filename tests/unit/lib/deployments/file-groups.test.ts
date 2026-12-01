import { describe, expect, it } from "vitest";
import { groupPlanFiles, sourceFormatFor } from "@/lib/deployments/file-groups";

const root = "identity/accounts/account-changed/1.2.0";
const manifest = { generators: [
  { id: "code", label: "Java code generation", version: "2.2.0", options: { role: "provider" }, dir: "generated/code", files: [] },
  { id: "modelina-typescript", label: "TypeScript models · Modelina", version: "5.10.1", options: {}, dir: "generated/modelina-typescript", files: [] },
] };
const files = [
  { path: `${root}/asyncapi.yaml`, content: "" },
  { path: `${root}/generated/modelina-typescript/AccountChanged.ts`, content: "" },
  { path: `${root}/generated/code/src/A.java`, content: "" },
  { path: `${root}/.superschema/asyncapi.manifest.json`, content: "" },
  { path: `${root}/.superschema/codegen.manifest.json`, content: JSON.stringify(manifest) },
];

describe("groupPlanFiles", () => {
  it("puts schema files first, then one group per generator in manifest order, then the logical source", () => {
    const groups = groupPlanFiles(files);
    expect(groups.map((g) => [g.key, g.label, g.files.map((f) => f.path.slice(root.length + 1))])).toEqual([
      ["schema", "Schema files", ["asyncapi.yaml"]],
      ["code", "Java code generation (provider)", ["generated/code/src/A.java"]],
      ["modelina-typescript", "TypeScript models · Modelina", ["generated/modelina-typescript/AccountChanged.ts"]],
      ["logical", "Super Schema source", [".superschema/asyncapi.manifest.json", ".superschema/codegen.manifest.json"]],
    ]);
  });
  it("groups level configuration and referenced contracts outside the version directory", () => {
    const V = "schemas/acme/identity/accounts/account/1.0.0";
    const groups = groupPlanFiles([
      { path: `${V}/account.schema.avsc`, content: "" },
      { path: `${V}/.superschema/avro.manifest.json`, content: '{"payloadFile":"account.schema.avsc"}' },
      { path: `${V}/.superschema/account.tsp`, content: "" },
      { path: "schemas/acme/acme.tenant.yaml", content: "" },
      { path: "schemas/acme/identity/identity.domain.yaml", content: "" },
      { path: "schemas/acme/identity/accounts/accounts.product.yaml", content: "" },
      { path: "schemas/acme/identity/accounts/account/account.yaml", content: "" },
      { path: "schemas/acme/identity/profile/address/1.0.0/address.schema.avsc", content: "" },
      { path: "schemas/acme/identity/profile/address/address.yaml", content: "" },
    ]);
    expect(groups.map((g) => [g.key, g.files.map((f) => f.path)])).toEqual([
      ["schema", [`${V}/account.schema.avsc`]],
      ["logical", [`${V}/.superschema/avro.manifest.json`, `${V}/.superschema/account.tsp`]],
      ["configuration", ["schemas/acme/acme.tenant.yaml", "schemas/acme/identity/identity.domain.yaml", "schemas/acme/identity/accounts/accounts.product.yaml", "schemas/acme/identity/accounts/account/account.yaml"]],
      ["references", ["schemas/acme/identity/profile/address/1.0.0/address.schema.avsc", "schemas/acme/identity/profile/address/address.yaml"]],
    ]);
  });
  it("returns one schema group without a manifest", () => {
    expect(groupPlanFiles(files.slice(0, 1))).toEqual([{ key: "schema", label: "Schema files", files: files.slice(0, 1) }]);
  });
  it("finds an event's version directory from its generated document when there is no manifest", () => {
    const root = "schemas/t/d/p/order-placed/1.0.0/";
    const groups = groupPlanFiles([{ path: `${root}generated/asyncapi/order-placed.event.yaml`, content: "" }, { path: `${root}.superschema/order-placed.tsp`, content: "" }, { path: "schemas/t/d/p/p.product.yaml", content: "" }]);
    expect(groups.map((g) => [g.key, g.files.map((f) => f.path)])).toEqual([
      ["schema", [`${root}generated/asyncapi/order-placed.event.yaml`]],
      ["logical", [`${root}.superschema/order-placed.tsp`]],
      ["configuration", ["schemas/t/d/p/p.product.yaml"]],
    ]);
  });
  it("ignores an unreadable manifest", () => {
    expect(groupPlanFiles([{ path: "a/.superschema/codegen.manifest.json", content: "{" }])).toHaveLength(2);
  });
});

describe("sourceFormatFor", () => {
  it("maps generated source files to the code highlighter and keeps schema formats", () => {
    for (const p of ["A.java", "a.ts", "a.py", "a.go", "a.cs", "a.kt", "a.js", "a.rs", "a.php", "README.md", "index.html"]) expect(sourceFormatFor(p), p).toBe("source-code");
    expect(sourceFormatFor("a.sql")).toBe("bigquery-ddl");
    expect(sourceFormatFor("a.proto")).toBe("protobuf");
    expect(sourceFormatFor("a.yaml")).toBeUndefined();
  });
});
