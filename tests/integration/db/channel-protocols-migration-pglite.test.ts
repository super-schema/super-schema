// The channel-protocols migration rewrites stored event documents: a channel's address / protocol / servers / bindings / parameters move
// into `protocols: [{ … }]` (one box per protocol). Runs the real migration file on a PGlite that has every earlier migration.
import { describe, it, expect } from "vitest";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { applyPgliteMigrations } from "@/lib/pglite-migrate";
import { parseEventDocument } from "@/lib/events/document/parse";

const NAME = "20261203100000_channel_protocols";
const SQL = readFileSync(`prisma/migrations/${NAME}/migration.sql`, "utf8");
const NOW = "CURRENT_TIMESTAMP";

async function onSchemaBefore(body: (db: PGlite) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "migrations-before-channel-protocols-"));
  for (const entry of readdirSync("prisma/migrations", { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== NAME) cpSync(join("prisma/migrations", entry.name), join(dir, entry.name), { recursive: true });
  }
  const db = new PGlite();
  try {
    await applyPgliteMigrations(db, dir);
    await body(db);
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const oldDocument = {
  documentVersion: 2,
  info: { title: "Orders" },
  servers: [{ key: "kafka-prod", protocol: "kafka", host: "kafka:9092" }],
  channels: [
    {
      key: "orders", address: "orders.{region}", protocol: "kafka", serverKeys: ["kafka-prod"],
      bindings: { kafka: { partitions: 6, bindingVersion: "0.5.0" }, amqp: { is: "routingKey", bindingVersion: "0.3.0" } },
      parameters: { region: { description: "Region" } }, title: "Orders", messageKeys: [],
    },
    { key: "plain", address: null, protocol: "pulsar", serverKeys: [], messageKeys: [] },
    { key: "done", protocols: [{ protocol: "mqtt", address: "a/b", serverKeys: [] }], messageKeys: [] },
  ],
  messages: [], operations: [], traits: [], externalRefs: [],
};

/** Every function of the migration, without the table rewrite and the DROPs. */
const functionsOnly = SQL.slice(0, SQL.indexOf("-- BEGIN rewrite"));

describe("migration 20261203100000_channel_protocols", { timeout: 180_000 }, () => {
  it("moves a channel into boxes: its own protocol first, one more box per other bindings protocol, parameters kept on each", async () => {
    await onSchemaBefore(async (db) => {
      await db.exec(functionsOnly);
      const res = await db.query<{ v: typeof oldDocument }>("SELECT superschema_channel_protocols($1::jsonb) AS v", [JSON.stringify(oldDocument)]);
      const [orders, plain, done] = res.rows[0].v.channels as Array<Record<string, unknown>>;
      expect(orders).toEqual({
        key: "orders", title: "Orders", messageKeys: [],
        protocols: [
          { protocol: "kafka", address: "orders.{region}", serverKeys: ["kafka-prod"], parameters: { region: { description: "Region" } }, bindings: { partitions: 6 } },
          { protocol: "amqp", address: "orders.{region}", serverKeys: [], parameters: { region: { description: "Region" } }, bindings: { is: "routingKey" } },
        ],
      });
      expect(plain).toEqual({ key: "plain", messageKeys: [], protocols: [{ protocol: "pulsar", address: null, serverKeys: [] }] });
      expect(done).toEqual(oldDocument.channels[2]);
      expect(parseEventDocument(res.rows[0].v).success).toBe(true);
    });
  });

  it("rewrites drafts and released source documents in place (the immutability trigger is restored after)", async () => {
    await onSchemaBefore(async (db) => {
      await db.exec(`INSERT INTO "users" ("id","email","updatedAt") VALUES ('u1','u1@example.test',${NOW})`);
      await db.exec(`INSERT INTO "domains" ("id","tenantId","name","slug","updatedAt") VALUES ('d1','tenant_default','D','d',${NOW})`);
      await db.exec(`INSERT INTO "products" ("id","domainId","name","slug","updatedAt") VALUES ('p1','d1','P','p',${NOW})`);
      const doc = JSON.stringify(oldDocument).replace(/'/g, "''");
      await db.exec(`INSERT INTO "event_specs" ("id","name","document","tenantId","domainId","productId","updatedAt") VALUES ('s1','orders','${doc}','tenant_default','d1','p1',${NOW})`);
      await db.exec(
        `INSERT INTO "event_spec_versions" ("id","eventSpecId","major","minor","sequence","document","sourceDocument","frozenTraits","changeKind","publishedById","releasedAt")
         VALUES ('v1','s1',1,0,1,'{}','${doc}','[]','INITIAL','u1',${NOW})`,
      );

      await db.exec(SQL);

      const draft = await db.query<{ v: typeof oldDocument }>(`SELECT "document" AS v FROM "event_specs" WHERE id = 's1'`);
      const source = await db.query<{ v: typeof oldDocument }>(`SELECT "sourceDocument" AS v FROM "event_spec_versions" WHERE id = 'v1'`);
      for (const stored of [draft.rows[0].v, source.rows[0].v]) {
        expect(parseEventDocument(stored).success).toBe(true);
        expect((stored.channels[0] as unknown as { protocols: unknown[] }).protocols).toHaveLength(2);
      }
      // The released row is immutable again.
      await expect(db.exec(`UPDATE "event_spec_versions" SET "sourceDocument" = '{}' WHERE id = 'v1'`)).rejects.toThrow();
      // The helper functions are gone.
      const left = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_proc WHERE proname LIKE 'superschema_%channel%'`);
      expect(left.rows[0].n).toBe(0);
    });
  });
});
