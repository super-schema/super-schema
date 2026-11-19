import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codegenEntry } from "@/lib/codegen/catalog";
import { freezeArtifact } from "@/lib/deployments/artifact";
import { WorkflowSettingsSchema } from "@/lib/deployments/contracts";
const h = vi.hoisted(() => ({ branchExists: vi.fn(), verify: vi.fn(), base: vi.fn(), tree: vi.fn(), readFiles: vi.fn(), deliver: vi.fn(), event: vi.fn() }));
vi.mock("@/lib/deployments/github", () => ({ GitHubClient: class { branchExists = h.branchExists; verify = h.verify; base = h.base; tree = h.tree; readFiles = h.readFiles; deliver = h.deliver; } }));
vi.mock("@/lib/deployments/event-contract", () => ({ prepareEventContract: h.event }));
import { deliverPrepared, prepareDelivery } from "@/lib/deployments/adapters";
const entity = { id: "account", name: "Account", tenant: "tenant", domain: "identity", product: "accounts", schema: "account" };
const bundle = () => freezeArtifact(entity, "avro", { version: 3, status: "published", output: '{"type":"record","name":"Account","fields":[]}', entityVersion: 2, generatedAt: "2026-11-10" });
const files = [{ path: "product-manifest.json", content: '{"version":2}\n' }];
const baseline = [{ path: files[0].path, content: '{"version":1}\n' }];
beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-12T18:30:00Z")); h.branchExists.mockResolvedValue(false); h.verify.mockResolvedValue({}); h.base.mockResolvedValue("base-sha");
  h.tree.mockResolvedValue([{ path: files[0].path, sha: "old-blob", type: "blob", mode: "100644" }]);
  h.readFiles.mockImplementation(async (_base, select: (path: string) => boolean) => baseline.filter((file) => select(file.path)));
  h.event.mockResolvedValue({ files, validation: ["Contract validated"] });
  h.deliver.mockResolvedValue({ outcome: "pr-opened", prNumber: 7 });
});
afterEach(() => { vi.useRealTimers(); });
const prepare = (title = "") => prepareDelivery({ id: "run", method: "git", bundle: bundle(), config: { url: "https://github.com/acme/contracts", baseBranch: "main", supportsIdempotency: false }, settings: WorkflowSettingsSchema.parse({ eventContract: true, title }), revision: 1, environment: "staging" }, { authType: "none" });
it("validates the layout-rendered files with the repository toolkit and adds the files its gates regenerate", async () => {
  const plan = await prepare();
  const V = "schemas/tenant/identity/accounts/account/1.0.0_snapshot";
  expect(plan.files!.map((f) => f.path)).toEqual([`${V}/.superschema/avro.manifest.json`, `${V}/account.schema.avsc`, "product-manifest.json"]);
  expect(h.event).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ files: expect.arrayContaining([expect.objectContaining({ path: `${V}/account.schema.avsc` })]) }));
  expect(plan.validation).toContain("Contract validated");
  expect(plan.fileChanges).toEqual([{ path: `${V}/.superschema/avro.manifest.json`, status: "added" }, { path: `${V}/account.schema.avsc`, status: "added" }, { path: files[0].path, status: "modified", before: baseline[0].content }]);
  expect(plan.settings.title).toBe("Publish account: avro v3 → staging (1.0.0_snapshot)");
  expect(h.deliver).not.toHaveBeenCalled();
  await deliverPrepared("run", "git", plan, { authType: "none" }, "intent");
  expect(h.deliver).toHaveBeenCalledWith(expect.objectContaining({ baseSha: "base-sha", files: plan.files, title: plan.settings.title }));
});
it("requires the schemas/ root for Event Schema Central validation", async () => {
  await expect(prepareDelivery({ id: "run", method: "git", bundle: bundle(), config: { url: "https://github.com/acme/contracts", baseBranch: "main", gitRoot: "contracts", supportsIdempotency: false }, settings: WorkflowSettingsSchema.parse({ eventContract: true }), revision: 1, environment: "staging" }, { authType: "none" })).rejects.toThrow(/schemas\//);
  expect(h.event).not.toHaveBeenCalled();
});
it("uses an edited title in both the preview and submitted PR", async () => {
  const plan = await prepare("Review account contract");
  await deliverPrepared("run", "git", plan, { authType: "none" }, "intent");
  expect(plan.settings.title).toBe("Review account contract");
  expect(h.deliver.mock.calls[0][0].title).toBe("Review account contract");
});
it("refuses execution if every planned file is unchanged", async () => {
  const plan = await prepare();
  plan.fileChanges = plan.files!.map((file) => ({ path: file.path, status: "unchanged" as const, before: file.content }));
  await expect(deliverPrepared("run", "git", plan, { authType: "none" }, "intent")).rejects.toThrow(/no file changes/);
  expect(h.deliver).not.toHaveBeenCalled();
});

it("names the branch <schema>-<contract version>-<YYYY-MM-DD> and appends a counter when that day's name is taken", async () => {
  expect((await prepare()).branch).toBe("account-1.0.0_snapshot-2026-11-12");
  h.branchExists.mockImplementation(async (name: string) => name === "account-1.0.0_snapshot-2026-11-12");
  expect((await prepare()).branch).toBe("account-1.0.0_snapshot-2026-11-12-2");
});
it("writes generic Git files under <root>/<tenant>/<domain>/<product>/<schema>/<version>", async () => {
  h.tree.mockResolvedValue([]);
  const plan = await prepareDelivery({ id: "run", method: "git", bundle: bundle(), config: { url: "https://github.com/acme/contracts", baseBranch: "development", gitRoot: "event-schemas", supportsIdempotency: false }, settings: WorkflowSettingsSchema.parse({}), revision: 1, environment: "development" }, { authType: "none" });
  expect(h.base).toHaveBeenCalledWith("development");
  expect(plan.files!.map((f) => f.path)).toEqual(["event-schemas/tenant/identity/accounts/account/1.0.0_snapshot/.superschema/avro.manifest.json", "event-schemas/tenant/identity/accounts/account/1.0.0_snapshot/account.schema.avsc"]);
});
it("targets the connection's base branch when the branch named after the environment does not exist", async () => {
  h.tree.mockResolvedValue([]);
  h.branchExists.mockImplementation(async (name: string) => name === "main");
  const plan = await prepareDelivery({ id: "run", method: "git", bundle: bundle(), config: { url: "https://github.com/acme/contracts", baseBranch: "dev", supportsIdempotency: false }, settings: WorkflowSettingsSchema.parse({}), revision: 1, environment: "dev", fallbackBaseBranch: "main" }, { authType: "none" });
  expect(h.base).toHaveBeenCalledWith("main");
  expect(plan.connectionConfig.baseBranch).toBe("main");
  expect(plan.validation).toContain("The repository has no dev branch for dev; the PR targets main");
  // An existing environment branch is used as is.
  h.branchExists.mockImplementation(async (name: string) => name === "dev");
  h.base.mockClear();
  const kept = await prepareDelivery({ id: "run", method: "git", bundle: bundle(), config: { url: "https://github.com/acme/contracts", baseBranch: "dev", supportsIdempotency: false }, settings: WorkflowSettingsSchema.parse({}), revision: 1, environment: "dev", fallbackBaseBranch: "main" }, { authType: "none" });
  expect(h.base).toHaveBeenCalledWith("dev");
  expect(kept.connectionConfig.baseBranch).toBe("dev");
});
it("refuses to overwrite a different file another target wrote at the same path", async () => {
  const path = "tenant/identity/accounts/account/1.0.0_snapshot/account.schema.avsc";
  h.tree.mockResolvedValue([{ path, sha: "x", type: "blob", mode: "100644" }]);
  h.readFiles.mockResolvedValue([{ path, content: "other" }]);
  await expect(prepareDelivery({ id: "run", method: "git", bundle: bundle(), config: { url: "https://github.com/acme/contracts", baseBranch: "main", supportsIdempotency: false }, settings: WorkflowSettingsSchema.parse({}), revision: 1, environment: "development" }, { authType: "none" })).rejects.toThrow(/Another target already wrote/);
});

describe("layout files outside the version directory", () => {
  const levels = { tenant: { name: "Tenant" }, domain: { name: "Identity" }, product: { name: "Accounts", owners: { team: "accounts" } }, schema: { kind: "Entity" as const } };
  const address = { entityId: "addr", identity: { tenant: "tenant", domain: "identity", product: "profile", schema: "address" }, version: "1.0.0" };
  const withLayout = () => ({ ...freezeArtifact(entity, "avro", { version: 3, status: "published", output: "", entityVersion: 2, generatedAt: "2026-11-10", primaryFile: "Account.avsc",
    files: [{ path: "Account.avsc", content: '{"name":"Account"}', entityId: "account", target: "avro" }, { path: "Address.avsc", content: '{"name":"Address"}', entityId: "addr", target: "avro" }] }), layout: { levels, references: [address] } });
  const run = () => prepareDelivery({ id: "run", method: "git", bundle: withLayout(), config: { url: "https://github.com/acme/contracts", baseBranch: "main", gitRoot: "schemas", supportsIdempotency: false }, settings: WorkflowSettingsSchema.parse({}), revision: 1, environment: "development" }, { authType: "none" });
  const product = "schemas/tenant/identity/accounts/accounts.product.yaml";
  const tenantFile = "schemas/tenant/tenant.tenant.yaml";

  it("merges an existing level file, keeping keys Super Schema does not manage, and leaves unchanged ones out", async () => {
    const tenantText = "version: 1.0.0\nkind: Tenant\nname: Tenant\n";
    const existingFiles = [{ path: product, content: "version: 1.0.0\nkind: Product\nname: Old\ncriticalityTier: 1\n" }, { path: tenantFile, content: tenantText }];
    h.tree.mockResolvedValue(existingFiles.map((f) => ({ path: f.path, sha: "s", type: "blob", mode: "100644" })));
    h.readFiles.mockImplementation(async (_b, select: (p: string) => boolean) => existingFiles.filter((f) => select(f.path)));
    const plan = await run();
    const merged = plan.files!.find((f) => f.path === product)!.content;
    expect(merged).toContain("criticalityTier: 1");
    expect(merged).toContain("name: Accounts");
    expect(merged).toContain("team: accounts");
    expect(plan.files!.some((f) => f.path === tenantFile)).toBe(false);
    expect(plan.files!.some((f) => f.path === "schemas/tenant/identity/identity.domain.yaml")).toBe(true);
  });

  it("does not rewrite a referenced contract that already exists", async () => {
    const refPayload = "schemas/tenant/identity/profile/address/1.0.0/address.schema.avsc";
    h.tree.mockResolvedValue([{ path: refPayload, sha: "r", type: "blob", mode: "100644" }]);
    const plan = await run();
    expect(plan.files!.some((f) => f.path.includes("/profile/address/"))).toBe(false);
    expect(plan.validation).toContain("Referenced contract schemas/tenant/identity/profile/address/1.0.0 already present; not rewritten");
  });

  it("I4: writes only the reference files the destination lacks, never merging an existing schema file", async () => {
    const refConfig = "schemas/tenant/identity/profile/address/address.yaml";
    const existingFiles = [{ path: refConfig, content: "version: 1.0.0\nkind: Entity\ncodegen:\n  packages:\n    java: com.acme.address\n" }];
    h.tree.mockResolvedValue(existingFiles.map((f) => ({ path: f.path, sha: "s", type: "blob", mode: "100644" })));
    h.readFiles.mockImplementation(async (_b, select: (p: string) => boolean) => existingFiles.filter((f) => select(f.path)));
    const plan = await run();
    expect(plan.files!.some((f) => f.path === refConfig)).toBe(false);
    expect(plan.files!.map((f) => f.path)).toContain("schemas/tenant/identity/profile/address/1.0.0/address.schema.avsc");
  });

  it("I6: a schema's own deployment supersedes a contract a referencing schema wrote for it", async () => {
    const V = "schemas/tenant/identity/accounts/account/1.0.0_snapshot";
    const existingFiles = [{ path: `${V}/account.schema.avsc`, content: '{"name":"Account","old":true}' }, { path: `${V}/.superschema/avro.reference.json`, content: "{}" }];
    h.tree.mockResolvedValue(existingFiles.map((f) => ({ path: f.path, sha: "s", type: "blob", mode: "100644" })));
    h.readFiles.mockImplementation(async (_b, select: (p: string) => boolean) => existingFiles.filter((f) => select(f.path)));
    const plan = await prepareDelivery({ id: "run", method: "git", bundle: withLayout(), config: { url: "https://github.com/acme/contracts", baseBranch: "main", gitRoot: "schemas", supportsIdempotency: false }, settings: WorkflowSettingsSchema.parse({}), revision: 1, environment: "development" }, { authType: "none" });
    expect(plan.fileChanges!.find((c) => c.path === `${V}/account.schema.avsc`)!.status).toBe("modified");
    // Without the marker, a different file at that path is still refused.
    existingFiles.pop();
    h.tree.mockResolvedValue(existingFiles.map((f) => ({ path: f.path, sha: "s", type: "blob", mode: "100644" })));
    await expect(run()).rejects.toThrow(/Another target already wrote/);
  });

  it("adds a missing referenced contract and accepts an identical re-delivery", async () => {
    h.tree.mockResolvedValue([]);
    const first = await run();
    expect(first.files!.map((f) => f.path)).toContain("schemas/tenant/identity/profile/address/1.0.0/address.schema.avsc");
    const delivered = first.files!;
    h.tree.mockResolvedValue(delivered.map((f) => ({ path: f.path, sha: "s", type: "blob", mode: "100644" })));
    h.readFiles.mockImplementation(async (_b, select: (p: string) => boolean) => delivered.filter((f) => select(f.path)));
    const again = await run();
    expect(again.fileChanges!.every((c) => c.status === "unchanged")).toBe(true);
  });
});

describe("Event Schema Central level keys", () => {
  const P = "schemas/acme/identity/accounts";
  const levels = { tenant: { name: "Acme" }, domain: { name: "Identity", ownerTeam: "identity-team" }, product: { name: "Accounts", owners: { team: "accounts-team" }, tier: "TIER_2" }, schema: { kind: "Event" as const } };
  const eventBundle = (product = levels.product) => ({ ...freezeArtifact({ ...entity, tenant: "acme" }, "avro", { version: 3, status: "published", output: "{}", entityVersion: 2, generatedAt: "2026-11-10" }),
    subjectKind: "event" as const, versionLabel: "1.0.0", format: "asyncapi", primaryFile: "asyncapi.yaml", files: [{ path: "asyncapi.yaml", content: "asyncapi: 3.0.0\n" }],
    layout: { levels: { ...levels, product }, eventFormat: "json-schema" as const } });
  const run = (b = eventBundle()) => prepareDelivery({ id: "run", method: "git", bundle: b, config: { url: "https://github.com/acme/contracts", baseBranch: "main", supportsIdempotency: false }, settings: WorkflowSettingsSchema.parse({ eventContract: true }), revision: 1, environment: "staging" }, { authType: "none" });
  const fileOf = (plan: Awaited<ReturnType<typeof run>>, path: string) => plan.files!.find((f) => f.path === path)?.content;

  it("writes ESC's required keys into the level files the PR creates", async () => {
    h.tree.mockResolvedValue([]);
    h.event.mockImplementation(async (_c, plan: { files: unknown[] }) => ({ files: [], validation: [], seen: plan.files }));
    const plan = await run();
    expect(fileOf(plan, "schemas/acme/acme.tenant.yaml")).toBe("version: 1.0.0\nkind: Tenant\ndisplayName: Acme\nname: Acme\n");
    expect(fileOf(plan, "schemas/acme/identity/identity.domain.yaml")).toContain("ownership:\n  team: identity-team\n");
    expect(fileOf(plan, `${P}/accounts.product.yaml`)).toBe([
      "version: 1.0.0", "kind: Product", "displayName: Accounts", "ownership:", "  team: accounts-team", "criticalityTier: 2",
      "payload:", "  schemaFormat: application/schema+json;version=2020-12", "schemaPolicy:", "  validity: FULL", "  compatibility: BACKWARD_TRANSITIVE",
      "name: Accounts", "owners:", "  team: accounts-team", "tier: TIER_2", "",
    ].join("\n"));
  });

  it("refuses to create a product file without the values ESC requires, naming each one", async () => {
    h.tree.mockResolvedValue([]);
    await expect(run(eventBundle({ name: "Accounts", owners: { team: "" }, tier: "Gold" }))).rejects.toThrow(/owner team for product Accounts.*; .*criticality tier from 1 to 4 for product Accounts: the tier "Gold"/);
  });

  it("keeps an existing product file's own ESC keys and does not require the missing values", async () => {
    const existing = { path: `${P}/accounts.product.yaml`, content: "version: 1.0.0\nkind: Product\ndisplayName: Accounts (ESC)\ncriticalityTier: 1\n" };
    h.tree.mockResolvedValue([{ path: existing.path, sha: "s", type: "blob", mode: "100644" }]);
    h.readFiles.mockImplementation(async (_b, select: (p: string) => boolean) => [existing].filter((f) => select(f.path)));
    const plan = await run(eventBundle({ name: "Accounts", owners: { team: "" }, tier: "Gold" }));
    const merged = fileOf(plan, existing.path)!;
    expect(merged).toContain("displayName: Accounts (ESC)");
    expect(merged).toContain("criticalityTier: 1");
    expect(merged).not.toContain("schemaPolicy");
  });

  it("writes no ESC keys without Event Schema Central validation", async () => {
    h.tree.mockResolvedValue([]);
    const plan = await prepareDelivery({ id: "run", method: "git", bundle: eventBundle(), config: { url: "https://github.com/acme/contracts", baseBranch: "main", gitRoot: "schemas", supportsIdempotency: false }, settings: WorkflowSettingsSchema.parse({}), revision: 1, environment: "staging" }, { authType: "none" });
    expect(fileOf(plan, `${P}/accounts.product.yaml`)).not.toContain("displayName");
  });
});

describe("generated code in Git PR plans", () => {
  const eventBundle = () => ({ ...bundle(), subjectKind: "event" as const, versionLabel: "1.2.0", format: "asyncapi", primaryFile: "asyncapi.yaml", files: [{ path: "asyncapi.json", content: "{}\n" }, { path: "asyncapi.yaml", content: "asyncapi: 3.0.0\n" }] });
  const runner = { availability: vi.fn(), run: vi.fn(async () => ({ files: [{ path: "src/Main.java", content: "class Main {}\n" }], skippedBinary: [] })) };
  const codegen = () => ({ selection: [{ entry: codegenEntry("code")!, options: { role: "provider", style: "imperative", apiPackage: "a.b", modelPackage: "a.b.m" } }], runner, sourceDateEpoch: 1 });
  const prepareGeneric = (b: ReturnType<typeof bundle>, withCodegen = true) => prepareDelivery({ id: "run", method: "git", bundle: b, config: { url: "https://github.com/acme/contracts", baseBranch: "main", supportsIdempotency: false }, settings: WorkflowSettingsSchema.parse({ contractVersion: "1.2.0" }), revision: 1, environment: "staging", ...(withCodegen ? { codegen: codegen() } : {}) }, { authType: "none" });

  it("adds generated files and their manifest to the plan, diffed like schema files", async () => {
    h.tree.mockResolvedValue([]);
    const plan = await prepareGeneric(eventBundle());
    const root = "tenant/identity/accounts/account/1.2.0";
    expect(plan.files!.map((f) => f.path)).toEqual([`${root}/.superschema/asyncapi.manifest.json`, `${root}/generated/account.event.yaml`, `${root}/generated/java/src/Main.java`, `${root}/.superschema/codegen.manifest.json`]);
    expect(plan.fileChanges!.every((c) => c.status === "added")).toBe(true);
    expect(plan.validation).toContain("Generated 1 file with Code generator " + codegenEntry("code")!.version);
    expect(runner.run).toHaveBeenCalledWith(expect.objectContaining({ asyncapiYaml: "asyncapi: 3.0.0\n", sourceDateEpoch: 1 }));
  });

  it("refuses a different generated set at an existing contract version", async () => {
    const root = "tenant/identity/accounts/account/1.2.0";
    h.tree.mockResolvedValue([{ path: `${root}/.superschema/asyncapi.manifest.json`, sha: "m", type: "blob", mode: "100644" }]);
    h.readFiles.mockResolvedValue([]);
    await expect(prepareGeneric(eventBundle())).rejects.toThrow(/already contains different artifacts/);
  });

  it("never runs generators for entity bundles", async () => {
    runner.run.mockClear();
    await prepareGeneric(bundle());
    expect(runner.run).not.toHaveBeenCalled();
  });
});
