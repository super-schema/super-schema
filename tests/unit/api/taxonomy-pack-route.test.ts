// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { assign, principalOf, signInAs } from "../../helpers/access-mocks";
import { SUPPORTED_TYPES } from "@/lib/ai/vocabulary";

const mocks = vi.hoisted(() => ({
  getActiveTenantId: vi.fn(),
  findFirst: vi.fn(),
  entityFindMany: vi.fn(),
  resolveAiEngine: vi.fn(),
  listFieldDictionary: vi.fn(),
  loadEnterpriseTaxonomy: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/access/principal", async () => (await import("../../helpers/access-mocks")).principalModule);
vi.mock("@/lib/active-tenant", () => ({ getActiveTenantId: mocks.getActiveTenantId }));
vi.mock("@/lib/db", () => ({ prisma: { domain: { findFirst: mocks.findFirst }, entity: { findMany: mocks.entityFindMany } } }));
vi.mock("@/services/ai-config.service", () => ({ resolveAiEngine: mocks.resolveAiEngine }));
vi.mock("@/services/field-dictionary.service", () => ({ listFieldDictionary: mocks.listFieldDictionary }));
vi.mock("@/services/enterprise-taxonomy.service", () => ({ loadEnterpriseTaxonomy: mocks.loadEnterpriseTaxonomy }));

import { GET as rawGet } from "@/app/api/ai/taxonomy-pack/route";

const ROUTE = { params: Promise.resolve({}) };
const GET = (qs = "?domainId=domain-1") => rawGet(new Request(`http://localhost/api/ai/taxonomy-pack${qs}`), ROUTE);
const DOMAIN = { id: "domain-1", name: "Billing", entities: [{ name: "Invoice" }] };

beforeEach(() => {
  vi.clearAllMocks();
  signInAs(principalOf([assign.tenant("AUTHOR", "tenant-a")]));
  mocks.getActiveTenantId.mockResolvedValue("tenant-a");
  mocks.findFirst.mockResolvedValue(DOMAIN);
  mocks.entityFindMany.mockResolvedValue([{ name: "Invoice" }]);
  mocks.resolveAiEngine.mockResolvedValue({ kind: "builtin", source: "default" });
  mocks.loadEnterpriseTaxonomy.mockResolvedValue({ success: true, data: null });
  mocks.listFieldDictionary.mockResolvedValue({
    success: true,
    data: [{ name: "loyaltyTier", aliases: ["tier"], type: "enum", description: "Tier", classification: null }],
  });
});

describe("GET /api/ai/taxonomy-pack", () => {
  it("400 without a domainId", async () => {
    expect((await GET("")).status).toBe(400);
  });

  it("404 for a domain of another tenant", async () => {
    mocks.findFirst.mockResolvedValue(null);
    const response = await GET();
    expect(response.status).toBe(404);
    expect(mocks.findFirst.mock.calls[0][0].where).toEqual({ id: "domain-1", tenantId: "tenant-a" });
  });

  it("403 for a role too low", async () => {
    signInAs(principalOf([assign.tenant("VIEWER", "tenant-a")]));
    expect((await GET()).status).toBe(403);
  });

  it("200 with the pack; serverEngine null when the engine is builtin", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    const { pack } = await response.json();
    expect(pack.preferredTypes).toEqual([...SUPPORTED_TYPES]);
    expect(pack.serverEngine).toBeNull();
    expect(pack.existingEntityNames).toEqual(["Invoice"]);
    expect(pack.dictionary[0]).toMatchObject({ name: "loyaltyTier", origin: "dictionary", aliases: ["tier"] });
    expect(pack.standards.length).toBeGreaterThan(0);
  });

  it("carries the tenant's enterprise concepts, and null when they cannot be read", async () => {
    const enterprise = { concepts: [{ name: "Email Address", type: "string", classification: "PII", dictionaryEntryName: "Email Address" }], entities: [] };
    mocks.loadEnterpriseTaxonomy.mockResolvedValue({ success: true, data: enterprise });
    expect((await (await GET()).json()).pack.enterprise).toEqual(enterprise);
    mocks.loadEnterpriseTaxonomy.mockResolvedValue({ success: false, error: { code: "DB_ERROR", message: "down" } });
    const res = await GET();
    expect(res.status).toBe(200);
    expect((await res.json()).pack.enterprise).toBeNull();
  });

  it("reports the server engine when one is configured", async () => {
    mocks.resolveAiEngine.mockResolvedValue({ kind: "server", config: { provider: "ollama", model: "llama3", baseUrl: "http://x" } });
    const { pack } = await (await GET()).json();
    expect(pack.serverEngine).toEqual({ provider: "ollama", model: "llama3" });
  });

  it("500 JSON when reading the domain's entities fails", async () => {
    mocks.entityFindMany.mockRejectedValue(new Error("db down"));
    const response = await GET();
    expect(response.status).toBe(500);
    expect(await response.json()).toHaveProperty("error");
  });

  it("500 JSON when resolving the engine fails", async () => {
    mocks.resolveAiEngine.mockRejectedValue(new Error("boom"));
    expect((await GET()).status).toBe(500);
  });
});
