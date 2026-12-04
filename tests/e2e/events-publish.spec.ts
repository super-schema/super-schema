/**
 * Event publish E2E (self-contained events; spec 2026-10-15-events-self-contained-design §5 publish and versions, with publish-is-deploy
 * and snapshot versioning): an event is built in the Design tab (server, channel, a message whose payload is a PUBLISHED entity version,
 * operation), saved and published: Publish cuts 1.0.0_snapshot and delivers it to the first environment. Republishing an unreleased
 * snapshot updates it in place; the first promotion (Deployments board) releases 1.0.0; after that a description edit is suggested as
 * PATCH (1.0.1_snapshot). The Versions tab lists 1.0.1_snapshot and 1.0.0 and shows each version's stored code with its `info.version`;
 * the Used by tab says nothing references the event; changing the payload to another entity suggests MAJOR against the release and
 * refuses the lower option; an unpinned payload lists a blocker.
 *
 * Delivery goes through the mock schema registry of helpers/registry-delivery.ts: the app must run with
 * `WEBHOOK_ALLOW_PRIVATE_TARGETS=1` and the run sets `E2E_REGISTRY_MOCK=1`, else the spec is skipped (`@external`).
 *
 * Everything goes through the real UI. The domain, the product and the two payload entities (each with a published 1.0) are
 * fixtures (helpers/db.ts, helpers/entity-versions.ts); `deleteNavFixtures` removes them in `afterAll`, and the domain cascade takes
 * the events and their versions with them. Publishing an EVENT writes immutable PUBLISH_VERSION audit rows into the shared database
 * that no cleanup can remove (that is what is being tested): the entities are therefore written as rows, never published through
 * the app.
 *
 * PREREQS: see helpers/auth.ts and helpers/db.ts (PostgreSQL provider, seeded admin, app on :3000).
 *
 * SELECTORS: the builder flows are in helpers/event-builder.ts. The publish controls are `event-publish` (the header's split button,
 * which names what the first environment has), `confirm-publish` / `publish-deliver` / `bump-patch` / `bump-minor` / `bump-major` (the
 * shared publish dialog),
 * `event-tab-versions` / `event-tab-used-by`, `event-version-list` with a "View vX.Y" button per row, `event-version-code-text`
 * (the read-only editor) and `used-by-panel`. If a step fails on a locator, adjust it there, not in the flow.
 */
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./helpers/fixtures";
import { createNavFixtures, deleteNavFixtures, disconnectDb, type NavFixtures } from "./helpers/db";
import { createPublishedEntity, type PublishedEntity } from "./helpers/entity-versions";
import {
  addChannel, addMessage, addOperation, addServer, BUILDER_ID, centerPanel, createEventFromMenu, expectNoRawDbText, productUrlOf, pickEntity,
} from "./helpers/event-builder";
import { REGISTRY_MOCK_ENABLED, setUpRegistryDelivery, type RegistryDelivery } from "./helpers/registry-delivery";

const PUBLISH_TIMEOUT = 120_000;

let fixtures: NavFixtures | undefined;
let orderA: PublishedEntity | undefined;
let orderB: PublishedEntity | undefined;
let delivery: RegistryDelivery | undefined;

/** What the first test creates and the later tests read. */
const flow = { s: "", eventName: "", eventSlug: "", messageKey: "", description: "" };

test.beforeAll(async () => {
  if (!REGISTRY_MOCK_ENABLED) return;
  fixtures = await createNavFixtures();
  delivery = await setUpRegistryDelivery(fixtures);
  const s = Date.now().toString(36);
  orderA = await createPublishedEntity(fixtures, `PubOrderA${s}`, ["1.0"]);
  orderB = await createPublishedEntity(fixtures, `PubOrderB${s}`, ["1.0"]);
});

test.afterAll(async () => {
  try {
    await delivery?.restore();
    // Deletes the edge rows first, then the domain: the product with its entities, events and event versions.
    await deleteNavFixtures(fixtures);
  } finally {
    await disconnectDb();
  }
});

const need = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) throw new Error(`${what} fixture was not created`);
  return value;
};

const publishButton = (page: Page): Locator => centerPanel(page).getByTestId("event-publish");
/** The environment Publish delivers to (the tenant's first). */
const firstEnv = (): string => need(delivery, "registry delivery").environments[0];
const dialogOf = (page: Page): Locator => page.getByRole("dialog");

