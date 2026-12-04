// @vitest-environment node
/** Signing with a tenant secret named by `secretRef`: the signature uses the tenant secret's value; a reference with no tenant is a failed delivery. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import https from "node:https";

const store = vi.hoisted(() => ({ endpoints: [] as Array<Record<string, unknown>>, deliveries: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/db", () => ({
  prisma: {
    webhookEndpoint: { findMany: vi.fn(async () => store.endpoints) },
    webhookDelivery: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: "d1", deliveredAt: new Date(), statusCode: null, error: null, attempt: 1, nextRetryAt: null, ...data };
        store.deliveries.push(row);
        return row;
      }),
    },
  },
}));
vi.mock("@/services/tenant-secret.service", () => ({
  resolveTenantSecret: vi.fn(async (tenantId: string, name: string) => `${tenantId}:${name}:value`),
}));

import { _getEndpoints, computeHmacSignature, dispatchEvent } from "@/services/webhook.service";

const payload = { event: "governance.request.created" as const, timestamp: "2025-01-01T00:00:00Z", data: { tenantId: "tenant-1" } };
const endpoint = (over: Record<string, unknown>) => ({
  id: "whep_1", url: "https://8.8.8.8/hook", events: [payload.event], secret: null, secretRef: null, active: true,
  createdBy: null, tenantId: "tenant-1", createdAt: new Date(), updatedAt: new Date(), ...over,
});

function stubConnection() {
  return vi.spyOn(https, "request").mockImplementation(((_url: unknown, _options: unknown, callback?: (res: unknown) => void) => {
    const req = { on: () => req, write: () => undefined, end: () => callback?.({ statusCode: 200, statusMessage: "OK", resume: () => undefined }) };
    return req;
  }) as unknown as typeof https.request);
}

beforeEach(() => { store.endpoints = []; store.deliveries = []; });
afterEach(() => vi.restoreAllMocks());

describe("webhook signing with secretRef", () => {
  it("signs with the tenant secret's value", async () => {
    store.endpoints = [endpoint({ secretRef: "hook-key" })];
    const connection = stubConnection();
    await dispatchEvent(payload);
    const headers = (connection.mock.calls[0][1] as { headers: Record<string, string> }).headers;
    expect(headers["X-Webhook-Signature"]).toBe(`sha256=${computeHmacSignature("tenant-1:hook-key:value", JSON.stringify(payload))}`);
  });

  it("a secretRef on an endpoint without a tenant fails the delivery unsigned-never", async () => {
    store.endpoints = [endpoint({ secretRef: "hook-key", tenantId: null })];
    const connection = stubConnection();
    await dispatchEvent(payload);
    expect(connection).not.toHaveBeenCalled();
    expect(store.deliveries[0]).toMatchObject({ statusCode: null, error: expect.stringContaining("belongs to no tenant") });
  });

  it("_getEndpoints returns a secretRef endpoint with the name and no value", async () => {
    store.endpoints = [endpoint({ secretRef: "hook-key" })];
    const [found] = await _getEndpoints();
    expect(found).toMatchObject({ id: "whep_1", secret: null, secretRef: "hook-key" });
    expect(JSON.stringify(found)).not.toContain("value");
  });
});
