// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaPGlite } from "@/lib/pglite-adapter";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";
import type { ServiceContext } from "@/types/service-context";
import { assign } from "../../helpers/access-mocks";

const h = vi.hoisted(() => ({
  db: null as unknown as PrismaClient,
  save: vi.fn(),
  saveLevel: vi.fn(),
  read: vi.fn(),
  codegen: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: new Proxy({}, { get(_t, key) { const v = Reflect.get(h.db, key); return typeof v === "function" ? v.bind(h.db) : v; } }),
}));
vi.mock("@/services/gitops/config-drafts", () => ({ saveConfigDraft: h.save, saveLevelDraft: h.saveLevel, readConfigBody: h.read, requireIndexedRepository: async () => undefined }));
vi.mock("@/services/gitops/content-store", () => ({ tenantBinding: async (tenantId: string) => ({ id: `binding-${tenantId}` }) }));
vi.mock("@/services/governance/codegen-packages-in-git", () => ({ draftSchemaPackage: h.codegen }));
vi.mock("@/lib/webhook-transport", async (orig) => ({ ...(await orig<typeof import("@/lib/webhook-transport")>()), refuseEndpointUrl: vi.fn(async () => null) }));
vi.mock("@/lib/gitops/canonical", async (orig) => ({ ...(await orig<typeof import("@/lib/gitops/canonical")>()), validateDocument: (d: unknown) => d }));
vi.mock("@/lib/active-tenant", () => ({ getActiveTenantId: async () => "git" }));
// Rederiving field values reads a lot of unrelated rows; a Git draft changes none, and the database-backed path is not under test here.
vi.mock("@/services/metadata-rederive.service", () => ({ rederiveTenant: vi.fn(async () => undefined) }));

import { createMetadataAttribute, deleteMetadataAttribute, updateMetadataAttribute } from "@/services/metadata-attribute.service";
import { installMetadataPack, uninstallMetadataPack } from "@/services/metadata-pack.service";
import { createFieldDictionaryEntry, dictionaryFormOptions, deleteFieldDictionaryEntry, updateFieldDictionaryEntry } from "@/services/field-dictionary.service";
import { createEndpoint, deleteEndpoint, updateEndpoint } from "@/services/webhook.service";
import { updateTenantDetails, updateTenantSchemaPolicy } from "@/services/tenant-details.service";
import { saveEventAuthoringConfiguration } from "@/services/events/event-authoring.service";
import { saveCodegenPackageOverride } from "@/services/codegen-packages.service";
import { getClassificationLevels, updateClassification, deleteClassification } from "@/services/classification-taxonomy.service";
import { loadCustomClassMap } from "@/services/classification-scale.service";
import { applyEnterpriseImport, previewEnterpriseImport } from "@/services/standard-library.service";
import { getProductTiers } from "@/services/product.service";
import { METADATA_PACKS } from "@/lib/metadata-attributes/packs";

let pg: PGlite;
const ctx = (tenantId = "git"): ServiceContext => ({ userId: "actor", userRole: "ADMIN", assignments: [assign.global()], tenantId, prisma: h.db });
const DRAFT = { id: "cs-1", state: "DRAFT" };
const lastDraft = () => h.save.mock.calls.at(-1)![0];
const asData = <T,>(r: { success: boolean; data?: unknown }) => (r as { success: true; data: T }).data;
const valueSchema = { type: "string" as const };
const attribute = (key: string, over: Record<string, unknown> = {}) => ({ key, label: key, valueSchema, targets: ["field"], ...over });
const entry = (number: number, over: Record<string, unknown> = {}) => ({ label: "L", description: "", valueSchema, targets: ["field"], scope: "schema", placement: "field", requiredWhen: "never", protobufOptionNumber: number, ...over });
const bodies = (files: Record<string, unknown>) => h.read.mockImplementation(async (_scope: unknown, kind: string) => files[kind]);

