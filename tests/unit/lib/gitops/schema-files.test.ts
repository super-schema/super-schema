import { describe, it, expect } from "vitest";
import { isSourcePath, readSourceFiles } from "@/lib/gitops/source-files";
import { schemaPackages } from "@/lib/gitops/config-projection";
import type { CanonicalDocument } from "@/lib/gitops/contracts";

const dir = "base/t/d/p/account";
const hierarchy = [
  { path: "base/t/t.tenant.yaml", content: "id: tid\n" },
  { path: "base/t/d/d.domain.yaml", content: "id: did\n" },
  { path: "base/t/d/p/p.product.yaml", content: "id: pid\n" },
];

describe("schema level files", () => {
  it("are source files, and their codegen.packages are read", () => {
    expect(isSourcePath("base", `${dir}/account.yaml`)).toBe(true);
    expect(isSourcePath("base", `${dir}/other.yaml`)).toBe(false);
    const read = readSourceFiles("base", [...hierarchy, { path: `${dir}/account.yaml`, content: "kind: Entity\ncodegen:\n  packages:\n    java: com.acme.account\n" }]);
    expect(read.errors).toEqual([]);
    expect(read.schemaFiles).toEqual([{ path: `${dir}/account.yaml`, tenant: "t", domain: "d", product: "p", schema: "account", packages: { java: "com.acme.account" } }]);
  });

  it("report an unsupported language or a non-string package", () => {
    const bad = (content: string) => readSourceFiles("base", [...hierarchy, { path: `${dir}/account.yaml`, content }]).errors.map((e) => e.path);
    expect(bad("codegen:\n  packages:\n    cobol: x\n")).toEqual([`${dir}/account.yaml`]);
    expect(bad("codegen:\n  packages:\n    java: 3\n")).toEqual([`${dir}/account.yaml`]);
    expect(bad("codegen:\n  packages:\n    java: com.acme;evil\n")).toEqual([`${dir}/account.yaml`]);
    expect(bad("codegen:\n  packages:\n    kotlin: com.class.events\n")).toEqual([`${dir}/account.yaml`]);
    expect(bad("codegen:\n  packages:\n    go: a.b\n")).toEqual([`${dir}/account.yaml`]);
  });

  it("resolve to the entity of the directory, and are left out when the file is broken", () => {
    const entity = { kind: "Entity", id: "e1", scope: { tenantId: "tid", tenantSlug: "t", domainSlug: "d", productSlug: "p" }, spec: { record: { slug: "account", name: "Account" } } } as unknown as CanonicalDocument;
    const files = [{ path: `${dir}/account.yaml`, tenant: "t", domain: "d", product: "p", schema: "account", packages: { go: "acme" } }];
    expect(schemaPackages("base", [entity], files)).toEqual([{ entityId: "e1", packages: { go: "acme" } }]);
    expect(schemaPackages("base", [entity], [])).toEqual([{ entityId: "e1", packages: {} }]);
    expect(schemaPackages("base", [entity], [], [`${dir}/account.yaml`])).toEqual([]);
  });
});
