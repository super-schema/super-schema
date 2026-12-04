// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceContext } from "@/types/service-context";

const h = vi.hoisted(() => ({
  files: new Map<string, { path: string; content: string; sha: string }>(),
  pending: null as null | { contentOverride: string | null },
  stage: vi.fn(),
  cs: { id: "cs-1", state: "DRAFT" } as { id: string; state: string },
}));
vi.mock("@/lib/db", () => ({ prisma: { changeSetItem: { findUnique: vi.fn(async () => h.pending) } } }));
vi.mock("@/services/gitops/settings", () => ({
  bindingFor: async () => ({ binding: { id: "b", basePath: "superschema", branch: "main" } }),
  providerFor: async () => ({
    base: async () => "sha-1",
    readFiles: async (_sha: string, accept: (path: string) => boolean) => [...h.files.values()].filter((f) => accept(f.path)),
  }),
}));
vi.mock("@/services/gitops/content-store", () => ({ openSet: async () => h.cs, tenantBinding: async () => ({ id: "b", basePath: "superschema", branch: "main" }) }));
vi.mock("@/services/gitops/config-drafts", () => ({ stageItem: h.stage }));

import { draftSchemaPackage } from "@/services/governance/codegen-packages-in-git";

const ctx = { userId: "actor" } as ServiceContext;
const PATH = "superschema/acme/identity/accounts/order/order.yaml";
const args = (over: Record<string, unknown> = {}) => ({
  tenantId: "t", productId: "p", kind: "Entity" as const, objectId: "e1", place: { tenant: "acme", domain: "identity", product: "accounts", schema: "order" },
  language: "java", packageName: "com.acme.orders" as string | null, ...over,
});
const staged = () => h.stage.mock.calls.at(-1)![1];

beforeEach(() => {
  h.files.clear();
  h.pending = null;
  h.stage.mockReset().mockResolvedValue({ id: "cs-1", state: "DRAFT" });
  h.cs = { id: "cs-1", state: "DRAFT" };
});

describe("draftSchemaPackage", () => {
  it("creates the schema level file with the package when Git has none", async () => {
    await draftSchemaPackage(args(), ctx);
    expect(staged()).toMatchObject({ objectKey: "Config:SchemaPackages:e1", objectKind: "Config:SchemaPackages", path: PATH, operation: "CREATE", base: null });
    expect(staged().content).toContain("kind: Entity");
    expect(staged().content).toMatch(/codegen:\n {2}packages:\n {4}java: com\.acme\.orders/);
  });

  it("merges into the file Git has, keeping its other keys and comments, and rebases on its blob", async () => {
    h.files.set(PATH, { path: PATH, sha: "blob-9", content: "# hand written\nversion: 1.0.0\nkind: Entity\nowner: team-a\ncodegen:\n  packages:\n    go: acme.dev/orders\n" });
    await draftSchemaPackage(args(), ctx);
    expect(staged()).toMatchObject({ operation: "UPDATE", base: { blobSha: "blob-9" } });
    const content = staged().content as string;
    expect(content).toContain("# hand written");
    expect(content).toContain("owner: team-a");
    expect(content).toContain("go: acme.dev/orders");
    expect(content).toContain("java: com.acme.orders");
  });

  it("a second override builds on the author's pending content, not on Git's", async () => {
    h.files.set(PATH, { path: PATH, sha: "blob-9", content: "version: 1.0.0\nkind: Entity\n" });
    h.pending = { contentOverride: "version: 1.0.0\nkind: Entity\ncodegen:\n  packages:\n    java: com.acme.orders\n" };
    await draftSchemaPackage(args({ language: "go", packageName: "acme.dev/orders" }), ctx);
    expect(staged().content).toContain("java: com.acme.orders");
    expect(staged().content).toContain("go: acme.dev/orders");
  });

  it("clearing the last override removes the codegen key", async () => {
    h.files.set(PATH, { path: PATH, sha: "blob-9", content: "version: 1.0.0\nkind: Entity\ncodegen:\n  packages:\n    java: com.acme.orders\n" });
    await draftSchemaPackage(args({ packageName: null }), ctx);
    expect(staged().content).not.toContain("codegen");
  });

  it("clearing an override nobody set stages nothing", async () => {
    h.files.set(PATH, { path: PATH, sha: "blob-9", content: "version: 1.0.0\nkind: Entity\n" });
    const r = await draftSchemaPackage(args({ packageName: null }), ctx);
    expect(h.stage).not.toHaveBeenCalled();
    expect(r.draft).toBe(h.cs);
  });

  it("a closed change set is refused", async () => {
    h.cs = { id: "cs-1", state: "CLOSED" };
    await expect(draftSchemaPackage(args(), ctx)).rejects.toThrow("closed");
  });
});