beforeAll(async () => {
  vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 5).toString("base64"));
  pg = new PGlite();
  await applyPgliteMigrations(pg);
  h.db = new PrismaClient({ adapter: new PrismaPGlite(pg) });
  await h.db.user.create({ data: { id: "actor", email: "actor@example.test" } });
}, 120000);
afterAll(async () => { await h.db?.$disconnect(); await pg?.close(); vi.unstubAllEnvs(); });

/** Runs `run` with the tenant database-backed: rows of configuration are what a projection would have written (the guard refuses them in Git mode). */
async function seed<T>(run: () => Promise<T>): Promise<T> {
  await h.db.tenant.update({ where: { id: "git" }, data: { contentStorage: "database" } });
  try { return await run(); } finally { await h.db.tenant.update({ where: { id: "git" }, data: { contentStorage: "git" } }); }
}

beforeEach(async () => {
  h.save.mockReset().mockResolvedValue(DRAFT);
  h.saveLevel.mockReset().mockResolvedValue(DRAFT);
  h.read.mockReset().mockResolvedValue(undefined);
  h.codegen.mockReset().mockResolvedValue({ draft: DRAFT });
  await h.db.tenant.updateMany({ data: { contentStorage: "database" } });
  for (const clear of [
    () => h.db.codegenPackageOverride.deleteMany(), () => h.db.eventSpec.deleteMany(), () => h.db.field.deleteMany(), () => h.db.entity.deleteMany(),
    () => h.db.metadataAttributeDefinition.deleteMany(), () => h.db.fieldDictionaryEntry.deleteMany(), () => h.db.webhookEndpoint.deleteMany(),
    () => h.db.tenantSecret.deleteMany(), () => h.db.deploymentConnection.deleteMany(), () => h.db.gitCanonicalDocument.deleteMany(), () => h.db.tenantGitBinding.deleteMany(),
    () => h.db.productTier.deleteMany({ where: { tenantId: { not: null } } }), () => h.db.classificationLevel.deleteMany({ where: { tenantId: { not: null } } }),
    () => h.db.product.deleteMany(), () => h.db.domain.deleteMany(), () => h.db.tenant.deleteMany(),
  ]) await clear();
  for (const [id, contentStorage] of [["git", "git"], ["db", "database"]] as const) {
    await h.db.tenant.create({ data: { id, name: id, slug: id, schemaPolicy: { compatibility: "BACKWARD" } } });
    await h.db.domain.create({ data: { id: `${id}-domain`, tenantId: id, name: "Identity", slug: "identity" } });
    await h.db.product.create({ data: { id: `${id}-product`, domainId: `${id}-domain`, name: "Accounts", slug: "accounts" } });
    await h.db.tenant.update({ where: { id }, data: { contentStorage } });
  }
});

