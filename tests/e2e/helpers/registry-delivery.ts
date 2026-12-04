/**
 * Publishing an event delivers it (publish-is-deploy): the product needs a default deployment workflow, and the event builder needs
 * servers and channels switched on (Tenant → Authoring, off by default). This helper gives a spec both, without GitHub: it starts a small
 * in-process mock of the Confluent schema registry REST API, seeds a registry connection and a default AsyncAPI workflow for the fixture
 * product on the tenant's FIRST environment, allows the registry method for AsyncAPI, and turns servers and channels on. `restore()` removes
 * what the spec made (its runs, workflow and connection) and stops the mock.
 *
 * The two TENANT switches are left on, deliberately: every spec shares the one tenant and runs in parallel workers, so a spec that put
 * them back when it finished would switch them off under another spec still publishing (seen: "This deployment method is not enabled for
 * the selected target" mid-promotion). Both are additive (a server/channel section and one more allowed method), and a release run's
 * database is thrown away at the end.
 *
 * PREREQ: the APP calls the mock on 127.0.0.1, so it must run with `WEBHOOK_ALLOW_PRIVATE_TARGETS=1` (src/lib/webhook-transport.ts). The
 * release runner (scripts/e2e-env.mjs) deliberately blanks that variable; against an app started by hand with it, set
 * `E2E_REGISTRY_MOCK=1`. Specs skip otherwise (with a literal reason string: the suite guard reads it from the source), and carry `@external` so the skipped-test gate accepts it.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { activeTenantId, pg, seededOwnerId, type NavFixtures } from "./db";

export const REGISTRY_MOCK_ENABLED = process.env.E2E_REGISTRY_MOCK === "1";

export interface RegistryDelivery {
  /** The tenant's environments in promotion order; publishing delivers to the first. */
  environments: string[];
  restore(): Promise<void>;
}

/** The part of the Confluent registry API delivery uses (src/lib/deployments/registry.ts): subjects, register, compatibility, config. */
function mockRegistry(): Server {
  const subjects = new Map<string, { id: number; schema: string }[]>();
  let nextId = 100;
  return createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const send = (status: number, body: unknown) => { res.writeHead(status, { "Content-Type": "application/vnd.schemaregistry.v1+json" }); res.end(JSON.stringify(body)); };
      const url = new URL(req.url ?? "/", "http://mock");
      const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
      const body = raw ? JSON.parse(raw) as { schema?: string } : {};
      if (parts[0] === "subjects" && parts.length === 1) return send(200, [...subjects.keys()]);
      // Delivery checks compatibility once a subject exists (a second delivery of the same event).
      if (parts[0] === "compatibility") return send(200, { is_compatible: true });
      if (parts[0] === "config") return req.method === "PUT" ? send(200, body) : send(404, { error_code: 40401 });
      if (parts[0] === "subjects" && parts.length >= 2) {
        const list = subjects.get(parts[1]) ?? [];
        if (parts[2] === "versions" && parts[3] === "latest") return list.length ? send(200, { version: list.length }) : send(404, { error_code: 40401 });
        if (parts[2] === "versions" && req.method === "POST") {
          const id = nextId++;
          subjects.set(parts[1], [...list, { id, schema: body.schema ?? "" }]);
          return send(200, { id });
        }
        if (parts.length === 2 && req.method === "POST") {
          const at = list.findIndex((s) => s.schema === body.schema);
          return at < 0 ? send(404, { error_code: 40403 }) : send(200, { id: list[at].id, version: at + 1, subject: parts[1] });
        }
      }
      return send(404, { error_code: 40401 });
    });
  });
}

/** Starts the mock and seeds everything publishing needs for the fixture product (see the file comment). */
export async function setUpRegistryDelivery(f: NavFixtures): Promise<RegistryDelivery> {
  const db = pg();
  const registry = mockRegistry();
  await new Promise<void>((resolve) => registry.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(registry.address() as AddressInfo).port}`;
  const ownerId = await seededOwnerId();
  const tenantId = await activeTenantId();

  const tenant = await db.query(`SELECT "deploymentEnvironments" FROM tenants WHERE id = $1`, [tenantId]);
  const environments = (tenant.rows[0] as { deploymentEnvironments: string[] }).deploymentEnvironments;
  // Idempotent, never undone (see the file comment). AsyncAPI is Git and API until an administrator allows the registry for it (src/lib/deployments/target-methods.ts).
  await db.query(
    `UPDATE tenants SET "eventAuthoring" = COALESCE("eventAuthoring", '{}'::jsonb) || '{"servers": true, "channels": true}'::jsonb,
       "deploymentTargetMethods" = COALESCE("deploymentTargetMethods", '{}'::jsonb) || '{"asyncapi": ["git", "http", "registry"]}'::jsonb
     WHERE id = $1`,
    [tenantId],
  );

  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const connectionId = `e2econn${stamp}`;
  const workflowId = `e2ewf${stamp}`;
  // `none` credentials are plain JSON (a value without the `enc:v1:` prefix is read as it is, src/lib/crypto/secret-box.ts).
  await db.query(
    `INSERT INTO deployment_connections (id, "tenantId", name, method, config, credentials, "createdBy", "updatedAt")
     VALUES ($1, $2, $3, 'registry', $4, $5, $6, now())`,
    [connectionId, tenantId, `e2e-registry-${stamp}`, JSON.stringify({ url }), JSON.stringify({ authType: "none" }), ownerId],
  );
  await db.query(
    `INSERT INTO deployment_workflows (id, "tenantId", "productId", "connectionId", name, format, "supportedTargets", environment, settings, "isDefault", "createdBy", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, 'asyncapi', ARRAY['asyncapi'], $6, $7, true, $8, now())`,
    [workflowId, tenantId, f.product.id, connectionId, `e2e-registry-${stamp}`, environments[0], JSON.stringify({ subjectStrategy: "topic-record" }), ownerId],
  );

  return {
    environments,
    async restore() {
      try {
        // The runs reference the workflow (deployment_runs_workflowId_fkey), so they go first.
        await db.query(`DELETE FROM deployment_runs WHERE "workflowId" = $1`, [workflowId]);
        await db.query(`DELETE FROM deployment_workflows WHERE id = $1`, [workflowId]);
        await db.query(`DELETE FROM deployment_connections WHERE id = $1`, [connectionId]);
      } finally {
        await new Promise<void>((resolve) => registry.close(() => resolve()));
      }
    },
  };
}
