/**
 * Event Deployments board E2E (spec 2026-12-03-event-deployments-board-design): an event is built and published (Publish delivers to the
 * FIRST environment only, through a schema registry workflow), the Deployments tab shows the version on the first column with a green
 * chip, `Promote →` opens the promotion dialog, the snapshot is released, delivered to the second environment, and the card appears on
 * the second column. The Publish tab has no environment tabs any more.
 *
 * Delivery goes through the mock schema registry of helpers/registry-delivery.ts (no GitHub needed). PREREQS beyond helpers/auth.ts and
 * helpers/db.ts: the app runs with `WEBHOOK_ALLOW_PRIVATE_TARGETS=1` and the run sets `E2E_REGISTRY_MOCK=1` (see that helper); without
 * them the spec is skipped with the reason, and carries `@external` so the skipped-test gate accepts that.
 */
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./helpers/fixtures";
import { createNavFixtures, deleteNavFixtures, disconnectDb, type NavFixtures } from "./helpers/db";
import { createPublishedEntity, type PublishedEntity } from "./helpers/entity-versions";
import {
  addChannel, addMessage, addOperation, addServer, BUILDER_ID, centerPanel, createEventFromMenu, expectNoRawDbText, productUrlOf,
} from "./helpers/event-builder";
import { REGISTRY_MOCK_ENABLED, setUpRegistryDelivery, type RegistryDelivery } from "./helpers/registry-delivery";

const PUBLISH_TIMEOUT = 120_000;

let fixtures: NavFixtures | undefined;
let entity: PublishedEntity | undefined;
let delivery: RegistryDelivery | undefined;
let environments: string[] = [];

test.beforeAll(async () => {
  if (!REGISTRY_MOCK_ENABLED) return;
  fixtures = await createNavFixtures();
  delivery = await setUpRegistryDelivery(fixtures);
  environments = delivery.environments;
  if (environments.length < 2) throw new Error("The board needs at least two tenant environments");
  entity = await createPublishedEntity(fixtures, `BoardOrder${Date.now().toString(36)}`, ["1.0"]);
});

test.afterAll(async () => {
  try {
    await delivery?.restore();
    await deleteNavFixtures(fixtures);
  } finally {
    await disconnectDb();
  }
});

const need = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) throw new Error(`${what} fixture was not created`);
  return value;
};

const dialogOf = (page: Page): Locator => page.getByRole("dialog");

test.describe("event deployments board end to end", () => {
  // A literal reason: the suite guard reads it from the source (tests/unit/e2e-suite-guard.test.ts).
  test.skip(!REGISTRY_MOCK_ENABLED, "needs the app started with WEBHOOK_ALLOW_PRIVATE_TARGETS=1 and E2E_REGISTRY_MOCK=1 (helpers/registry-delivery.ts)");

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
