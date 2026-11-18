import { describe, expect, it } from "vitest";
import { groupPlanFiles, sourceFormatFor } from "@/lib/deployments/file-groups";

const root = "identity/accounts/account-changed/1.2.0";
const manifest = { generators: [
  { id: "code", label: "Code generator", version: "2.2.0", options: { role: "provider" }, dir: "generated/code", files: [] },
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
  it("puts schema files first, then one group per generator in manifest order", () => {
    const groups = groupPlanFiles(files);
    expect(groups.map((g) => [g.key, g.label, g.files.map((f) => f.path.slice(root.length + 1))])).toEqual([
      ["schema", "Schema files", ["asyncapi.yaml", ".superschema/asyncapi.manifest.json", ".superschema/codegen.manifest.json"]],
      ["code", "Java · Code generator (provider)", ["generated/code/src/A.java"]],
      ["modelina-typescript", "TypeScript models · Modelina", ["generated/modelina-typescript/AccountChanged.ts"]],
    ]);
  });
  it("returns one schema group without a codegen manifest", () => {
    expect(groupPlanFiles(files.slice(0, 1))).toEqual([{ key: "schema", label: "Schema files", files: files.slice(0, 1) }]);
  });
  it("ignores an unreadable manifest", () => {
    expect(groupPlanFiles([{ path: "a/.superschema/codegen.manifest.json", content: "{" }])).toHaveLength(1);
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
