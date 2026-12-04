import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codegenEntry } from "@/lib/codegen/catalog";
import { freezeArtifact } from "@/lib/deployments/artifact";
import { DeliveryError, WorkflowSettingsSchema } from "@/lib/deployments/contracts";
const h = vi.hoisted(() => ({ branchExists: vi.fn(), verify: vi.fn(), base: vi.fn(), tree: vi.fn(), readFiles: vi.fn(), deliver: vi.fn(), ensureBranch: vi.fn(), event: vi.fn(), append: vi.fn() }));
vi.mock("@/lib/deployments/github", () => ({ GitHubClient: class { branchExists = h.branchExists; verify = h.verify; base = h.base; tree = h.tree; readFiles = h.readFiles; deliver = h.deliver; ensureBranch = h.ensureBranch; appendToPullRequest = (...a: unknown[]) => h.append(...a); } }));
vi.mock("@/lib/deployments/event-contract", () => ({ prepareEventContract: h.event }));
import { deliverPrepared, gitPreviewStillCurrent, prepareDelivery } from "@/lib/deployments/adapters";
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
  expect(plan.settings.title).toBe("Account: 1.0.0_snapshot → staging");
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
it("plans a custom base branch as a dead end, creating it from the environment's branch when the repository lacks it", async () => {
  h.tree.mockResolvedValue([]);
  h.base.mockImplementation(async (branch: string) => `${branch}-head`);
  const custom = () => prepareDelivery({ id: "run", method: "git", bundle: bundle(), config: { url: "https://github.com/acme/contracts", baseBranch: "feature/try", supportsIdempotency: false }, settings: WorkflowSettingsSchema.parse({}), revision: 1, environment: "dev", customBase: { branch: "feature/try", from: "dev" } }, { authType: "none" });
  const plan = await custom();
  expect(plan).toMatchObject({ customBaseBranch: "feature/try", createBaseBranch: { from: "dev" }, baseSha: "dev-head" });
  expect(plan.validation).toEqual(expect.arrayContaining(["Custom base branch feature/try: a merge there does not put the version on dev, and nothing is promoted from it", "The repository has no feature/try branch; the delivery creates it from dev"]));
  const receipt = await deliverPrepared("run", "git", plan, { authType: "none" }, "intent");
  expect(h.ensureBranch).toHaveBeenCalledWith("feature/try", "dev-head");
  expect(h.deliver).toHaveBeenCalledWith(expect.objectContaining({ baseBranch: "feature/try", baseSha: "dev-head" }));
  expect(receipt).toMatchObject({ prNumber: 7, customBaseBranch: "feature/try" });
  // An existing custom branch is used as it is: nothing to create, still a dead end.
  h.branchExists.mockImplementation(async (name: string) => name === "feature/try");
  h.ensureBranch.mockClear();
  const existing = await custom();
  expect(existing).toMatchObject({ customBaseBranch: "feature/try", baseSha: "feature/try-head" });
  expect(existing.createBaseBranch).toBeUndefined();
  await deliverPrepared("run", "git", existing, { authType: "none" }, "intent");
  expect(h.ensureBranch).not.toHaveBeenCalled();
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
    const domainFile = "schemas/tenant/identity/identity.domain.yaml";
    const existingFiles = [{ path: product, content: "version: 1.0.0\nkind: Product\nname: Old\ncriticalityTier: 1\n" }, { path: tenantFile, content: tenantText }, { path: domainFile, content: "version: 1.0.0\nkind: Domain\nname: Old\nteam: id\n" }];
    h.tree.mockResolvedValue(existingFiles.map((f) => ({ path: f.path, sha: "s", type: "blob", mode: "100644" })));
    h.readFiles.mockImplementation(async (_b, select: (p: string) => boolean) => existingFiles.filter((f) => select(f.path)));
    const plan = await run();
    const merged = plan.files!.find((f) => f.path === product)!.content;
    expect(merged).toContain("criticalityTier: 1");
    expect(merged).toContain("name: Accounts");
    expect(merged).toContain("team: accounts");
    expect(plan.files!.some((f) => f.path === tenantFile)).toBe(false);
    // A level file without configuration is never created, but the repository's copy is kept in sync.
    expect(plan.files!.find((f) => f.path === domainFile)!.content).toBe("version: 1.0.0\nkind: Domain\nname: Identity\nteam: id\n");
    expect(plan.files!.find((f) => f.path.endsWith("account/account.yaml"))?.content).toBe("version: 1.0.0\nkind: Entity\n");
  });

  it("creates only the level files that carry configuration", async () => {
    h.tree.mockResolvedValue([]);
    const plan = await run();
    // The product carries configuration; an entity's schema file always does (`kind: Entity`).
    expect(plan.files!.filter((f) => /\.(?:tenant|domain|product)\.yaml$|\/account\.yaml$/.test(f.path)).map((f) => f.path)).toEqual([expect.stringMatching(/\/account\/account\.yaml$/), product]);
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

describe("generated code in Git PR plans", () => {
  const eventBundle = () => ({ ...bundle(), subjectKind: "event" as const, versionLabel: "1.2.0", format: "asyncapi", primaryFile: "asyncapi.yaml", files: [{ path: "asyncapi.json", content: "{}\n" }, { path: "asyncapi.yaml", content: "asyncapi: 3.0.0\n" }] });
  const runner = { availability: vi.fn(), run: vi.fn(async () => ({ files: [{ path: "src/Main.java", content: "class Main {}\n" }], skippedBinary: [] })) };
  const java = { entry: codegenEntry("code")!, options: { role: "provider", style: "imperative", apiPackage: "a.b", modelPackage: "a.b.m" } };
  const codegen = (selection: { entry: NonNullable<ReturnType<typeof codegenEntry>>; options: Record<string, string | boolean> }[] = [java]) => ({ selection, runner, sourceDateEpoch: 1 });
  const prepareGeneric = (b: ReturnType<typeof bundle>, withCodegen = true) => prepareDelivery({ id: "run", method: "git", bundle: b, config: { url: "https://github.com/acme/contracts", baseBranch: "main", supportsIdempotency: false }, settings: WorkflowSettingsSchema.parse({ contractVersion: "1.2.0" }), revision: 1, environment: "staging", ...(withCodegen ? { codegen: codegen() } : {}) }, { authType: "none" });

  it("adds generated files and their manifest to the plan, diffed like schema files", async () => {
    h.tree.mockResolvedValue([]);
    const plan = await prepareGeneric(eventBundle());
    const root = "tenant/identity/accounts/account/1.2.0";
    expect(plan.files!.map((f) => f.path)).toEqual([`${root}/generated/asyncapi/account.event.yaml`, `${root}/generated/java/src/Main.java`, `${root}/.superschema/codegen.manifest.json`]);
    expect(plan.fileChanges!.every((c) => c.status === "added")).toBe(true);
    expect(plan.validation).toContain("Generated 1 file with Java code generation " + codegenEntry("code")!.version);
    expect(runner.run).toHaveBeenCalledWith(expect.objectContaining({ asyncapiYaml: "asyncapi: 3.0.0\n", sourceDateEpoch: 1 }));
  });

  it("refuses a different generated set at an existing contract version", async () => {
    const root = "tenant/identity/accounts/account/1.2.0";
    // The event's generated document marks the delivered version.
    h.tree.mockResolvedValue([{ path: `${root}/generated/asyncapi/account.event.yaml`, sha: "m", type: "blob", mode: "100644" }]);
    h.readFiles.mockResolvedValue([]);
    await expect(prepareGeneric(eventBundle())).rejects.toThrow(/already contains different artifacts/);
  });

  it("still prepares the PR when code generation fails, without generated code, and says why", async () => {
    h.tree.mockResolvedValue([]);
    runner.run.mockRejectedValueOnce(new DeliveryError("Java code generation failed: missing package"));
    const plan = await prepareGeneric(eventBundle());
    expect(plan.files!.map((f) => f.path)).toEqual(["tenant/identity/accounts/account/1.2.0/generated/asyncapi/account.event.yaml"]);
    expect(plan.codegenSkipped).toBe("Code generation failed: Java code generation (failed: missing package); this PR carries the contract without generated code");
    expect(plan.validation).toContain(plan.codegenSkipped);
  });

  it("keeps the code of the generators that worked when another fails, and names the one skipped", async () => {
    h.tree.mockResolvedValue([]);
    runner.run.mockImplementationOnce(async () => ({ files: [{ path: "src/Main.java", content: "class Main {}\n" }], skippedBinary: [] }))
      .mockRejectedValueOnce(new DeliveryError("Python models · Modelina failed: no models"));
    const plan = await prepareDelivery({ id: "run", method: "git", bundle: eventBundle(), config: { url: "https://github.com/acme/contracts", baseBranch: "main", supportsIdempotency: false }, settings: WorkflowSettingsSchema.parse({ contractVersion: "1.2.0" }), revision: 1, environment: "staging", codegen: codegen([java, { entry: codegenEntry("modelina-python")!, options: {} }]) }, { authType: "none" });
    const root = "tenant/identity/accounts/account/1.2.0";
    expect(plan.files!.map((f) => f.path)).toEqual([`${root}/generated/asyncapi/account.event.yaml`, `${root}/generated/java/src/Main.java`, `${root}/.superschema/codegen.manifest.json`]);
    expect(plan.codegenSkipped).toBe("Skipped Python models · Modelina (failed: no models); this PR carries the other generators' code");
    expect(plan.validation).toContain("Skipped Python models · Modelina: failed: no models; its code is not in this PR");
  });

  it("says so when only the generated code differs at a released version", async () => {
    const root = "tenant/identity/accounts/account/1.2.0";
    const planned = await (h.tree.mockResolvedValue([]), prepareGeneric(eventBundle()));
    const existing = planned.files!.map((f) => (f.path.endsWith("Main.java") ? { ...f, content: "class Other {}\n" } : f));
    h.tree.mockResolvedValue(existing.map((f) => ({ path: f.path, sha: f.path, type: "blob", mode: "100644" })));
    h.readFiles.mockImplementation(async (_b, select: (p: string) => boolean) => existing.filter((f) => select(f.path)));
    await expect(prepareGeneric(eventBundle())).rejects.toThrow(/Version 1\.2\.0 is already in the repository with other generated code/);
    expect(existing.some((f) => f.path === `${root}/generated/asyncapi/account.event.yaml`)).toBe(true);
  });

  it("replaces an event snapshot folder: changed files are modified, files it no longer has are deleted", async () => {
    const root = "tenant/identity/accounts/account/1.2.0_snapshot";
    const at = (path: string) => ({ path, sha: path, type: "blob", mode: "100644" });
    h.tree.mockResolvedValue([at(`${root}/generated/asyncapi/account.event.yaml`), at(`${root}/account.old-message.example.yaml`), at("tenant/identity/accounts/other/1.0.0/x.yaml")]);
    h.readFiles.mockImplementation(async (_b, select: (p: string) => boolean) => [{ path: `${root}/generated/asyncapi/account.event.yaml`, content: "old\n" }].filter((f) => select(f.path)));
    const plan = await prepareDelivery({ id: "run", method: "git", bundle: { ...eventBundle(), versionLabel: "1.2.0_snapshot" }, config: { url: "https://github.com/acme/contracts", baseBranch: "main", supportsIdempotency: false }, settings: WorkflowSettingsSchema.parse({ contractVersion: "1.2.0_snapshot" }), revision: 1, environment: "development" }, { authType: "none" });
    expect(plan.fileChanges).toContainEqual(expect.objectContaining({ path: `${root}/generated/asyncapi/account.event.yaml`, status: "modified" }));
    expect(plan.fileChanges!.filter((c) => c.status === "deleted")).toEqual([{ path: `${root}/account.old-message.example.yaml`, status: "deleted" }]);
    expect(plan.validation).toContain("Replaces snapshot 1.2.0_snapshot; removes 1 file it no longer has");
  });

  it("never runs generators for entity bundles", async () => {
    runner.run.mockClear();
    await prepareGeneric(bundle());
    expect(runner.run).not.toHaveBeenCalled();
  });
});

describe("gitPreviewStillCurrent: a stored preview is reused only while the repository matches it", () => {
  const creds = { authType: "none" } as const;
  it("is current while the base head and the free PR branch are unchanged", async () => {
    const plan = await prepare();
    expect(await gitPreviewStillCurrent(plan, "main", creds)).toBe(true);
    expect(h.base).toHaveBeenLastCalledWith("main");
  });
  it("is stale once the base branch moved or the PR branch was taken", async () => {
    const plan = await prepare();
    h.base.mockResolvedValueOnce("newer-sha");
    expect(await gitPreviewStillCurrent(plan, "main", creds)).toBe(false);
    h.branchExists.mockImplementation(async (b: string) => b === plan.branch);
    expect(await gitPreviewStillCurrent(plan, "main", creds)).toBe(false);
  });
  it("is stale once the branch it fell back from exists, or the custom base it would create exists", async () => {
    const plan = await prepare();
    h.branchExists.mockImplementation(async (b: string) => b === "staging");
    expect(await gitPreviewStillCurrent({ ...plan, connectionConfig: { ...plan.connectionConfig, baseBranch: "main" } }, "staging", creds)).toBe(false);
    h.branchExists.mockImplementation(async (b: string) => b === "my-base");
    expect(await gitPreviewStillCurrent({ ...plan, customBaseBranch: "my-base", createBaseBranch: { from: "main" } }, "my-base", creds)).toBe(false);
  });
  it("never reuses a PR append, or a plan without a base commit", async () => {
    const plan = await prepare();
    expect(await gitPreviewStillCurrent({ ...plan, pullRequest: { number: 3, headSha: "h" } }, "main", creds)).toBe(false);
    expect(await gitPreviewStillCurrent({ ...plan, baseSha: undefined }, "main", creds)).toBe(false);
  });
});

describe("product access file", () => {
  const ACCESS = "event-schemas/tenant/identity/accounts/.config/access.yaml";
  const TEXT = "apiVersion: superschema.io/v1\nkind: ProductAccess\nrequiredRoles:\n  - roles/a\n";
  const withRoles = (requiredRoles: string[]) => ({ ...bundle(), layout: { levels: { tenant: { name: "T" }, domain: { name: "D" }, product: { name: "Accounts", requiredRoles }, schema: { kind: "Entity" as const } } } });
  const run = (roles: string[], destination?: string) => {
    h.tree.mockResolvedValue(destination === undefined ? [] : [{ path: ACCESS, sha: "x", type: "blob", mode: "100644" }]);
    h.readFiles.mockImplementation(async (_b: string, select: (p: string) => boolean) => (destination !== undefined && select(ACCESS) ? [{ path: ACCESS, content: destination }] : []));
    return prepareDelivery({ id: "run", method: "git", bundle: withRoles(roles), config: { url: "https://github.com/acme/contracts", baseBranch: "main", gitRoot: "event-schemas", supportsIdempotency: false }, settings: WorkflowSettingsSchema.parse({}), revision: 1, environment: "staging" }, { authType: "none" });
  };
  it("adds the file when the destination lacks it", async () => {
    const plan = await run(["roles/a"]);
    expect(plan.files!.find((f) => f.path === ACCESS)?.content).toBe(TEXT);
  });
  it("leaves it out of the PR when the destination already has identical content", async () => {
    const plan = await run(["roles/a"], TEXT);
    expect(plan.files!.some((f) => f.path === ACCESS)).toBe(false);
    expect(plan.fileChanges!.some((f) => f.path === ACCESS)).toBe(false);
  });
  it("rewrites a different copy at the destination", async () => {
    const plan = await run(["roles/a"], "other\n");
    expect(plan.fileChanges).toContainEqual({ path: ACCESS, status: "modified", before: "other\n" });
  });
  it("deletes the destination's file when the roles were emptied", async () => {
    const plan = await run([], TEXT);
    expect(plan.fileChanges).toContainEqual({ path: ACCESS, status: "deleted" });
    await deliverPrepared("run", "git", plan, { authType: "none" }, "intent");
    expect(h.deliver).toHaveBeenCalledWith(expect.objectContaining({ deletions: [ACCESS] }));
  });
  it("never deletes or rewrites the destination's file when the layout has no levels (roles unknown)", async () => {
    h.tree.mockResolvedValue([{ path: ACCESS, sha: "x", type: "blob", mode: "100644" }]);
    h.readFiles.mockImplementation(async (_b: string, select: (p: string) => boolean) => (select(ACCESS) ? [{ path: ACCESS, content: TEXT }] : []));
    const plan = await prepareDelivery({ id: "run", method: "git", bundle: bundle(), config: { url: "https://github.com/acme/contracts", baseBranch: "main", gitRoot: "event-schemas", supportsIdempotency: false }, settings: WorkflowSettingsSchema.parse({}), revision: 1, environment: "staging" }, { authType: "none" });
    expect(plan.fileChanges!.some((f) => f.path === ACCESS)).toBe(false);
    expect(plan.files!.some((f) => f.path === ACCESS)).toBe(false);
  });
  it("passes the deletion to appendToPullRequest for an existing open PR", async () => {
    const plan = await run([], TEXT);
    const append = h.append.mockResolvedValue({ outcome: "pr-updated", prNumber: 9 });
    await deliverPrepared("run", "git", { ...plan, pullRequest: { number: 9, headSha: "head" } }, { authType: "none" }, "intent");
    expect(append).toHaveBeenCalledWith(expect.objectContaining({ prNumber: 9, deletions: [ACCESS] }));
    expect(h.deliver).not.toHaveBeenCalled();
  });
  it("does nothing when roles are empty and the destination has no file", async () => {
    const plan = await run([]);
    expect(plan.fileChanges!.some((f) => f.path === ACCESS)).toBe(false);
    expect(plan.files!.some((f) => f.path === ACCESS)).toBe(false);
  });
});
