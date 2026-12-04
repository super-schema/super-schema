// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { assign, principalOf, roleless, signInAs, signedOut, tenantMember } from "../../helpers/access-mocks";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  queryRaw: vi.fn(),
  getActiveTenantId: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { eventSpec: { findMany: mocks.findMany }, $queryRaw: mocks.queryRaw } }));
vi.mock("@/lib/access/principal", async () => (await import("../../helpers/access-mocks")).principalModule);
vi.mock("@/lib/active-tenant", () => ({ getActiveTenantId: mocks.getActiveTenantId }));

import { GET } from "@/app/api/command-palette-events/route";

const ROUTE = { params: Promise.resolve({}) };
const call = () => GET(new Request("http://localhost/api/command-palette-events"), ROUTE);

beforeEach(() => {
  vi.clearAllMocks();
  signInAs(tenantMember("VIEWER", "tenant-a"));
  mocks.getActiveTenantId.mockResolvedValue("tenant-a");
  mocks.queryRaw.mockResolvedValue([]);
});

describe("GET /api/command-palette-events", () => {
  it("lists the events of the tenant in view with the slugs their page URL needs", async () => {
    mocks.findMany.mockResolvedValue([
      {
        id: "ev1",
        name: "account-activation-decision",
        slug: "account-activation-decision",
        status: "ACTIVE",
        domain: { name: "Identity", slug: "identity" },
        product: { slug: "accounts" },
      },
    ]);
    // The title people read comes from the document's info.title, read alone in SQL.
    mocks.queryRaw.mockResolvedValue([{ id: "ev1", title: "Account activation decision" }]);

    const body = await (await call()).json();

    expect(body).toEqual([
      {
        id: "ev1",
        name: "account-activation-decision",
        title: "Account activation decision",
        slug: "account-activation-decision",
        status: "ACTIVE",
        domainName: "Identity",
        domainSlug: "identity",
        productSlug: "accounts",
      },
    ]);
    const args = mocks.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ tenantId: "tenant-a", productId: { not: null } });
    expect(args.take).toBeUndefined(); // every event is searchable, not the first N
  });

  it("leaves out an event that has no product page to open", async () => {
    mocks.findMany.mockResolvedValue([
      { id: "ev2", name: "Orphan", slug: "Orphan", status: "ACTIVE", domain: null, product: null },
    ]);
    expect(await (await call()).json()).toEqual([]);
  });

  it("a role scoped to a domain or product finds the events under it only: the restriction is in the query", async () => {
    signInAs(principalOf([assign.domain("VIEWER", "tenant-a", "dom-1"), assign.product("AUTHOR", "tenant-a", "dom-2", "prod-9")]));
    mocks.findMany.mockResolvedValue([]);

    await call();

    expect(mocks.findMany.mock.calls[0][0].where).toEqual({
      tenantId: "tenant-a",
      productId: { not: null },
      OR: [{ domainId: { in: ["dom-1"] } }, { productId: { in: ["prod-9"] } }],
    });
  });

  it("a user with no role is a 404 and no query", async () => {
    signInAs(roleless());
    expect((await call()).status).toBe(404);
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated requests, and queries nothing", async () => {
    signedOut();
    expect((await call()).status).toBe(401);
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it("answers a failure of the query with a generic 500", async () => {
    mocks.findMany.mockRejectedValue(new Error("connection reset"));
    const res = await call();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to fetch events" });
  });
});
