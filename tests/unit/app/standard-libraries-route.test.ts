import { beforeEach, describe, expect, it, vi } from "vitest";

// The wizard's tenant standard libraries: GET /api/standard-libraries (the library list, with entity and subject-area counts) and GET
// /api/standard-libraries/templates (one server-paged page of templates). Any tenant member reads them; a caller with no role in the tenant
// is refused as a missing tenant (404); a session-less caller is 401. Authentication and the services are stubbed; the access wrapper
// (`withApiAuth`) is the real one.
const authenticateRequest = vi.fn();
vi.mock("@/app/api/v1/middleware", () => ({ authenticateRequest: (...args: unknown[]) => authenticateRequest(...args) }));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/active-tenant", () => ({ getActiveTenantId: vi.fn() }));

const listTenantLibraries = vi.fn();
const getTenantLibraryTemplates = vi.fn();
vi.mock("@/services/standard-library.service", () => ({
  listTenantLibraries: (...args: unknown[]) => listTenantLibraries(...args),
  getTenantLibraryTemplates: (...args: unknown[]) => getTenantLibraryTemplates(...args),
}));

import { GET as getLibraries } from "@/app/api/standard-libraries/route";
import { GET as getTemplates } from "@/app/api/standard-libraries/templates/route";
import { T1, T2, roleless, tenantMember } from "../../helpers/access-mocks";

const ROUTE = { params: Promise.resolve({}) };
const libraries = () => getLibraries(new Request("http://localhost/api/standard-libraries"), ROUTE);
const templates = (query = "") => getTemplates(new Request(`http://localhost/api/standard-libraries/templates${query}`), ROUTE);

const LIBRARY = {
  id: "lib-1",
  name: "Enterprise Schema",
  slug: "enterprise-schema",
  entityCount: 1,
  categories: ["Sales"],
  categoryCounts: [{ name: "Sales", count: 1 }],
};
const PAGE = {
  items: [{ entityName: "Order", libraryId: "lib-1", fields: [], source: "enterprise-schema" }],
  total: 1,
  page: 1,
  pageSize: 24,
};

beforeEach(() => {
  vi.clearAllMocks();
  authenticateRequest.mockResolvedValue({ authenticated: true, source: "session", principal: tenantMember("VIEWER", T1, "viewer-1"), tenantId: T1 });
  listTenantLibraries.mockResolvedValue({ success: true, data: [LIBRARY] });
  getTenantLibraryTemplates.mockResolvedValue({ success: true, data: PAGE });
});

describe("GET /api/standard-libraries", () => {
  it("answers the tenant libraries, with their counts and subject areas, to a tenant member", async () => {
    const response = await libraries();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ libraries: [LIBRARY] });
    expect(listTenantLibraries).toHaveBeenCalledWith(expect.objectContaining({ userId: "viewer-1", tenantId: T1 }));
  });

  it("does not load the templates: they are paged by their own route", async () => {
    await libraries();
    expect(getTenantLibraryTemplates).not.toHaveBeenCalled();
  });

  it("a caller with no credential is 401 and reads nothing", async () => {
    authenticateRequest.mockResolvedValue({ authenticated: false });
    expect((await libraries()).status).toBe(401);
    expect(listTenantLibraries).not.toHaveBeenCalled();
  });

  it("refuses a caller with no role in the tenant as a missing tenant (404), reading nothing", async () => {
    authenticateRequest.mockResolvedValue({ authenticated: true, source: "session", principal: roleless("nobody-1"), tenantId: T2 });
    expect((await libraries()).status).toBe(404);
    expect(listTenantLibraries).not.toHaveBeenCalled();
  });

  it("maps a service refusal to 403 and any other service error to 500", async () => {
    listTenantLibraries.mockResolvedValue({ success: false, error: { code: "FORBIDDEN", message: "no" } });
    expect((await libraries()).status).toBe(403);
    listTenantLibraries.mockResolvedValue({ success: false, error: { code: "DATABASE_ERROR", message: "db" } });
    expect((await libraries()).status).toBe(500);
  });
});

describe("GET /api/standard-libraries/templates", () => {
  it("passes the query string to the service and answers the page it returns", async () => {
    const response = await templates("?library=enterprise-schema&category=Sales&q=ord&page=2&pageSize=24");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(PAGE);
    expect(getTenantLibraryTemplates).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "viewer-1", tenantId: T1 }),
      { library: "enterprise-schema", category: "Sales", q: "ord", page: "2", pageSize: "24" },
    );
  });

  it("an absent query reaches the service empty, so the service applies its defaults", async () => {
    await templates();
    expect(getTenantLibraryTemplates).toHaveBeenCalledWith(expect.anything(), {});
  });

  it("maps a validation refusal to 400", async () => {
    getTenantLibraryTemplates.mockResolvedValue({ success: false, error: { code: "VALIDATION_ERROR", message: "pageSize" } });
    expect((await templates("?pageSize=0")).status).toBe(400);
  });

  it("maps a service refusal to 403 and any other service error to 500", async () => {
    getTenantLibraryTemplates.mockResolvedValue({ success: false, error: { code: "FORBIDDEN", message: "no" } });
    expect((await templates()).status).toBe(403);
    getTenantLibraryTemplates.mockResolvedValue({ success: false, error: { code: "DATABASE_ERROR", message: "db" } });
    expect((await templates()).status).toBe(500);
  });

  it("a caller with no credential is 401 and reads nothing; a roleless caller is 404", async () => {
    authenticateRequest.mockResolvedValue({ authenticated: false });
    expect((await templates()).status).toBe(401);
    authenticateRequest.mockResolvedValue({ authenticated: true, source: "session", principal: roleless("nobody-1"), tenantId: T2 });
    expect((await templates()).status).toBe(404);
    expect(getTenantLibraryTemplates).not.toHaveBeenCalled();
  });
});
