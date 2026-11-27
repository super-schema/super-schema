// KD-049: a published event version's AsyncAPI document and resolved spec keep the key order they were written in. As `jsonb` they came
// back sorted by key length then bytes (`note, lines, orderId…`), which reordered every payload's properties in Git files, generated code,
// the Docs tab and the REST answer. Every migration runs, so this also proves the column change applies on PGlite.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { createPgliteDb, type TestDb } from "../../helpers/pglite-db";

let db: TestDb;
beforeAll(async () => { db = await createPgliteDb(); }, 120_000);
afterAll(async () => { await db?.close(); });

// Declared order, which `jsonb` would have turned into: note, lines, orderId, currency, customer, placedAt, totalAmount.
const DECLARED = ["orderId", "customer", "lines", "totalAmount", "currency", "placedAt", "note"];
const payload = { type: "object", properties: Object.fromEntries(DECLARED.map((k) => [k, { type: "string" }])), required: ["orderId"] };

describe("event_spec_versions keeps the key order of its published documents", () => {
  it("document and resolvedSpec are json columns that return keys as written; the draft columns stay jsonb (searched with @>)", async () => {
    const { prisma } = db;
    const columns = await prisma.$queryRaw<Array<{ column_name: string; data_type: string }>>`
      SELECT column_name, data_type FROM information_schema.columns
       WHERE table_name = 'event_spec_versions' AND column_name IN ('document', 'resolvedSpec', 'sourceDocument', 'frozenTraits') ORDER BY column_name`;
    expect(Object.fromEntries(columns.map((c) => [c.column_name, c.data_type]))).toEqual({ document: "json", resolvedSpec: "json", sourceDocument: "jsonb", frozenTraits: "jsonb" });

    const user = await prisma.user.create({ data: { email: "key-order@example.test" } });
    const domain = await prisma.domain.create({ data: { name: "Key order", slug: "key-order", tenantId: "tenant_default" } });
    const product = await prisma.product.create({ data: { domainId: domain.id, name: "P", slug: "p" } });
    const event = await prisma.eventSpec.create({ data: { name: "OrderShipped", tenantId: "tenant_default", domainId: domain.id, productId: product.id, document: {} } });
    const document = { asyncapi: "3.1.0", info: { title: "Order shipped", version: "1.0.0" }, components: { messages: { OrderShipped: { payload: { schemaFormat: "application/schema+json;version=2020-12", schema: payload } } } } };
    const version = await prisma.eventSpecVersion.create({
      data: {
        eventSpecId: event.id, major: 1, minor: 0, sequence: 1, document, sourceDocument: {}, frozenTraits: [],
        resolvedSpec: { documentVersion: 2, messages: [{ id: "OrderShipped", payload: { schema: payload } }] }, changeKind: "INITIAL", publishedById: user.id, releasedAt: new Date(),
      },
    });

    const row = await prisma.eventSpecVersion.findUniqueOrThrow({ where: { id: version.id } });
    const stored = row.document as typeof document;
    expect(Object.keys(stored)).toEqual(["asyncapi", "info", "components"]);
    expect(Object.keys(stored.components.messages.OrderShipped.payload.schema.properties)).toEqual(DECLARED);
    const resolved = row.resolvedSpec as { messages: Array<{ payload: { schema: typeof payload } }> };
    expect(Object.keys(resolved.messages[0].payload.schema.properties)).toEqual(DECLARED);
    // The usage guards still find a published version by its `resolvedSpec` being set.
    expect(await prisma.eventSpecVersion.count({ where: { id: version.id, resolvedSpec: { not: Prisma.DbNull } } })).toBe(1);
  }, 120_000);
});