/** Save in the builder and wait for the confirmation: the first save compiles the action module and validates every pin. */
async function save(page: Page): Promise<void> {
  const main = centerPanel(page);
  await main.getByTestId(BUILDER_ID.save).click();
  await expect(page.getByText("Draft saved").first()).toBeVisible({ timeout: 60_000 });
  await expect(main.getByTestId(BUILDER_ID.status)).toHaveText("No unsaved changes");
}

/** Opens the Publish dialog and waits until its preview has loaded (the confirm button is there, enabled or not). */
async function openPublishDialog(page: Page): Promise<Locator> {
  await publishButton(page).click();
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("confirm-publish")).toBeVisible({ timeout: 90_000 });
  return dialog;
}

async function cancelDialog(page: Page): Promise<void> {
  const dialog = dialogOf(page);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
}

/** Confirms the open dialog (step 1 cuts the version and prepares its delivery), delivers the reviewed plan (step 2), and waits for the toast. */
async function confirmPublish(page: Page, label: string): Promise<void> {
  const dialog = dialogOf(page);
  await dialog.getByTestId("confirm-publish").click();
  await dialog.getByTestId("publish-deliver").click({ timeout: PUBLISH_TIMEOUT });
  await expect(page.getByText(new RegExp(`Publishing .* v${label.replace(".", "\\.")}`)).first()).toBeVisible({ timeout: PUBLISH_TIMEOUT });
  await expect(dialog).toBeHidden();
}

