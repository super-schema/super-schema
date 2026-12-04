/**
 * Event Deployments board E2E (spec 2026-12-03-event-deployments-board-design): an event is built and published (Publish delivers to the
 * FIRST environment only, through a schema registry workflow), the Deployments tab shows the version on the first column with a green
 * chip, `Promote →` opens the promotion dialog, the snapshot is released, delivered to the second environment, and the card appears on
 * the second column. The Publish tab has no environment tabs any more.
 *
 * A registry workflow is used because it is the one delivery path that needs no GitHub: the spec starts a small in-process mock of the
 * Confluent registry REST API and seeds a connection and a default workflow that point at it (rows, like `entity-versions.ts`: the
 * workflow editor is not what is tested here).
 *
 * PREREQS beyond helpers/auth.ts and helpers/db.ts: the APP must be allowed to call the mock, which listens on 127.0.0.1, so it must run
 * with `WEBHOOK_ALLOW_PRIVATE_TARGETS=1` (src/lib/webhook-transport.ts). The release runner (scripts/e2e-env.mjs) deliberately blanks that
 * variable, so a release run cannot satisfy this; against a dev server started by hand it can. Without it the spec is skipped with the
 * reason, and carries `@external` so the skipped-test gate accepts that. Set `E2E_REGISTRY_MOCK=1` to say the app was started that way.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./helpers/fixtures";
import { activeTenantId, createNavFixtures, deleteNavFixtures, disconnectDb, pg, seededOwnerId, type NavFixtures } from "./helpers/db";
import { createPublishedEntity, type PublishedEntity } from "./helpers/entity-versions";
import {
  addChannel, addMessage, addOperation, addServer, BUILDER_ID, centerPanel, createEventFromMenu, expectNoRawDbText, productUrlOf,
} from "./helpers/event-builder";

const PUBLISH_TIMEOUT = 120_000;
const MOCK_ENABLED = process.env.E2E_REGISTRY_MOCK === "1";

let fixtures: NavFixtures | undefined;
let entity: PublishedEntity | undefined;
let registry: Server | undefined;
let connectionId = "";
let workflowId = "";
let environments: string[] = [];

/** Subjects the mock holds: subject -> registered schemas (version = index + 1, id = global counter). */
const subjects = new Map<string, { id: number; schema: string }[]>();
let nextId = 100;

