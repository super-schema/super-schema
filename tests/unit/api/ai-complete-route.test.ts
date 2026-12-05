// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { assign, principalOf, signInAs } from "../../helpers/access-mocks";

const mocks = vi.hoisted(() => ({
  getActiveTenantId: vi.fn(),
  findFirst: vi.fn(),
  resolveAiConfig: vi.fn(),
  complete: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/access/principal", async () => (await import("../../helpers/access-mocks")).principalModule);
vi.mock("@/lib/active-tenant", () => ({ getActiveTenantId: mocks.getActiveTenantId }));
vi.mock("@/lib/db", () => ({ prisma: { domain: { findFirst: mocks.findFirst } } }));
vi.mock("@/services/ai-config.service", () => ({ resolveAiConfig: mocks.resolveAiConfig }));
vi.mock("@/services/ai.service", () => ({ createAiClient: (config: unknown) => (config ? { complete: mocks.complete } : null) }));

import { POST as rawPost } from "@/app/api/ai/complete/route";

const ROUTE = { params: Promise.resolve({}) };
const request = (body: unknown) => new Request("http://localhost/api/ai/complete", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const POST = (body: unknown) => rawPost(request(body), ROUTE);
const BODY = {
  domainId: "domain-1",
  system: "You edit entities.",
  examples: [{ input: "add id", output: '{"ops":[]}' }],
  input: "add a loyalty tier",
  schema: { type: "object", title: "OpsShape" },
};

beforeEach(() => {
  vi.clearAllMocks();
  signInAs(principalOf([assign.tenant("AUTHOR", "tenant-a")]));
  mocks.getActiveTenantId.mockResolvedValue("tenant-a");
  mocks.findFirst.mockResolvedValue({ id: "domain-1", name: "Billing", entities: [] });
  mocks.resolveAiConfig.mockResolvedValue({ provider: "ollama", baseUrl: "http://x", model: "m", apiKey: null, source: "env" });
  mocks.complete.mockResolvedValue({ success: true, data: '{"ops":[]}' });
});

describe("POST /api/ai/complete", () => {
  it("answers 503 when the engine is builtin (valid body, authorized domain)", async () => {
    mocks.resolveAiConfig.mockResolvedValue(null);
    const response = await POST(BODY);
    expect(response.status).toBe(503);
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("checks the body and the domain before the provider: builtin with a bad body is 400, with a foreign domain 404", async () => {
    mocks.resolveAiConfig.mockResolvedValue(null);
    expect((await POST({ domainId: "domain-1" })).status).toBe(400);
    mocks.findFirst.mockResolvedValue(null);
    expect((await POST(BODY)).status).toBe(404);
  });

  it("rejects a schema over 20000 characters with 400", async () => {
    const response = await POST({ ...BODY, schema: { type: "object", title: "x".repeat(20001) } });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/schema/i);
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("rejects a whole body over 64000 characters with 400", async () => {
    const big = "x".repeat(4000);
    const response = await POST({ ...BODY, examples: Array.from({ length: 12 }, () => ({ input: big, output: big })), system: "s".repeat(8000), schema: { t: "y".repeat(15000) } });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/too large/i);
  });

  it("builds one prompt with system, examples, schema and input and returns the text", async () => {
    const response = await POST(BODY);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: '{"ops":[]}' });
    const prompt = mocks.complete.mock.calls[0][0] as string;
    expect(prompt).toContain("You edit entities.");
    expect(prompt).toContain("Input: add id");
    expect(prompt).toContain('Output: {"ops":[]}');
    expect(prompt).toContain("Respond with JSON matching:");
    expect(prompt).toContain("OpsShape");
    expect(prompt).toContain("add a loyalty tier");
  });

  it("asks a local server for temperature 0 but leaves a custom endpoint on its own default", async () => {
    await POST(BODY);
    expect(mocks.complete.mock.calls[0][1]).toEqual({ temperature: 0 });
    mocks.resolveAiConfig.mockResolvedValue({ provider: "custom", baseUrl: "https://gw.test/v1/chat/completions", model: "m", apiKey: null, source: "db" });
    await POST(BODY);
    expect(mocks.complete.mock.calls[1][1]).toEqual({});
  });

  it("rejects an invalid body with 400", async () => {
    expect((await POST({ domainId: "domain-1" })).status).toBe(400);
  });

  it("answers 502 when the provider fails", async () => {
    mocks.complete.mockResolvedValue({ success: false, error: { code: "AI_CONNECTION_ERROR", message: "down" } });
    expect((await POST(BODY)).status).toBe(502);
  });

  it("answers 404 for a domain outside the tenant", async () => {
    mocks.findFirst.mockResolvedValue(null);
    expect((await POST(BODY)).status).toBe(404);
  });

  it("answers 429 with the AI-request copy once a user is over the allowance", async () => {
    signInAs(principalOf([assign.tenant("AUTHOR", "tenant-a")], { userId: "ai-complete-rate-limited-user" }));
    for (let i = 0; i < 100; i += 1) expect((await POST(BODY)).status).toBe(200);
    const refused = await POST(BODY);
    expect(refused.status).toBe(429);
    const seconds = Number(refused.headers.get("Retry-After"));
    expect(await refused.json()).toEqual({ error: `Too many AI requests in a short time. Try again in ${seconds} seconds.` });
  });
});
