import { beforeEach, describe, expect, it, vi } from "vitest";

// GET /api/ai/enterprise-taxonomy: the tenant's enterprise concepts for the AI bench and playground. Any tenant member reads them
// (as the standard libraries); a caller with no role in the tenant is 404, no credential 401. The real access wrapper runs.
const authenticateRequest = vi.fn();
vi.mock("@/app/api/v1/middleware", () => ({ authenticateRequest: (...args: unknown[]) => authenticateRequest(...args) }));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/active-tenant", () => ({ getActiveTenantId: vi.fn() }));
const loadEnterpriseTaxonomy = vi.fn();
vi.mock("@/services/enterprise-taxonomy.service", () => ({ loadEnterpriseTaxonomy: (...args: unknown[]) => loadEnterpriseTaxonomy(...args) }));

import { GET } from "@/app/api/ai/enterprise-taxonomy/route";
import { T1, T2, roleless, tenantMember } from "../../helpers/access-mocks";

const call = () => GET(new Request("http://localhost/api/ai/enterprise-taxonomy"), { params: Promise.resolve({}) });
const TAXONOMY = { concepts: [{ name: "Email Address", type: "string", classification: "PII", dictionaryEntryName: "Email Address" }], entities: [{ name: "Party", concepts: [0] }] };

beforeEach(() => {
  vi.clearAllMocks();
  authenticateRequest.mockResolvedValue({ authenticated: true, source: "session", principal: tenantMember("VIEWER", T1, "viewer-1"), tenantId: T1 });
  loadEnterpriseTaxonomy.mockResolvedValue({ success: true, data: TAXONOMY });
});

describe("GET /api/ai/enterprise-taxonomy", () => {
  it("answers the tenant's concepts to a tenant member", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ enterprise: TAXONOMY });
    expect(loadEnterpriseTaxonomy).toHaveBeenCalledWith(T1);
  });
  it("answers null for a tenant without an enterprise model", async () => {
    loadEnterpriseTaxonomy.mockResolvedValue({ success: true, data: null });
    expect(await (await call()).json()).toEqual({ enterprise: null });
  });
  it("401 without a credential and 404 for a caller with no role in the tenant, reading nothing", async () => {
    authenticateRequest.mockResolvedValue({ authenticated: false });
    expect((await call()).status).toBe(401);
    authenticateRequest.mockResolvedValue({ authenticated: true, source: "session", principal: roleless("nobody-1"), tenantId: T2 });
    expect((await call()).status).toBe(404);
    expect(loadEnterpriseTaxonomy).not.toHaveBeenCalled();
  });
  it("500 when the model cannot be read", async () => {
    loadEnterpriseTaxonomy.mockResolvedValue({ success: false, error: { code: "DB_ERROR", message: "down" } });
    expect((await call()).status).toBe(500);
  });
});