describe("metadata attributes draft Attributes in a Git-mode tenant", () => {
  it("create takes max(assigned, reserved, 49999) + 1 from the current body and writes no row", async () => {
    const r = await createMetadataAttribute("git", attribute("x-first"), ctx());
    expect(asData<{ draft: unknown }>(r)).toEqual({ draft: DRAFT });
    expect(lastDraft()).toMatchObject({ tenantId: "git", kind: "Attributes", body: { reserved: [], attributes: { "x-first": { label: "x-first", protobufOptionNumber: 50000, scope: "schema", placement: "field", requiredWhen: "never" } } } });
    expect(await h.db.metadataAttributeDefinition.count({ where: { tenantId: "git" } })).toBe(0);
  });

  it("create after a reserved number skips it", async () => {
    bodies({ Attributes: { attributes: { "x-a": entry(50000) }, reserved: [50001, 50002] } });
    await createMetadataAttribute("git", attribute("x-b"), ctx());
    expect(lastDraft().body.attributes["x-b"].protobufOptionNumber).toBe(50003);
    expect(lastDraft().body.attributes["x-a"].protobufOptionNumber).toBe(50000);
  });

  it("a create past the last option number is refused as exhausted, and a duplicate key as a duplicate", async () => {
    bodies({ Attributes: { attributes: { "x-a": entry(99999) }, reserved: [] } });
    const full = await createMetadataAttribute("git", attribute("x-b"), ctx());
    expect(full).toMatchObject({ success: false, error: { code: "PROTOBUF_OPTION_NUMBERS_EXHAUSTED" } });
    const twice = await createMetadataAttribute("git", attribute("x-a"), ctx());
    expect(twice).toMatchObject({ success: false, error: { code: "DUPLICATE_KEY" } });
    expect(h.save).not.toHaveBeenCalled();
  });

  it("update keeps the option number and a rename moves the entry", async () => {
    await seed(() => h.db.metadataAttributeDefinition.create({ data: { id: "attr-1", tenantId: "git", key: "x-old", label: "Old", valueSchema, targets: ["field"], protobufOptionNumber: 50007 } }));
    bodies({ Attributes: { attributes: { "x-old": entry(50007, { label: "Old" }) }, reserved: [] } });
    await updateMetadataAttribute("git", "attr-1", { label: "New", key: "x-new" }, ctx());
    const body = lastDraft().body;
    expect(Object.keys(body.attributes)).toEqual(["x-new"]);
    expect(body.attributes["x-new"]).toMatchObject({ label: "New", protobufOptionNumber: 50007 });
    expect(body.reserved).toEqual([]);
  });

  it("attribute delete reserves its number", async () => {
    await seed(() => h.db.metadataAttributeDefinition.create({ data: { id: "attr-1", tenantId: "git", key: "x-gone", label: "Gone", valueSchema, targets: ["field"], protobufOptionNumber: 50003 } }));
    bodies({ Attributes: { attributes: { "x-gone": entry(50003), "x-kept": entry(50004) }, reserved: [50001] } });
    const r = await deleteMetadataAttribute("git", "attr-1", ctx());
    expect(asData(r)).toEqual({ draft: DRAFT });
    expect(lastDraft().body).toEqual({ attributes: { "x-kept": entry(50004) }, reserved: [50001, 50003] });
  });

  it("an attribute a pack installed cannot be changed or deleted", async () => {
    await seed(() => h.db.metadataAttributeDefinition.create({ data: { id: "attr-1", tenantId: "git", key: "x-p", label: "P", valueSchema, targets: ["field"], pack: "p", protobufOptionNumber: 50000 } }));
    bodies({ Attributes: { attributes: { "x-p": entry(50000, { pack: "p" }) }, reserved: [] } });
    expect(await updateMetadataAttribute("git", "attr-1", { label: "Z" }, ctx())).toMatchObject({ success: false, error: { code: "PACK_OWNED" } });
    expect(await deleteMetadataAttribute("git", "attr-1", ctx())).toMatchObject({ success: false, error: { code: "PACK_OWNED" } });
    expect(h.save).not.toHaveBeenCalled();
  });

  it("a pack installs into the file with fresh numbers, and uninstalls reserving them", async () => {
    const pack = METADATA_PACKS[0];
    bodies({ Attributes: { attributes: { "x-mine": entry(50000) }, reserved: [] } });
    await installMetadataPack("git", pack.id, ctx());
    const installed = lastDraft().body;
    expect(Object.keys(installed.attributes)).toEqual(expect.arrayContaining(["x-mine", ...pack.definitions.map((d) => d.key)]));
    const numbers = pack.definitions.map((d) => installed.attributes[d.key].protobufOptionNumber);
    expect(numbers).toEqual(pack.definitions.map((_, i) => 50001 + i));
    expect(installed.attributes[pack.definitions[0].key].pack).toBe(pack.id);

    bodies({ Attributes: installed });
    await uninstallMetadataPack("git", pack.id, ctx());
    expect(lastDraft().body).toEqual({ attributes: { "x-mine": entry(50000) }, reserved: numbers });
  });
});

