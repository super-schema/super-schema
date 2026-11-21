import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createPgliteDb, type TestDb } from "../../helpers/pglite-db";
import { cascadeEnumToFields, cascadeScalarToFields, cascadeTenantEnumToFields } from "@/services/imported-links";

vi.mock("@/lib/db", () => ({ prisma: {} }));
let db: TestDb;
beforeAll(async () => { db = await createPgliteDb(); }, 60_000);
afterAll(async () => { await db?.close(); });

it.each(["enum", "scalar"] as const)("a product %s cascade leaves sibling products untouched and invalidates only its own source", async (kind) => {
  const p = db.prisma;
  const user = await p.user.create({ data: { email: `cascade-${kind}@example.test` } });
  const domain = await p.domain.create({ data: { name: kind, slug: kind, tenantId: "tenant_default" } });
  const products = await Promise.all(["a", "b"].map((name) => p.product.create({ data: { domainId: domain.id, name, slug: name } })));
  const entities = await Promise.all(products.map((product) => p.entity.create({ data: {
    tenantId: "tenant_default", domainId: domain.id, productId: product.id, name: "Record", slug: "record",
    ownerId: user.id, hasUnpublishedChanges: false, typespecSource: "model Record { value: string; }",
    metadata: { keep: "preserved", sourceStale: false },
  } })));
  const fields = await Promise.all(entities.map((entity) => p.field.create({ data: {
    entityId: entity.id, name: "value", slug: "value", sortOrder: 0, type: kind === "enum" ? "enum" : "string", aliases: ["A"],
    decorators: kind === "enum" ? { enumName: "Shared", typespec: { validation: { pattern: "A" } } } : { scalarName: "Shared", typespec: { validation: { maxLength: 2 } } },
  } })));
  const beforeSibling = await p.field.findUniqueOrThrow({ where: { id: fields[1].id } });
  await p.$transaction(async (tx) => {
    if (kind === "enum") await cascadeEnumToFields(tx, { domainId: domain.id, productId: products[0].id, enum: { name: "Shared", values: ["A", "B"] } });
    else await cascadeScalarToFields(tx, { domainId: domain.id, productId: products[0].id, scalar: { name: "Shared", baseType: "string", constraints: { maxLength: 3 } } });
  });
  const own = await p.entity.findUniqueOrThrow({ where: { id: entities[0].id } });
  const sibling = await p.entity.findUniqueOrThrow({ where: { id: entities[1].id } });
  expect(own.hasUnpublishedChanges).toBe(true);
  expect(own.metadata).toMatchObject({ keep: "preserved", sourceStale: true });
  expect(sibling.hasUnpublishedChanges).toBe(false);
  expect(sibling.metadata).toMatchObject({ keep: "preserved", sourceStale: false });
  expect(await p.field.findUniqueOrThrow({ where: { id: fields[1].id } })).toEqual(beforeSibling);
});

it("a tenant-level enum cascades to the tenant's own entities and every domain, except where a domain's or product's own enum of the same name shadows it", async () => {
  const p = db.prisma;
  const user = await p.user.create({ data: { email: "cascade-tenant-enum@example.test" } });
  const tenant = await p.tenant.create({ data: { name: "Cascade T", slug: "cascade-t" } });
  const domains = await Promise.all(["open", "shadowed", "partly"].map((name) => p.domain.create({ data: { name, slug: name, tenantId: tenant.id } })));
  const products = await Promise.all(domains.map((d) => p.product.create({ data: { domainId: d.id, name: "P", slug: `p-${d.slug}` } })));
  const shadowProduct = await p.product.create({ data: { domainId: domains[2].id, name: "Q", slug: "q-partly" } });
  const shared = await p.sharedEnum.create({ data: { name: "Status", values: ["A"], tenantId: tenant.id } });
  await p.sharedEnum.create({ data: { name: "Status", values: ["A"], tenantId: tenant.id, domainId: domains[1].id } });
  await p.sharedEnum.create({ data: { name: "Status", values: ["A"], tenantId: tenant.id, domainId: domains[2].id, productId: shadowProduct.id } });
  const fieldIn = async (domainId: string, productId: string) => {
    const e = await p.entity.create({ data: { tenantId: tenant.id, domainId, productId, name: `E${productId.slice(-4)}`, slug: `e-${productId}`, ownerId: user.id, hasUnpublishedChanges: false } });
    return p.field.create({ data: { entityId: e.id, name: "status", slug: "status", sortOrder: 0, type: "enum", aliases: ["A"], decorators: { enumName: "Status", typespec: { validation: { pattern: "A" } } } } });
  };
  const tenantEntity = await p.entity.create({ data: { tenantId: tenant.id, name: "TenantLevel", slug: "tenant-level", ownerId: user.id, hasUnpublishedChanges: false } });
  const tenantLevel = await p.field.create({ data: { entityId: tenantEntity.id, name: "status", slug: "status", sortOrder: 0, type: "enum", aliases: ["A"], decorators: { enumName: "Status", typespec: { validation: { pattern: "A" } } } } });
  const open = await fieldIn(domains[0].id, products[0].id);
  const shadowedDomain = await fieldIn(domains[1].id, products[1].id);
  const partlyOpen = await fieldIn(domains[2].id, products[2].id);
  const shadowedProduct = await fieldIn(domains[2].id, shadowProduct.id);

  const touched = new Set<string>();
  await p.$transaction((tx) => cascadeTenantEnumToFields(tx, { tenantId: tenant.id, enumId: shared.id, enum: { name: "Status", values: ["A", "B"] } }, touched));
  expect(touched.size).toBe(3);

  const aliases = async (id: string) => (await p.field.findUniqueOrThrow({ where: { id } })).aliases;
  expect(await aliases(open.id)).toEqual(["A", "B"]);
  expect(await aliases(tenantLevel.id)).toEqual(["A", "B"]); // an entity with no domain follows the tenant-level enum too
  expect((await p.entity.findUniqueOrThrow({ where: { id: tenantEntity.id } })).hasUnpublishedChanges).toBe(true);
  expect(await aliases(partlyOpen.id)).toEqual(["A", "B"]);
  expect(await aliases(shadowedDomain.id)).toEqual(["A"]);
  expect(await aliases(shadowedProduct.id)).toEqual(["A"]);
});