/** The part of the Confluent registry API delivery uses (src/lib/deployments/registry.ts): idempotent POST /subjects/<s>, register, config. */
function mockRegistry(): Server {
  return createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const send = (status: number, body: unknown) => { res.writeHead(status, { "Content-Type": "application/vnd.schemaregistry.v1+json" }); res.end(JSON.stringify(body)); };
      const url = new URL(req.url ?? "/", "http://mock");
      const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
      const body = raw ? JSON.parse(raw) as { schema?: string } : {};
      if (parts[0] === "subjects" && parts.length === 1) return send(200, [...subjects.keys()]);
      // Delivery checks compatibility once a subject exists (the second delivery of the same event).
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

/** A default registry workflow for the fixture product on the tenant's FIRST environment, pointing at the mock. Returns the pipeline. */
async function seedRegistryWorkflow(f: NavFixtures, url: string): Promise<string[]> {
  const db = pg();
  const ownerId = await seededOwnerId();
  const tenantId = await activeTenantId();
  const tenant = await db.query(`SELECT "deploymentEnvironments" FROM tenants WHERE id = $1`, [tenantId]);
  const pipeline = tenant.rows[0].deploymentEnvironments as string[];
  if (pipeline.length < 2) throw new Error("The board needs at least two tenant environments");
  const stamp = Date.now().toString(36);
  connectionId = `e2econn${stamp}`;
  workflowId = `e2ewf${stamp}`;
  // `none` credentials are plain JSON (a value without the `enc:v1:` prefix is read as it is, src/lib/crypto/secret-box.ts).
  await db.query(
    `INSERT INTO deployment_connections (id, "tenantId", name, method, config, credentials, "createdBy", "updatedAt")
     VALUES ($1, $2, $3, 'registry', $4, $5, $6, now())`,
    [connectionId, tenantId, `e2e-registry-${stamp}`, JSON.stringify({ url }), JSON.stringify({ authType: "none" }), ownerId]
  );
  await db.query(
    `INSERT INTO deployment_workflows (id, "tenantId", "productId", "connectionId", name, format, "supportedTargets", environment, settings, "isDefault", "createdBy", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, 'asyncapi', ARRAY['asyncapi'], $6, $7, true, $8, now())`,
    [workflowId, tenantId, f.product.id, connectionId, `e2e-board-${stamp}`, pipeline[0], JSON.stringify({ subjectStrategy: "topic-record" }), ownerId]
  );
  return pipeline;
}

/** The tenant settings this spec changes, as they were before (restored after). */
let savedTenant: { eventAuthoring: unknown; deploymentTargetMethods: unknown } | undefined;

test.beforeAll(async () => {
  if (!MOCK_ENABLED) return;
  fixtures = await createNavFixtures();
  // Servers and channels are off by default (Tenant → Authoring), and the event this spec builds needs both. AsyncAPI is Git and API
  // until an administrator allows the registry for it (src/lib/deployments/target-methods.ts), and this spec delivers through a registry.
  const tenant = await pg().query(`SELECT "eventAuthoring", "deploymentTargetMethods" FROM tenants WHERE id = $1`, [fixtures.tenantId]);
  const row = tenant.rows[0] as { eventAuthoring?: unknown; deploymentTargetMethods?: unknown } | undefined;
  savedTenant = { eventAuthoring: row?.eventAuthoring ?? {}, deploymentTargetMethods: row?.deploymentTargetMethods ?? {} };
  await pg().query(
    `UPDATE tenants SET "eventAuthoring" = COALESCE("eventAuthoring", '{}'::jsonb) || '{"servers": true, "channels": true}'::jsonb,
       "deploymentTargetMethods" = COALESCE("deploymentTargetMethods", '{}'::jsonb) || '{"asyncapi": ["git", "http", "registry"]}'::jsonb
     WHERE id = $1`,
    [fixtures.tenantId],
  );
  entity = await createPublishedEntity(fixtures, `BoardOrder${Date.now().toString(36)}`, ["1.0"]);
  registry = mockRegistry();
  await new Promise<void>((resolve) => registry!.listen(0, "127.0.0.1", resolve));
  environments = await seedRegistryWorkflow(fixtures, `http://127.0.0.1:${(registry.address() as AddressInfo).port}`);
});

test.afterAll(async () => {
  try {
    // The runs reference the workflow (deployment_runs_workflowId_fkey), so they go first.
    if (workflowId) await pg().query(`DELETE FROM deployment_runs WHERE "workflowId" = $1`, [workflowId]);
    if (workflowId) await pg().query(`DELETE FROM deployment_workflows WHERE id = $1`, [workflowId]);
    if (connectionId) await pg().query(`DELETE FROM deployment_connections WHERE id = $1`, [connectionId]);
    if (fixtures && savedTenant) {
      await pg().query(
        `UPDATE tenants SET "eventAuthoring" = $1::jsonb, "deploymentTargetMethods" = $2::jsonb WHERE id = $3`,
        [JSON.stringify(savedTenant.eventAuthoring), JSON.stringify(savedTenant.deploymentTargetMethods), fixtures.tenantId],
      );
    }
    await deleteNavFixtures(fixtures);
  } finally {
    await new Promise<void>((resolve) => (registry ? registry.close(() => resolve()) : resolve()));
    await disconnectDb();
  }
});

const need = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) throw new Error(`${what} fixture was not created`);
  return value;
};

const dialogOf = (page: Page): Locator => page.getByRole("dialog");

