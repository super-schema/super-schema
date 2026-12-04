import { describe, it, expect, afterEach, vi } from "vitest";
import { createHmac } from "node:crypto";
import {
  canonicalPath,
  isCanonicalPath,
  blobHash,
  parseCanonical,
  serializeDocument,
  promoteDocument,
} from "@/lib/gitops/canonical";
import {
  BindingSchema,
  GitOpsError,
  type CanonicalDocument,
} from "@/lib/gitops/contracts";
import { readSourceFiles } from "@/lib/gitops/source-files";
import { renderLevelDocument } from "@/lib/gitops/level-documents";
import { mergeDocuments } from "@/lib/gitops/merge";
import {
  contentStorage,
  assertContentWrite,
  withProjectionWrites,
} from "@/lib/gitops/mode";
import { verifyWebhook, GitHubProvider } from "@/lib/gitops/provider";

const doc = (): CanonicalDocument => ({
  apiVersion: "superschema.io/v1",
  kind: "Entity",
  id: "account",
  version: "1.0.0_snapshot",
  stage: "SNAPSHOT",
  scope: {
    tenantId: "t",
    tenantSlug: "tenant",
    domainId: "d",
    domainSlug: "identity",
    productId: "p",
    productSlug: "accounts",
  },
  owners: [],
  references: [],
  spec: {
    versionRecord: { id: "account-version-1" },
    record: {
      id: "account",
      name: "Account",
      slug: "account",
      tenantId: "t",
      domainId: "d",
      productId: "p",
      description: "Multiline\nUnicode café 🦊",
      metadata: { custom: { arbitrary: [1, null, true] } },
      ownerId: "author",
    },
    children: {
      fields: [
        {
          id: "field",
          entityId: "account",
          name: "id",
          type: "uuid",
          nullable: false,
          decorators: { typespec: { identity: { format: "uuid" } } },
        },
      ],
    },
  },
});
function validateRepository(
  files: { path: string; content: string }[],
  root: string,
  previous: { path: string; content: string }[] = [],
) {
  const scope = doc().scope;
  const hierarchy: CanonicalDocument[] = [
    {
      apiVersion: "superschema.io/v1",
      kind: "Tenant",
      id: "t",
      scope: { tenantId: "t", tenantSlug: "tenant" },
      owners: [],
      references: [],
      spec: {
        record: { id: "t", name: "Tenant", slug: "tenant" },
        children: {},
      },
    },
    {
      apiVersion: "superschema.io/v1",
      kind: "Domain",
      id: "d",
      scope: {
        tenantId: "t",
        tenantSlug: "tenant",
        domainId: "d",
        domainSlug: "identity",
      },
      owners: [],
      references: [],
      spec: {
        record: { id: "d", name: "Identity", slug: "identity", tenantId: "t" },
        children: {},
      },
    },
    {
      apiVersion: "superschema.io/v1",
      kind: "Product",
      id: "p",
      scope,
      owners: [],
      references: [],
      spec: {
        record: { id: "p", name: "Accounts", slug: "accounts", domainId: "d" },
        children: {},
      },
    },
  ];
  return readSourceFiles(
    root,
    [
      ...hierarchy.map((d) => ({
        path: canonicalPath(root, d),
        content: renderLevelDocument(d),
      })),
      ...files,
    ],
    previous,
  );
}
const original = process.env.CONTENT_STORAGE;
afterEach(() => {
  if (original === undefined) delete process.env.CONTENT_STORAGE;
  else process.env.CONTENT_STORAGE = original;
});
describe("canonical Git content and root ownership", () => {
  it("round trips nested decorators, nulls, Unicode and multiline documentation deterministically", () => {
    const d = doc();
    const text = serializeDocument(d);
    expect(parseCanonical(text)).toEqual(d);
    expect(serializeDocument(parseCanonical(text))).toBe(text);
  });
  it("rejects a new snapshot that reuses a released version identity", () => {
    const released = promoteDocument(doc()),
      snapshot = doc();
    snapshot.version = "1.0.1_snapshot";
    snapshot.spec.record.description = "Next documentation revision";
    const result = validateRepository(
      [released, snapshot].map((d) => ({
        path: canonicalPath("", d),
        content: serializeDocument(d),
      })),
      "",
    );
    expect(
      result.errors.some((e) =>
        e.message.includes("Frozen version id is reused"),
      ),
    ).toBe(true);
  });
  it.each(["", "contracts", "schema/storage"])(
    "uses the configured repository root %j",
    (root) => {
      const path = canonicalPath(root, doc());
      expect(path).toBe(
        `${root ? `${root}/` : ""}tenant/identity/accounts/account/1.0.0_snapshot/.superschema/account.superschema.yaml`,
      );
      expect(
        validateRepository([{ path, content: serializeDocument(doc()) }], root)
          .errors,
      ).toEqual([]);
    },
  );
  it("places every kind on the positional layout; levels are level files, other documents sit under .superschema", () => {
    const base = doc();
    const level = (kind: "Tenant" | "Domain" | "Product", scope: Partial<CanonicalDocument["scope"]>, name: string): CanonicalDocument =>
      ({ ...base, kind, version: undefined, stage: undefined, id: scope.productId ?? scope.domainId ?? "t", scope: { tenantId: "t", tenantSlug: "tenant", ...scope }, spec: { record: { name, slug: name.toLowerCase() }, children: {} } });
    expect(canonicalPath("schemas", level("Tenant", {}, "Tenant"))).toBe("schemas/tenant/tenant.tenant.yaml");
    expect(canonicalPath("schemas", level("Domain", { domainId: "d", domainSlug: "identity" }, "Identity"))).toBe("schemas/tenant/identity/identity.domain.yaml");
    expect(canonicalPath("schemas", level("Product", { domainId: "d", domainSlug: "identity", productId: "p", productSlug: "accounts" }, "Accounts"))).toBe("schemas/tenant/identity/accounts/accounts.product.yaml");
    expect(canonicalPath("schemas", { ...base, kind: "Event", spec: { ...base.spec, record: { name: "AccountOpened" } } })).toBe("schemas/tenant/identity/accounts/AccountOpened/1.0.0_snapshot/.superschema/AccountOpened.superschema.yaml");
    expect(canonicalPath("schemas", { ...base, kind: "Enum", spec: { ...base.spec, record: { name: "Currency" } } })).toBe("schemas/tenant/identity/accounts/.superschema/enums/Currency/1.0.0_snapshot/Currency.superschema.yaml");
    const tenantEntity = { ...base, scope: { tenantId: "t", tenantSlug: "tenant" } };
    expect(canonicalPath("", tenantEntity)).toBe("tenant/.superschema/entities/account/1.0.0_snapshot/account.superschema.yaml");
  });
  it("canonicalPath of a Product is its level file", () => {
    const product = doc();
    const level: CanonicalDocument = { ...product, kind: "Product", version: undefined, stage: undefined, id: "p", scope: { ...product.scope, productId: "p", productSlug: "cards", domainSlug: "payments", tenantSlug: "acme" }, spec: { record: { name: "Cards" }, children: {} } };
    expect(canonicalPath("schemas", level)).toBe("schemas/acme/payments/cards/cards.product.yaml");
  });
  it("reports a retired hierarchy file", () => {
    const result = readSourceFiles("schemas", [{ path: "schemas/acme/.superschema/acme.superschema.yaml", content: "kind: Tenant" }]);
    expect(result.errors).toContainEqual({ path: "schemas/acme/.superschema/acme.superschema.yaml", message: "Retired layout file; remove it (hierarchy identity lives in the level file)" });
    expect(result.documents).toEqual([]);
  });
  it("reports files under <base>/environments", () => {
    const path = "schemas/environments/cards/dev.yaml";
    expect(readSourceFiles("schemas", [{ path, content: "x: 1" }]).errors.map((e) => e.path)).toEqual([path]);
    expect(readSourceFiles("", [{ path: "environments/dev.yaml", content: "x: 1" }]).errors).toHaveLength(1);
  });
  it("reads level files into hierarchy documents", () => {
    const files = [
      { path: "schemas/acme/acme.tenant.yaml", content: "id: t1\nname: Acme\n" },
      { path: "schemas/acme/payments/payments.domain.yaml", content: "id: d1\nname: Payments\n" },
      { path: "schemas/acme/payments/cards/cards.product.yaml", content: "id: p1\nname: Cards\ntier: TIER_1\n" },
    ];
    const result = readSourceFiles("schemas", files);
    expect(result.errors).toEqual([]);
    expect(result.documents.map((d) => d.document.kind)).toEqual(["Tenant", "Domain", "Product"]);
  });
  it("ignores level files as canonical documents", () => {
    expect(isCanonicalPath("schemas/acme/acme.tenant.yaml")).toBe(false);
    expect(isCanonicalPath("schemas/acme/.superschema/acme.superschema.yaml")).toBe(false);
  });
  it("recognizes canonical files and nothing else", () => {
    expect(isCanonicalPath("t/i/a/account/1.0.0/.superschema/account.superschema.yaml")).toBe(true);
    expect(isCanonicalPath("t/i/a/.superschema/enums/currency/1.0.0/currency.superschema.yaml")).toBe(true);
    for (const p of ["schemas/tenant/tenant.tenant.yaml", "t/i/a/account/account.yaml", "t/i/a/account/1.0.0/generated/asyncapi/account.event.yaml", "t/i/a/account/1.0.0/account.example.yaml", "domains/identity/domain.yaml", "x/superschema.yaml"])
      expect(isCanonicalPath(p)).toBe(false);
  });
  it("accepts a released document still stored under its previous slug, consistently in directory and file name", () => {
    const released: CanonicalDocument = { ...doc(), version: "1.0.0", stage: "RELEASED" };
    const content = serializeDocument(released);
    expect(validateRepository([{ path: "tenant/identity/accounts/old-name/1.0.0/.superschema/old-name.superschema.yaml", content }], "").errors).toEqual([]);
    expect(validateRepository([{ path: "tenant/identity/accounts/old-name/1.0.0/.superschema/other.superschema.yaml", content }], "").errors).toHaveLength(1);
  });
  it.each(["../escape", "/absolute", "x/../y", "x\\y", "x/", "a//b"])(
    "rejects unsafe roots %j",
    (basePath) =>
      expect(() =>
        BindingSchema.parse({
          repositoryUrl: "https://github.com/o/r",
          installationId: "1",
          basePath,
        }),
      ).toThrow(),
  );
  it("rejects a canonical file outside the root", () => {
    expect(
      validateRepository(
        [{ path: canonicalPath("", doc()), content: serializeDocument(doc()) }],
        "scoped",
      ).errors[0].message,
    ).toContain("path");
  });
  it("rejects duplicate YAML keys and alias bombs", () => {
    expect(() => parseCanonical("kind: Entity\nkind: Event")).toThrow();
    expect(() => parseCanonical("a: &a [*a]")).toThrow();
  });
  it("rejects another object's child row", () => {
    const d = doc();
    d.spec.children.fields[0].entityId = "another";
    expect(() => serializeDocument(d)).toThrow("another object");
  });
  it("rejects a released document's mutation or deletion", () => {
    const d = promoteDocument(doc()),
      path = canonicalPath("root", d),
      content = serializeDocument(d);
    const next = structuredClone(d);
    next.spec.record.description = "edited";
    expect(
      validateRepository([{ path, content: serializeDocument(next) }], "root", [
        { path, content },
      ]).errors[0].message,
    ).toContain("immutable");
    expect(
      validateRepository([], "root", [{ path, content }]).errors[0].message,
    ).toContain("immutable");
  });
  it("rejects released references to snapshots", () => {
    const d = promoteDocument(doc());
    d.references = [{ kind: "Entity", id: "other", version: "1.0.0_snapshot" }];
    const dep = doc();
    dep.id = "other";
    dep.spec.versionRecord = {id:"other-version-1"};
    dep.spec.record.id = "other";
    dep.spec.record.slug = "other";
    dep.spec.children = {};
    expect(
      validateRepository(
        [d, dep].map((v) => ({
          path: canonicalPath("", v),
          content: serializeDocument(v),
        })),
        "",
      ).errors[0].message,
    ).toContain("not released");
  });
  it("matches Git's blob identity", () =>
    expect(blobHash("test content\n")).toBe(
      "d670460b4b4aece5915caf5c68d12f560a9fe3e4",
    ));
});
describe("structured three-way merge", () => {
  it("merges edits to separate fields identified by stable id", () => {
    const base = {
      fields: [
        { id: "a", description: "old" },
        { id: "b", description: "old" },
      ],
    };
    const theirs = {
      fields: [
        { id: "a", description: "remote" },
        { id: "b", description: "old" },
      ],
    };
    const ours = {
      fields: [
        { id: "a", description: "old" },
        { id: "b", description: "local" },
      ],
    };
    expect(mergeDocuments(base, theirs, ours)).toEqual({
      value: {
        fields: [
          { id: "a", description: "remote" },
          { id: "b", description: "local" },
        ],
      },
      conflicts: [],
    });
  });
  it("reports edit/delete and conflicting scalar edits", () => {
    expect(
      mergeDocuments(
        { id: "x", value: 1 },
        { id: "x", value: 2 },
        { id: "x", value: 3 },
      ).conflicts,
    ).toHaveLength(1);
    expect(
      mergeDocuments([{ id: "x", v: 1 }], [], [{ id: "x", v: 2 }]).conflicts,
    ).toHaveLength(1);
  });
});
describe("source-of-truth guard and webhook authentication", () => {
  it("defaults to database and rejects unknown storage modes", () => {
    expect(contentStorage({})).toBe("database");
    expect(() => contentStorage({ CONTENT_STORAGE: "typo" })).toThrow(
      GitOpsError,
    );
  });
  it("guards direct and nested content writes", () => {
    process.env.CONTENT_STORAGE = "git";
    expect(() => assertContentWrite("Field", "update")).toThrow(
      "source of truth",
    );
    expect(() =>
      assertContentWrite("User", "update", {
        data: { entities: { create: {} } },
      }),
    ).toThrow();
    expect(() => assertContentWrite("Entity", "findMany")).not.toThrow();
  });
  it("isolates the internal projection scope across concurrent async flows", async () => {
    process.env.CONTENT_STORAGE = "git";
    await Promise.all([
      withProjectionWrites(async () => {
        await Promise.resolve();
        expect(() => assertContentWrite("Field", "create")).not.toThrow();
      }),
      Promise.resolve().then(() =>
        expect(() => assertContentWrite("Field", "create")).toThrow(),
      ),
    ]);
  });
  it("verifies the exact raw webhook bytes", () => {
    const body = '{"action":"opened"}',
      secret = "secret",
      signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
    expect(verifyWebhook(body, signature, secret)).toBe(true);
    expect(verifyWebhook(body + " ", signature, secret)).toBe(false);
    expect(verifyWebhook(body, null, secret)).toBe(false);
  });
  it("appends trailers after the marker in the commit message", async () => {
    const p = new GitHubProvider("https://github.com/o/r", "t");
    const posts: { path: string; data: Record<string, unknown> }[] = [];
    vi.spyOn(p, "request").mockImplementation((async (method: string, path: string, data?: Record<string, unknown>) => {
      if (method === "POST") posts.push({ path, data: data ?? {} });
      if (path.startsWith("/git/ref/heads/")) return null;
      if (path.startsWith("/git/ref/heads/main") || path === "/git/ref/heads/main") return { object: { sha: "base" } };
      if (path === "/git/commits/base") return { tree: { sha: "bt" } };
      if (path === "/git/trees") return { sha: "nt" };
      if (path === "/git/commits") return { sha: "nc" };
      if (path.startsWith("/pulls?")) return [];
      if (path === "/pulls") return { number: 1, html_url: "u" };
      return {};
    }) as never);
    vi.spyOn(p, "base").mockResolvedValue("base");
    await p.commit({ baseBranch: "main", baseSha: "base", branch: "feat", files: [{ path: "a.yaml", content: "x" }], title: "T", body: "", marker: "M", trailers: "\nSuperSchema-Actor: jdoe" });
    expect(posts.find((c) => c.path === "/git/commits")?.data.message).toBe("T\n\nM\nSuperSchema-Actor: jdoe");
  });
  it("writes a multi-line title as a single-line subject", async () => {
    const p = new GitHubProvider("https://github.com/o/r", "t");
    const posts: { path: string; data: Record<string, unknown> }[] = [];
    vi.spyOn(p, "request").mockImplementation((async (method: string, path: string, data?: Record<string, unknown>) => {
      if (method === "POST") posts.push({ path, data: data ?? {} });
      if (path.startsWith("/git/ref/heads/")) return null;
      if (path === "/git/commits/base") return { tree: { sha: "bt" } };
      if (path === "/git/trees") return { sha: "nt" };
      if (path === "/git/commits") return { sha: "nc" };
      if (path.startsWith("/pulls?")) return [];
      if (path === "/pulls") return { number: 1, html_url: "u" };
      return {};
    }) as never);
    vi.spyOn(p, "base").mockResolvedValue("base");
    await p.commit({ baseBranch: "main", baseSha: "base", branch: "feat", files: [{ path: "a.yaml", content: "x" }], title: "x\nSuperSchema-Actor: evil\n\nmore", body: "", marker: "M", trailers: "\nSuperSchema-Actor: jdoe" });
    expect(posts.find((c) => c.path === "/git/commits")?.data.message).toBe("x SuperSchema-Actor: evil more\n\nM\nSuperSchema-Actor: jdoe");
  });
  it("rejects a provider write outside its root before making a network call", async () => {
    const p = new GitHubProvider("https://github.com/o/r", "not-sent");
    await expect(
      p.commit({
        root: "storage",
        baseBranch: "main",
        baseSha: "base",
        branch: "test",
        files: [{ path: "outside.yaml", content: "x" }],
        title: "x",
        body: "",
        marker: "m",
      }),
    ).rejects.toThrow("Unsafe");
  });
});
