/**
 * A renamed field keeps the name its readers use as an Avro `aliases` entry. The emitter writes record aliases only, so the closure emission
 * adds the field aliases itself, on the stand-alone plan and on the combined plan, compiled by the REAL `tsp` (about 1 s each).
 */
import { describe, it, expect, vi, beforeAll } from "vitest";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });
vi.mock("@/lib/db", () => ({ prisma: {} }));

import type { PrismaEntityInput, PrismaFieldInput } from "@/lib/compiler/compiler.service";
import type { ClosureEntity, ReferenceClosure } from "@/lib/references/closure";
import { writeFieldReference, type EntityRef } from "@/lib/references/entity-reference";
import { avroFieldAliases } from "@/lib/metadata-attributes/emission";

let closureEmit: typeof import("@/lib/typespec-official/closure-emit");
beforeAll(async () => {
  closureEmit = await import("@/lib/typespec-official/closure-emit");
});

const field = (name: string, type: string, sortOrder: number, decorators: Record<string, unknown> = {}, extra: Partial<PrismaFieldInput> = {}): PrismaFieldInput => ({
  id: `f-${name}`, name, type, precision: null, scale: null, nullable: false, isKey: false,
  fieldNumber: null, description: "", classification: null, aliases: [], decorators, sortOrder, ...extra,
});

const renamedFrom = (oldName: string) => ({ typespec: { versioning: { renamedFrom: { version: "2.0.0", oldName } } } });

const CUSTOMER: EntityRef & { entityId: string } = { entityId: "c", domain: "Sales", product: "Orders", entity: "Customer" };

function member(id: string, entity: string, fields: PrismaFieldInput[]): ClosureEntity {
  const ref: EntityRef = { entityId: id, domain: "Sales", product: "Orders", entity };
  return {
    entityId: id,
    ref,
    source: "published",
    version: "1.0",
    fields: [field("id", "string", 0, {}, { isKey: true }), ...fields],
    entity: { id, name: entity, description: "", status: "PUBLISHED", version: 1, domainId: null, metadata: {}, domain: null },
  };
}

const customerFields = (): PrismaFieldInput[] => [
  // Renamed from `email`: the old name is an alias.
  field("mail", "string", 1, {}, { aliases: ["email", "email", "mail"] }),
  // Renamed from `tier_old`: the renamedFrom hint names it.
  field("tier", "string", 2, renamedFrom("tier_old")),
  // Not renamed: no alias.
  field("nickname", "string", 3),
];

const ENTITY: PrismaEntityInput = {
  id: "c", name: "Customer", description: "", status: "DRAFT", version: 1, domainId: "d1", metadata: {},
  domain: { id: "d1", name: "Sales", slug: "sales" },
};

describe("avroFieldAliases", () => {
  it("lists the non-enum field's aliases and renamedFrom name in Avro names, once each, without its own name", () => {
    expect(avroFieldAliases({ name: "mail", type: "string", aliases: ["email", "email", "mail"], decorators: renamedFrom("e-mail") })).toEqual(["email", "e_mail"]);
    expect(avroFieldAliases({ name: "tier", type: "string", aliases: [], decorators: renamedFrom("tier_old") })).toEqual(["tier_old"]);
    expect(avroFieldAliases({ name: "nickname", type: "string", aliases: [], decorators: {} })).toEqual([]);
  });

  it("never reads an enum field's aliases: they are its symbols", () => {
    expect(avroFieldAliases({ name: "status", type: "enum", aliases: ["ACTIVE", "CLOSED"], decorators: renamedFrom("state") })).toEqual([]);
  });
});

describe("Avro emission keeps the old name of a renamed field as an alias (real emitter)", () => {
  it("stand-alone entity: the record's fields carry their aliases, a field that was not renamed carries none", async () => {
    const closure = closureEmit.standaloneClosure(ENTITY, [field("id", "string", 0, {}, { isKey: true }), ...customerFields()]);
    const emitted = await closureEmit.emitClosure(closure, "avro");
    if (!emitted.success) throw new Error(JSON.stringify(emitted.error));
    expect(emitted.data.files).toHaveLength(1);
    const record = JSON.parse(emitted.data.files[0].content);
    const fields = Object.fromEntries(record.fields.map((f: { name: string }) => [f.name, f]));
    expect(fields.mail.aliases).toEqual(["email"]);
    expect(fields.tier.aliases).toEqual(["tier_old"]);
    expect(fields.nickname).not.toHaveProperty("aliases");
    expect(fields.id).not.toHaveProperty("aliases");
  }, 120_000);

  it("combined plan: the referenced entity's file carries its field aliases, and so does its inline copy in the referencing file", async () => {
    const order = member("o", "Order", [field("buyer", "reference", 1, writeFieldReference({}, CUSTOMER) as Record<string, unknown>)]);
    const customer = member("c", "Customer", customerFields());
    const closure: ReferenceClosure = { root: order, entities: [order, customer], draftEntities: [], cycles: [], upgrades: [], notes: [] };
    const emitted = await closureEmit.emitClosure(closure, "avro");
    if (!emitted.success) throw new Error(JSON.stringify(emitted.error));
    const customerFile = emitted.data.files.find((f) => f.path.endsWith("Customer.avsc.json"));
    const orderFile = emitted.data.files.find((f) => f.path.endsWith("Order.avsc.json"));
    if (!customerFile || !orderFile) throw new Error(`files: ${emitted.data.files.map((f) => f.path).join(", ")}`);
    const fields = Object.fromEntries(JSON.parse(customerFile.content).fields.map((f: { name: string }) => [f.name, f]));
    expect(fields.mail.aliases).toEqual(["email"]);
    expect(fields.tier.aliases).toEqual(["tier_old"]);
    expect(fields.nickname).not.toHaveProperty("aliases");
    // Order's file holds Customer inline (its first use): the same record, so the same aliases.
    const inlined = Object.fromEntries(JSON.parse(orderFile.content).fields[1].type.fields.map((f: { name: string }) => [f.name, f]));
    expect(inlined.mail.aliases).toEqual(["email"]);
    expect(inlined.nickname).not.toHaveProperty("aliases");
  }, 120_000);
});