test.describe("event deployments board end to end", () => {
  test.skip(!MOCK_ENABLED, "needs the app started with WEBHOOK_ALLOW_PRIVATE_TARGETS=1 and E2E_REGISTRY_MOCK=1 (the release runner blanks that variable)");

  test("publish lands on the first environment, the board promotes it to the second", { tag: ["@regression", "@external"] }, async ({ authedPage: page }) => {
    test.setTimeout(480_000);
    const main = centerPanel(page);
    const f = need(fixtures, "navigation");
    const payload = need(entity, "payload entity");
    const [first, second] = environments;
    const s = Date.now().toString(36);
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await test.step("build and save an event", async () => {
      await createEventFromMenu(page, productUrlOf(f), `board-events-${s}`);
      await addServer(page, `kafka-${s}.internal:9092`);
      const channelKey = await addChannel(page, "orders.v1");
      const messageKey = await addMessage(page, `Order created ${s}`, payload.name, channelKey);
      await addOperation(page, "publishOrderCreated", channelKey, messageKey);
      await main.getByTestId(BUILDER_ID.save).click();
      await expect(main.getByTestId(BUILDER_ID.status)).toHaveText("No unsaved changes", { timeout: 60_000 });
    });

    await test.step("Publish delivers to the first environment", async () => {
      await main.getByTestId("event-publish").click();
      const dialog = dialogOf(page);
      await expect(dialog.getByTestId("confirm-publish")).toBeVisible({ timeout: 90_000 });
      await dialog.getByTestId("confirm-publish").click();
      await dialog.getByTestId("publish-deliver").click({ timeout: PUBLISH_TIMEOUT });
      await expect(dialog).toBeHidden({ timeout: PUBLISH_TIMEOUT });
      // The header's split Publish button names what the first environment has (publish-is-deploy, mockup A).
      await expect(main.getByTestId("event-publish")).toContainText(`${first} has 1.0.0`, { timeout: 60_000 });
    });

    await test.step("the Publish tab names the first environment and has no environment tabs", async () => {
      await main.getByTestId("event-tab-publish").click();
      await expect(main.getByRole("heading", { name: new RegExp(`^Publish .* to ${first}$`) })).toBeVisible({ timeout: 60_000 });
      await expect(main.getByTestId("environment-tabs")).toHaveCount(0);
      await expect(main.getByRole("button", { name: "See all environments on Deployments" })).toBeVisible();
    });

    await test.step("the board shows the version on the first column with a green chip", async () => {
      await main.getByRole("button", { name: "See all environments on Deployments" }).click();
      const board = main.getByTestId("deployments-board");
      await expect(board).toBeVisible({ timeout: 60_000 });
      const firstColumn = board.getByTestId(`board-column-${first}`);
      const card = firstColumn.locator('[data-testid^="board-card-"]').first();
      await expect(card).toBeVisible({ timeout: 60_000 });
      await expect(card.getByTestId("status-chip")).toHaveAttribute("data-tone", "green");
      await expect(board.getByTestId(`board-column-${second}`).locator('[data-testid^="board-card-"]')).toHaveCount(0);
    });

    await test.step("Promote → releases the snapshot and delivers to the second environment", async () => {
      const board = main.getByTestId("deployments-board");
      await board.locator('[data-testid^="promote-"]').first().click();
      const dialog = dialogOf(page);
      // The test id is on the dialog element itself (DialogContent), not inside it.
      await expect(page.getByTestId("promotion-dialog")).toBeVisible();
      await dialog.getByRole("button", { name: /^Release .+ as .+$/ }).click({ timeout: PUBLISH_TIMEOUT });
      await dialog.getByRole("button", { name: `Deliver to ${second}` }).click({ timeout: PUBLISH_TIMEOUT });
      await expect(dialog).toBeHidden({ timeout: PUBLISH_TIMEOUT });
    });

    await test.step("the card is on the second column, with the released label and a green chip", async () => {
      const card = main.getByTestId(`board-column-${second}`).locator('[data-testid^="board-card-"]').first();
      await expect(card).toBeVisible({ timeout: 60_000 });
      await expect(card).not.toContainText("_snapshot");
      await expect(card.getByTestId("status-chip")).toHaveAttribute("data-tone", "green");
      await expectNoRawDbText(page);
    });

    expect(pageErrors, "uncaught browser exceptions").toEqual([]);
  });
});