describe("field dictionary entries draft Dictionary in a Git-mode tenant", () => {
  const data = (name: string, over: Record<string, unknown> = {}) => ({ name, type: "string", ...over });

  it("create adds the entry keyed by name (empty values left out) and writes no row", async () => {
    const r = await createFieldDictionaryEntry("git", data("email", { aliases: ["mail"], description: "Address", classification: "CONFIDENTIAL", maxLength: 100 }), ctx());
    expect(asData(r)).toEqual({ draft: DRAFT });
    expect(lastDraft()).toMatchObject({ tenantId: "git", kind: "Dictionary", body: { entries: { email: { aliases: ["mail"], type: "string", description: "Address", classification: "CONFIDENTIAL", maxLength: 100 } } } });
    expect(Object.keys(lastDraft().body.entries.email)).not.toContain("attributes");
    expect(await h.db.fieldDictionaryEntry.count({ where: { tenantId: "git" } })).toBe(0);
  });

  it("create refuses a name or alias another entry of the file holds", async () => {
    bodies({ Dictionary: { entries: { email: { type: "string", aliases: ["mail"] } } } });
    expect(await createFieldDictionaryEntry("git", data("email"), ctx())).toMatchObject({ success: false, error: { code: "DUPLICATE_NAME" } });
    expect(await createFieldDictionaryEntry("git", data("other", { aliases: ["MAIL"] }), ctx())).toMatchObject({ success: false, error: { code: "ALIAS_CONFLICT" } });
    expect(h.save).not.toHaveBeenCalled();
  });

  it("update and a rename rewrite the entry; delete removes it", async () => {
    await seed(() => h.db.fieldDictionaryEntry.create({ data: { id: "entry-1", tenantId: "git", name: "email", type: "string", aliases: [] } }));
    bodies({ Dictionary: { entries: { email: { type: "string", description: "Old" }, phone: { type: "string" } } } });
    await updateFieldDictionaryEntry("git", "entry-1", { name: "email_address", description: "New" }, ctx());
    expect(lastDraft().body).toEqual({ entries: { email_address: { type: "string", description: "New" }, phone: { type: "string" } } });
    const r = await deleteFieldDictionaryEntry("git", "entry-1", ctx());
    expect(asData(r)).toEqual({ draft: DRAFT });
    expect(lastDraft().body).toEqual({ entries: { phone: { type: "string" } } });
  });
});