test.describe("event publish end to end", () => {
  // The tests share the state `flow` carries: a failure in the first one makes the rest meaningless.
  test.describe.configure({ mode: "serial" });
  // A literal reason: the suite guard reads it from the source (tests/unit/e2e-suite-guard.test.ts).
  test.skip(!REGISTRY_MOCK_ENABLED, "needs the app started with WEBHOOK_ALLOW_PRIVATE_TARGETS=1 and E2E_REGISTRY_MOCK=1 (helpers/registry-delivery.ts)");

  test("build an event → Publish waits for Save → publish 1.0.0_snapshot to the first environment", { tag: ["@regression", "@external"] }, async ({ authedPage: page }) => {
    test.setTimeout(420_000);
    const main = centerPanel(page);
    const f = need(fixtures, "navigation");
    const entity = need(orderA, "payload entity");
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    flow.s = Date.now().toString(36);
    flow.eventName = `publish-events-${flow.s}`;

    await test.step("create the event and build a server, channel, message with a published payload entity, and an operation", async () => {
      flow.eventSlug = await createEventFromMenu(page, productUrlOf(f), flow.eventName);
      // A new event is on no environment yet (the header's split Publish button says where things stand).
      await expect(publishButton(page)).toContainText(`not on ${firstEnv()} yet`);
      await addServer(page, `kafka-${flow.s}.internal:9092`);
      const channelKey = await addChannel(page, "orders.v1");
      flow.messageKey = await addMessage(page, `Order created ${flow.s}`, entity.name, channelKey);
      await addOperation(page, "publishOrderCreated", channelKey, flow.messageKey);
    });

    await test.step("Publish is disabled, and says why, while the changes are unsaved", async () => {
      await expect(main.getByTestId(BUILDER_ID.status)).toHaveText("Unsaved changes");
      await expect(publishButton(page)).toBeDisabled();
      await expect(publishButton(page)).toContainText("save first");
    });

    await test.step("Save, then Publish is enabled", async () => {
      await save(page);
      await expect(publishButton(page)).toBeEnabled();
      await expectNoRawDbText(page);
    });

    await test.step("Publish offers 1.0.0_snapshot for a first publish, and delivers it with the change summary", async () => {
      const dialog = await openPublishDialog(page);
      await expect(dialog.getByText(/First publish of/)).toContainText("v1.0.0_snapshot");
      await expect(dialog.getByTestId("confirm-publish")).toBeEnabled();
      await expect(dialog.getByTestId("confirm-publish")).toContainText("v1.0.0_snapshot");
      await dialog.getByRole("textbox").fill("First cut");
      await confirmPublish(page, "1.0.0_snapshot");
      await expect(publishButton(page)).toContainText(`${firstEnv()} has 1.0`, { timeout: 60_000 });
      await expect(publishButton(page)).toContainText("Up to date");
      await expectNoRawDbText(page);
    });

    await test.step("with nothing changed, Publish is disabled: the header says the first environment is up to date", async () => {
      await expect(publishButton(page)).toBeDisabled();
      await expect(publishButton(page)).toContainText("Up to date");
    });

    expect(pageErrors, "uncaught browser exceptions").toEqual([]);
  });

  test("republishing the open snapshot updates it in place; once released, a description edit suggests PATCH and publishes 1.0.1", { tag: ["@regression", "@external"] }, async ({ authedPage: page }) => {
    test.setTimeout(480_000);
    const main = centerPanel(page);
    const f = need(fixtures, "navigation");
    const [first, second] = need(delivery, "registry delivery").environments;
    flow.description = `Edited ${flow.s}`;

    await page.goto(`${productUrlOf(f)}/events/${flow.eventSlug}`);
    await expect(publishButton(page)).toContainText(`${first} has 1.0`, { timeout: 60_000 });

    await test.step("edit the description and Save: Publish updates the open snapshot in place, no new version", async () => {
      await main.getByTestId(BUILDER_ID.outline("metadata")).click();
      await main.getByRole("textbox", { name: "Description" }).fill(flow.description);
      await save(page);
      await expect(publishButton(page)).toBeEnabled({ timeout: 60_000 });
      const dialog = await openPublishDialog(page);
      await expect(dialog.getByText(/It becomes v1\.0\.0_snapshot/)).toBeVisible();
      await expect(dialog.getByTestId("confirm-publish")).toContainText("v1.0.0_snapshot");
      await confirmPublish(page, "1.0.0_snapshot");
      await expect(publishButton(page)).toContainText("Up to date", { timeout: 60_000 });
    });

    await test.step("the first promotion releases 1.0.0 (Deployments board)", async () => {
      await main.getByTestId("event-tab-deployments").click();
      const board = main.getByTestId("deployments-board");
      await expect(board).toBeVisible({ timeout: 60_000 });
      await board.locator('[data-testid^="promote-"]').first().click();
      const dialog = dialogOf(page);
      await dialog.getByRole("button", { name: "Release 1.0.0_snapshot as 1.0.0" }).click({ timeout: PUBLISH_TIMEOUT });
      await dialog.getByRole("button", { name: `Deliver to ${second}` }).click({ timeout: PUBLISH_TIMEOUT });
      await expect(dialog).toBeHidden({ timeout: PUBLISH_TIMEOUT });
      await expect(board.getByTestId(`board-column-${second}`).locator('[data-testid^="board-card-"]').first()).toContainText("1.0.0", { timeout: 60_000 });
    });

    await test.step("edit again and Save: a documentation change suggests PATCH (1.0.1) against the release, and publishes it", async () => {
      await main.getByTestId("event-tab-design").click();
      await main.getByTestId(BUILDER_ID.outline("metadata")).click();
      await main.getByRole("textbox", { name: "Description" }).fill(`${flow.description} again`);
      await save(page);
      await expect(publishButton(page)).toBeEnabled({ timeout: 60_000 });
      const dialog = await openPublishDialog(page);
      await expect(dialog.getByText(/Latest published:/)).toContainText("v1.0.0");
      await expect(dialog.getByText(/Latest published:/)).toContainText("PATCH");
      await expect(dialog.getByTestId("bump-patch")).toHaveAttribute("aria-checked", "true");
      await expect(dialog.getByTestId("bump-minor")).toBeEnabled();
      await expect(dialog.getByTestId("confirm-publish")).toContainText("v1.0.1_snapshot");
      await confirmPublish(page, "1.0.1_snapshot");
      await expect(publishButton(page)).toContainText(`${first} has 1.0.1`, { timeout: 60_000 });
      await expectNoRawDbText(page);
    });
  });

  test("the Versions tab lists 1.0.1_snapshot and 1.0.0, and View shows each stored version's info.version", { tag: ["@regression", "@external"] }, async ({ authedPage: page }) => {
    test.setTimeout(240_000);
    const main = centerPanel(page);
    const f = need(fixtures, "navigation");

    await page.goto(`${productUrlOf(f)}/events/${flow.eventSlug}`);
    await main.getByTestId("event-tab-versions").click();
    await expect(page).toHaveURL(/[?&]tab=versions\b/);

    // Newest first: the open snapshot, then the release (the snapshot republished in place before the release left one version, not two).
    const rows = main.getByTestId("event-version-list").getByRole("listitem");
    await expect(rows).toHaveCount(2, { timeout: 60_000 });
    await expect(rows.nth(0)).toContainText("v1.0.1_snapshot");
    await expect(rows.nth(0)).toContainText("PATCH");
    await expect(rows.nth(1)).toContainText("v1.0.0");
    await expect(rows.nth(1)).toContainText("INITIAL");

    const code = main.getByTestId("event-version-code-text");
    await rows.nth(1).getByRole("button", { name: /^View/ }).click();
    await expect(page).toHaveURL(/[?&]version=1\.0\.0\b/);
    await expect(code).toContainText(/version:\s*['"]?1\.0\.0['"]?/, { timeout: 60_000 });
    await main.getByTestId("version-code-format-json").click();
    await expect(code).toContainText(/"version":\s*"1\.0\.0"/);

    await rows.nth(0).getByRole("button", { name: /^View/ }).click();
    await expect(page).toHaveURL(/[?&]version=1\.0\.1_snapshot\b/);
    await expect(code).toContainText(/"version":\s*"1\.0\.1_snapshot"/, { timeout: 60_000 });

    // The link is a deep link: a reload opens the same version.
    await page.reload();
    await expect(main.getByTestId("event-version-code-text")).toContainText(/1\.0\.1_snapshot/, { timeout: 60_000 });
    await expect(main.getByTestId("event-version-list").getByRole("listitem").nth(0).getByRole("button", { name: /^View/ })).toHaveAttribute("aria-pressed", "true");
    await expectNoRawDbText(page);
  });

  test("the Used by tab says no other event references this one", { tag: ["@regression", "@external"] }, async ({ authedPage: page }) => {
    test.setTimeout(180_000);
    const main = centerPanel(page);
    const f = need(fixtures, "navigation");

    await page.goto(`${productUrlOf(f)}/events/${flow.eventSlug}`);
    await main.getByTestId("event-tab-used-by").click();
    await expect(page).toHaveURL(/[?&]tab=used-by\b/);
    await expect(main.getByTestId("used-by-panel")).toContainText("No other event references this one.", { timeout: 60_000 });
    await expectNoRawDbText(page);
  });

  test("another payload entity suggests MAJOR and refuses the lower option; an unpinned payload lists a blocker", { tag: ["@regression", "@external"] }, async ({ authedPage: page }) => {
    test.setTimeout(420_000);
    const main = centerPanel(page);
    const f = need(fixtures, "navigation");
    const other = need(orderB, "second payload entity");
    const picker = main.getByTestId(BUILDER_ID.payloadPicker);

    await page.goto(`${productUrlOf(f)}/events/${flow.eventSlug}`);
    await expect(publishButton(page)).toContainText(`${firstEnv()} has 1.0.1`, { timeout: 60_000 });

    await test.step("move the payload to another entity and Save", async () => {
      await main.getByTestId(BUILDER_ID.outline("messages")).click();
      // An existing message opens on its first pane; the payload picker is on Payload.
      await main.getByTestId(BUILDER_ID.messagePane("payload")).click();
      await pickEntity(picker, "Payload", other.name);
      await save(page);
    });

    await test.step("the dialog suggests MAJOR (v2.0.0), the lower option is disabled", async () => {
      const dialog = await openPublishDialog(page);
      // The suggestion is against the latest RELEASE (1.0.0); the open 1.0.1_snapshot is what this publish would replace.
      await expect(dialog.getByText(/Latest published:/)).toContainText("v1.0.0");
      await expect(dialog.getByText(/Latest published:/)).toContainText("MAJOR");
      await expect(dialog.getByTestId("bump-minor")).toBeDisabled();
      await expect(dialog.getByTestId("bump-major")).toHaveAttribute("aria-checked", "true");
      await expect(dialog.getByTestId("confirm-publish")).toContainText("v2.0.0_snapshot");
      await expect(dialog.getByText("These changes are breaking, so they can only be published as a major version.")).toBeVisible();
      await cancelDialog(page);
    });

    await test.step("unpin the payload and Save: the dialog lists the unpinned pin as a blocker, once, and cannot publish", async () => {
      await picker.getByLabel("Payload version").selectOption("");
      await save(page);
      const dialog = await openPublishDialog(page);
      await expect(dialog.getByText("Cannot publish yet")).toBeVisible();
      const blockers = dialog.getByRole("alert").getByRole("listitem");
      await expect(blockers.filter({ hasText: `${other.name} has no published version pinned` })).toHaveCount(1);
      await expect(dialog.getByTestId("confirm-publish")).toBeDisabled();
      await expectNoRawDbText(page);
      await cancelDialog(page);
    });
  });
});