describe("webhooks draft Webhooks in a Git-mode tenant", () => {
  const input = (over: Record<string, unknown> = {}) => ({ name: "audit", url: "https://hooks.example/a", events: ["drift.detected"] as never, active: true, ...over });

  it("create needs a name, stores the signing secret as webhook-<name> and names it in the file (secretRef)", async () => {
    expect(await createEndpoint(input({ name: undefined }) as never, ctx())).toMatchObject({ success: false });
    const r = await createEndpoint(input() as never, ctx());
    const data = asData<{ draft: unknown; secret: string }>(r);
    expect(data.draft).toEqual(DRAFT);
    expect(data.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(lastDraft()).toMatchObject({ kind: "Webhooks", body: { webhooks: { audit: { url: "https://hooks.example/a", events: ["drift.detected"], active: true, secretRef: "webhook-audit" } } } });
    expect(JSON.stringify(lastDraft())).not.toContain(data.secret);
    const stored = await h.db.tenantSecret.findUniqueOrThrow({ where: { tenantId_name: { tenantId: "git", name: "webhook-audit" } } });
    expect(stored.value).not.toBe(data.secret); // sealed
    expect(await h.db.webhookEndpoint.count({ where: { tenantId: "git" } })).toBe(0);
  });

  it("create picks another secret name when webhook-<name> is taken by a stored secret", async () => {
    await h.db.tenantSecret.create({ data: { tenantId: "git", name: "webhook-audit", value: "x", updatedBy: "actor" } });
    await createEndpoint(input() as never, ctx());
    expect(lastDraft().body.webhooks.audit.secretRef).toBe("webhook-audit-2");
  });

  it("create refuses a name the file already has", async () => {
    bodies({ Webhooks: { webhooks: { audit: { url: "https://x.example", events: [], active: true, secretRef: "webhook-audit" } } } });
    expect(await createEndpoint(input() as never, ctx())).toMatchObject({ success: false, error: { message: expect.stringContaining("already exists") } });
  });

  it("update changes url, events and active but keeps the secretRef; delete removes the entry", async () => {
    const row = await seed(() => h.db.webhookEndpoint.create({ data: { id: "wh-1", tenantId: "git", name: "audit", url: "https://hooks.example/a", events: ["drift.detected"], secret: null, secretRef: "webhook-audit" } }));
    bodies({ Webhooks: { webhooks: { audit: { url: "https://hooks.example/a", events: ["drift.detected"], active: true, secretRef: "webhook-audit" }, other: { url: "https://o.example", events: [], active: true, secretRef: "o" } } } });
    const updated = await updateEndpoint(row.id, { active: false, url: "https://hooks.example/b" }, ctx());
    expect(asData(updated)).toEqual({ draft: DRAFT });
    expect(lastDraft().body.webhooks.audit).toEqual({ url: "https://hooks.example/b", events: ["drift.detected"], active: false, secretRef: "webhook-audit" });
    expect(lastDraft().body.webhooks.other.secretRef).toBe("o");
    const deleted = await deleteEndpoint(row.id, ctx());
    expect(asData(deleted)).toEqual({ draft: DRAFT });
    expect(Object.keys(lastDraft().body.webhooks)).toEqual(["other"]);
    expect(await h.db.webhookEndpoint.count({ where: { id: "wh-1" } })).toBe(1);
  });
});

describe("governance settings, tenant details and package overrides", () => {
  it("the schema policy drafts Governance and keeps its other settings", async () => {
    bodies({ Governance: { tiers: { GOLD: { displayColor: "#1", bgColor: "#2", textColor: "#3" } }, eventAuthoring: { servers: true, channels: true } } });
    const r = await updateTenantSchemaPolicy("git", { compatibility: "FULL", requireMajorApproval: true }, ctx());
    expect(asData(r)).toEqual({ draft: DRAFT });
    expect(lastDraft()).toMatchObject({ tenantId: "git", kind: "Governance", body: { schemaPolicy: { compatibility: "FULL", requireMajorApproval: true }, eventAuthoring: { servers: true, channels: true }, tiers: { GOLD: expect.any(Object) } } });
    expect((await h.db.tenant.findUniqueOrThrow({ where: { id: "git" } })).schemaPolicy).toEqual({ compatibility: "BACKWARD" });
  });

  it("event authoring drafts Governance and keeps the schema policy", async () => {
    bodies({ Governance: { schemaPolicy: { compatibility: "FULL" } } });
    const r = await saveEventAuthoringConfiguration("git", { servers: false, channels: true }, ctx());
    expect(asData(r)).toEqual({ draft: DRAFT });
    expect(lastDraft()).toMatchObject({ kind: "Governance", body: { schemaPolicy: { compatibility: "FULL" }, eventAuthoring: { servers: false, channels: true } } });
  });

  it("tenant details draft the tenant level file with the new name and description", async () => {
    await h.db.tenantGitBinding.create({ data: { id: "binding-git", tenantId: "git", repositoryUrl: "https://github.com/acme/c", installationId: "1", createdBy: "actor" } });
    await h.db.gitCanonicalDocument.create({ data: { bindingId: "binding-git", tenantId: "git", objectId: "git", kind: "Tenant", path: "git/git.tenant.yaml", blobSha: "s", content: "", commitSha: "c", document: { kind: "Tenant", id: "git", scope: { tenantId: "git", tenantSlug: "git" }, spec: { record: { id: "git", name: "git", slug: "git" }, children: {} } } } });
    const r = await updateTenantDetails("git", { name: "Acme", description: "Platform", expectedSlug: "git" }, ctx());
    expect(asData<{ draft: unknown }>(r).draft).toEqual(DRAFT);
    expect(h.saveLevel.mock.calls.at(-1)![0]).toMatchObject({ kind: "Tenant", id: "git", spec: { record: { name: "Acme", description: "Platform", slug: "git" } } });
    expect((await h.db.tenant.findUniqueOrThrow({ where: { id: "git" } })).name).toBe("git");
  });

  it("a database tenant still writes its rows", async () => {
    const r = await updateTenantDetails("db", { name: "Renamed", description: "", expectedSlug: "db" }, ctx("db"));
    expect(asData(r)).toMatchObject({ name: "Renamed" });
    expect(h.saveLevel).not.toHaveBeenCalled();
    const policy = await updateTenantSchemaPolicy("db", { compatibility: "FULL" }, ctx("db"));
    expect(asData(policy)).toEqual({ compatibility: "FULL" });
    expect(h.save).not.toHaveBeenCalled();
  });

  it("a package override drafts the schema level file of the event it is set on", async () => {
    await seed(async () => {
      await h.db.eventSpec.create({ data: { id: "ev-1", name: "Order Placed", document: {}, tenantId: "git", domainId: "git-domain", productId: "git-product" } });
    });
    const r = await saveCodegenPackageOverride({ eventId: "ev-1", productId: "git-product", subject: { kind: "event", id: "ev-1" }, language: "java", packageName: "com.acme.orders" }, ctx());
    expect(r).toEqual({ draft: DRAFT });
    expect(h.codegen).toHaveBeenCalledWith(expect.objectContaining({ tenantId: "git", productId: "git-product", kind: "Event", objectId: "ev-1", language: "java", packageName: "com.acme.orders", place: { tenant: "git", domain: "identity", product: "accounts", schema: expect.any(String) } }), expect.anything());
    expect(await h.db.codegenPackageOverride.count()).toBe(0);
  });

  it("a package name Java cannot use is refused before anything is drafted", async () => {
    await expect(saveCodegenPackageOverride({ eventId: "ev-1", productId: "git-product", subject: { kind: "event", id: "ev-1" }, language: "java", packageName: "not a package" }, ctx())).rejects.toThrow();
    expect(h.codegen).not.toHaveBeenCalled();
  });
});

describe("tenant tiers and classification levels override built-ins of the same name", () => {
  const level = (name: string, classNumber: number, tenantId: string | null) => ({ name, classNumber, tenantId, displayColor: "#1", bgColor: "#2", textColor: "#3" });

  it("classification list prefers the tenant override of a built-in", async () => {
    await h.db.classificationLevel.deleteMany({ where: { tenantId: null } });
    await h.db.classificationLevel.createMany({ data: [level("RESTRICTED", 1, null), level("INTERNAL", 3, null)] });
    await seed(() => h.db.classificationLevel.createMany({ data: [level("INTERNAL", 4, "git"), level("SECRET", 1, "git"), level("OTHER", 2, "db")] }));
    const git = await getClassificationLevels(ctx());
    expect(Object.fromEntries(asData<{ name: string; classNumber: number }[]>(git).map((l) => [l.name, l.classNumber]))).toEqual({ RESTRICTED: 1, INTERNAL: 4, SECRET: 1 });
    const other = await getClassificationLevels(ctx("db"));
    expect(Object.fromEntries(asData<{ name: string; classNumber: number }[]>(other).map((l) => [l.name, l.classNumber]))).toEqual({ RESTRICTED: 1, INTERNAL: 3, OTHER: 2 });
    const options = await dictionaryFormOptions("git");
    expect(options.levels.find((l) => l.name === "INTERNAL")?.classNumber).toBe(4);
  });

  it("tier lists are the built-ins plus this tenant's own, the tenant's winning by name", async () => {
    await h.db.productTier.deleteMany({ where: { tenantId: null } });
    await h.db.productTier.createMany({ data: [{ name: "TIER_1", description: "built-in", tenantId: null }, { name: "TIER_2", tenantId: null }] });
    await seed(() => h.db.productTier.createMany({ data: [{ name: "TIER_1", description: "mine", tenantId: "git" }, { name: "GOLD", tenantId: "git" }, { name: "THEIRS", tenantId: "db" }] }));
    const tiers = asData<{ name: string; description: string }[]>(await getProductTiers(ctx()));
    expect(tiers.map((t) => [t.name, t.description]).sort()).toEqual([["GOLD", ""], ["TIER_1", "mine"], ["TIER_2", ""]]);
  });
});

describe("platform-level writers keep away from a Git tenant's rows", () => {
  const level = (name: string, classNumber: number, tenantId: string | null) => ({ name, classNumber, tenantId, displayColor: "#1", bgColor: "#2", textColor: "#3" });
  const REFUSED = "This classification level belongs to a tenant and is managed in its governance.yaml";

  it("update and delete of a tenant's classification level are refused; a built-in still works", async () => {
    await h.db.classificationLevel.deleteMany({ where: { tenantId: null } });
    const builtin = await h.db.classificationLevel.create({ data: { ...level("CUSTOM", 2, null), isSystem: false } });
    await seed(() => h.db.classificationLevel.create({ data: { id: "mine", ...level("SECRET", 1, "git") } }));
    const update = await updateClassification({ id: "mine", description: "x" }, ctx());
    expect(update).toMatchObject({ success: false, error: { message: REFUSED } });
    expect(await deleteClassification("mine", ctx())).toMatchObject({ success: false, error: { message: REFUSED } });
    expect(await h.db.classificationLevel.count({ where: { id: "mine" } })).toBe(1);
    expect(await updateClassification({ id: builtin.id, description: "changed" }, ctx())).toMatchObject({ success: true });
    expect(await deleteClassification(builtin.id, ctx())).toMatchObject({ success: true });
  });

  it("each tenant's derived class values use its own level of the same name", async () => {
    await h.db.classificationLevel.deleteMany({ where: { tenantId: null } });
    await seed(() => h.db.classificationLevel.createMany({ data: [level("VAULT", 4, "git"), level("VAULT", 2, "db")] }));
    expect((await loadCustomClassMap("git")).get("VAULT")).toBe(4);
    expect((await loadCustomClassMap("db")).get("VAULT")).toBe(2);
    await h.db.classificationLevel.create({ data: { ...level("SHARED", 3, null), isSystem: false } });
    expect((await loadCustomClassMap("db")).get("SHARED")).toBe(3);
    expect((await loadCustomClassMap(undefined)).has("VAULT")).toBe(false);
  });

  it("enterprise import is refused up front in a Git tenant, and not in a database tenant", async () => {
    for (const run of [applyEnterpriseImport, previewEnterpriseImport]) {
      const r = await run(ctx(), [], {});
      expect(r).toMatchObject({ success: false, error: { code: "CONFLICT", message: expect.stringContaining("add the entries to dictionary.yaml in a pull request") } });
    }
    expect(await h.db.fieldDictionaryEntry.count()).toBe(0);
    const other = await previewEnterpriseImport(ctx("db"), [], {});
    expect(JSON.stringify(other)).not.toContain("dictionary.yaml");
  });

  it("a slug change is refused in a Git tenant; the name alone still drafts", async () => {
    const r = await updateTenantDetails("git", { name: "Acme", description: "", expectedSlug: "git", slug: "acme" }, ctx());
    expect(r).toMatchObject({ success: false, error: { message: "The tenant slug names its folder in Git; rename it by moving the folder in a pull request" } });
    expect(h.saveLevel).not.toHaveBeenCalled();
    expect((await h.db.tenant.findUniqueOrThrow({ where: { id: "git" } })).slug).toBe("git");
  });
});
