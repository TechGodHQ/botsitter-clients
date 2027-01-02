/**
 * Playwright browser tests — BOTSITTERC-2 sidebar.
 *
 * The exported Expo web UI talks to the same-origin /api surface behind the
 * gateway-shaped loopback fixture (tests/browser/gateway-fixture.js), which
 * dispatches to the synthetic BotSitter contract fixture. No production
 * endpoint, credential or real conversation is involved.
 */
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

const BASE = "http://127.0.0.1:8090";
const ALLOWED_LOGIN = "shiv@example.invalid";
const WRONG_LOGIN = "eve@example.invalid";

interface FixtureTopic {
  id: string;
  name: string;
  folder_id: string | null;
  archived_at: string | null;
}

interface FixtureFolder {
  id: string;
  name: string;
  order: number;
}

interface FixtureState {
  folders: FixtureFolder[];
  topics: FixtureTopic[];
}

async function resetFixture(request: APIRequestContext) {
  await request.post(`${BASE}/__fixture/reset`);
}

async function fixtureState(request: APIRequestContext): Promise<FixtureState> {
  const response = await request.get(`${BASE}/__fixture/state`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as FixtureState;
}

function folderId(state: FixtureState, name: string): string {
  const folder = state.folders.find((entry) => entry.name === name);
  if (!folder) throw new Error(`fixture folder ${name} missing`);
  return folder.id;
}

function topicId(state: FixtureState, name: string): string {
  const topic = state.topics.find((entry) => entry.name === name);
  if (!topic) throw new Error(`fixture topic ${name} missing`);
  return topic.id;
}

async function gotoAllowed(page: Page) {
  await page.setExtraHTTPHeaders({ "tailscale-user-login": ALLOWED_LOGIN });
  await page.goto("/");
  await expect(page.locator('[data-testid="sidebar"]')).toBeVisible({ timeout: 15000 });
}

async function topicMenu(page: Page, id: string) {
  await page.getByTestId(`topic-menu-${id}`).click();
  await expect(page.getByTestId("dialog")).toBeVisible();
}

test.beforeEach(async ({ request }) => {
  await resetFixture(request);
});

test.describe("Sidebar on a wide screen", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Everything is first, then folders in order, then unfiled topics", async ({ page, request }) => {
    await gotoAllowed(page);
    const state = await fixtureState(request);
    const work = folderId(state, "Work");
    const studio = folderId(state, "Studio");

    await expect(page.getByTestId("everything-row")).toBeVisible();
    await expect(page.locator('[data-testid^="folder-name-"]')).toHaveText(["Work", "Studio"]);
    await expect(page.getByTestId(`topic-name-${topicId(state, "Launch check-in")}`)).toBeVisible();
    await expect(page.getByTestId(`topic-name-${topicId(state, "Reading list")}`)).toBeVisible();
    await expect(page.getByTestId(`folder-section-${work}`)).toContainText("Launch check-in");
    await expect(page.getByTestId(`folder-section-${studio}`)).toContainText("Garden plan");
    // The sidebar is visible beside the detail pane.
    await expect(page.getByTestId("detail-empty")).toBeVisible();
    await expect(page.getByTestId("settings-button")).toHaveCount(0);
    await expect(page.locator('input[type="password"]')).toHaveCount(0);
  });

  test("creates, renames, moves, archives and restores a topic", async ({ page, request }) => {
    await gotoAllowed(page);
    let state = await fixtureState(request);

    await page.getByTestId("new-topic-button").click();
    await expect(page.getByTestId("dialog-title")).toHaveText("New topic");
    await page.getByTestId("dialog-input").fill("Sprint notes");
    await page.getByTestId("folder-choice-none").click();
    await page.getByTestId("dialog-save").click();
    await expect(page.getByTestId("dialog")).toHaveCount(0);

    state = await fixtureState(request);
    const id = topicId(state, "Sprint notes");
    await expect(page.getByTestId(`topic-row-${id}`)).toBeVisible();

    await topicMenu(page, id);
    await page.getByTestId("topic-rename").click();
    await page.getByTestId("dialog-input").fill("Sprint backlog");
    await page.getByTestId("dialog-save").click();
    await expect(page.getByTestId(`topic-name-${id}`)).toHaveText("Sprint backlog");

    const work = folderId(state, "Work");
    await topicMenu(page, id);
    await page.getByTestId("topic-move").click();
    await page.getByTestId(`move-choice-${work}`).click();
    await expect(page.getByTestId(`folder-section-${work}`).getByTestId(`topic-row-${id}`)).toBeVisible();

    await topicMenu(page, id);
    await page.getByTestId("topic-archive").click();
    await expect(page.getByTestId(`topic-row-${id}`)).toHaveCount(0);

    await page.getByTestId("archive-toggle").click();
    await expect(page.getByTestId(`archive-topic-${id}`)).toBeVisible();
    await page.getByTestId(`restore-topic-${id}`).click();
    await expect(page.getByTestId(`archive-topic-${id}`)).toHaveCount(0);
    await expect(page.getByTestId(`folder-section-${work}`).getByTestId(`topic-row-${id}`)).toBeVisible();
  });

  test("creates, renames, reorders and deletes a folder, unfiling its topics", async ({ page, request }) => {
    await gotoAllowed(page);
    await page.getByTestId("new-folder-button").click();
    await page.getByTestId("dialog-input").fill("Temporary");
    await page.getByTestId("dialog-save").click();
    await expect(page.getByTestId("dialog")).toHaveCount(0);

    let state = await fixtureState(request);
    let id = folderId(state, "Temporary");
    await expect(page.locator('[data-testid^="folder-name-"]')).toHaveText(["Work", "Studio", "Temporary"]);

    await page.getByTestId(`folder-menu-${id}`).click();
    await page.getByTestId("folder-rename").click();
    await page.getByTestId("dialog-input").fill("Scratch");
    await page.getByTestId("dialog-save").click();
    await expect(page.getByTestId(`folder-name-${id}`)).toHaveText("Scratch");

    await page.getByTestId(`folder-menu-${id}`).click();
    await page.getByTestId("folder-up").click();
    await expect(page.locator('[data-testid^="folder-name-"]')).toHaveText(["Work", "Scratch", "Studio"]);

    await page.getByTestId(`folder-add-topic-${id}`).click();
    await page.getByTestId("dialog-input").fill("Scratch topic");
    await page.getByTestId("dialog-save").click();
    state = await fixtureState(request);
    const topic = topicId(state, "Scratch topic");
    await expect(page.getByTestId(`folder-section-${id}`).getByTestId(`topic-row-${topic}`)).toBeVisible();

    await page.getByTestId(`folder-menu-${id}`).click();
    await page.getByTestId("folder-delete").click();
    await expect(page.getByTestId("dialog-title")).toContainText("Delete");
    await page.getByTestId("dialog-save").click();
    await expect(page.getByTestId(`folder-name-${id}`)).toHaveCount(0);
    // The topic survives as unfiled.
    await expect(page.getByTestId(`topic-row-${topic}`)).toBeVisible();
  });

  test("a failed action leaves the list unchanged and states the reason", async ({ page, request }) => {
    await gotoAllowed(page);
    const state = await fixtureState(request);
    const id = topicId(state, "Design notes");

    await topicMenu(page, id);
    await page.getByTestId("topic-rename").click();
    await page.getByTestId("dialog-input").fill("x".repeat(201));
    await page.getByTestId("dialog-save").click();

    await expect(page.getByTestId("error-banner")).toContainText("1-200");
    await expect(page.getByTestId(`topic-name-${id}`)).toHaveText("Design notes");
    await expect(page.getByTestId(`topic-row-${id}`)).toBeVisible();
    await page.getByTestId("dialog-cancel").click();
    await expect(page.getByTestId("dialog")).toHaveCount(0);
  });

  test("keyboard focus drives topic actions, rename, archive and restore", async ({ page, request }) => {
    await gotoAllowed(page);
    const state = await fixtureState(request);
    const id = topicId(state, "Design notes");

    await page.getByTestId(`topic-menu-${id}`).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("dialog")).toBeVisible();

    await page.getByTestId("topic-rename").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("dialog-input")).toBeVisible();
    await page.getByTestId("dialog-input").fill("Design journal");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId(`topic-name-${id}`)).toHaveText("Design journal");

    await page.getByTestId(`topic-menu-${id}`).focus();
    await page.keyboard.press("Enter");
    await page.getByTestId("topic-archive").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId(`topic-row-${id}`)).toHaveCount(0);

    await page.getByTestId("archive-toggle").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId(`archive-topic-${id}`)).toBeVisible();
    await page.getByTestId(`restore-topic-${id}`).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId(`archive-topic-${id}`)).toHaveCount(0);
    await expect(page.getByTestId(`topic-row-${id}`)).toBeVisible();
  });

  test("selecting a topic survives a reload on web", async ({ page, request }) => {
    await gotoAllowed(page);
    const state = await fixtureState(request);
    const id = topicId(state, "Garden plan");

    await page.getByTestId(`topic-row-${id}`).click();
    await expect(page.getByTestId("detail-title")).toHaveText("Garden plan");
    await expect(page).toHaveURL(new RegExp(`topic=${id}`));

    await page.reload();
    await expect(page.getByTestId("sidebar")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("detail-title")).toHaveText("Garden plan");
  });

  test("web requests carry the checked login and never Authorization", async ({ page, request }) => {
    await gotoAllowed(page);
    const response = await request.get(`${BASE}/__fixture/requests`);
    const payload = (await response.json()) as {
      requests: Array<{ path: string; login: string | null; hasAuthorization: boolean }>;
    };
    const api = payload.requests.filter((entry) => entry.path.startsWith("/api/"));
    expect(api.length).toBeGreaterThan(0);
    for (const entry of api) {
      expect(entry.login).toBe(ALLOWED_LOGIN);
      expect(entry.hasAuthorization).toBe(false);
    }
  });
});

test.describe("Sidebar at tablet width", () => {
  test.use({ viewport: { width: 768, height: 1024 } });

  test("keeps the sidebar visible beside the selected topic", async ({ page, request }) => {
    await gotoAllowed(page);
    const state = await fixtureState(request);
    await page.getByTestId(`topic-row-${topicId(state, "Launch check-in")}`).click();
    await expect(page.getByTestId("sidebar")).toBeVisible();
    await expect(page.getByTestId("detail-title")).toHaveText("Launch check-in");
  });
});

test.describe("Sidebar on a phone", () => {
  test.use({ viewport: { width: 360, height: 800 }, hasTouch: true });

  test("is the first screen; tapping a topic opens it and Back returns", async ({ page, request }) => {
    await gotoAllowed(page);
    const state = await fixtureState(request);
    const id = topicId(state, "Launch check-in");

    await expect(page.getByTestId("sidebar")).toBeVisible();
    await expect(page.getByTestId("topic-detail")).toHaveCount(0);

    await page.getByTestId(`topic-row-${id}`).tap();
    await expect(page.getByTestId("topic-detail")).toBeVisible();
    await expect(page.getByTestId("detail-title")).toHaveText("Launch check-in");
    await expect(page.getByTestId("sidebar")).toHaveCount(0);

    await page.getByTestId("back-button").tap();
    await expect(page.getByTestId("sidebar")).toBeVisible();
    await expect(page.getByTestId("topic-detail")).toHaveCount(0);

    await page.getByTestId(`topic-menu-${id}`).tap();
    await page.getByTestId("topic-archive").tap();
    await expect(page.getByTestId(`topic-row-${id}`)).toHaveCount(0);
    await page.getByTestId("archive-toggle").tap();
    await expect(page.getByTestId(`archive-topic-${id}`)).toBeVisible();
    await page.getByTestId(`restore-topic-${id}`).tap();
    await expect(page.getByTestId(`topic-row-${id}`)).toBeVisible();
  });

  test("creates a topic by touch", async ({ page, request }) => {
    await gotoAllowed(page);
    await page.getByTestId("new-topic-button").tap();
    await page.getByTestId("dialog-input").fill("Phone note");
    await page.getByTestId("dialog-save").tap();
    await expect(page.getByTestId("dialog")).toHaveCount(0);
    const state = await fixtureState(request);
    await expect(page.getByTestId(`topic-row-${topicId(state, "Phone note")}`)).toBeVisible();
  });
});

test.describe("Gateway identity", () => {
  test("a refused tailnet identity shows the gateway's answer and no key UI", async ({ page }) => {
    await page.setExtraHTTPHeaders({ "tailscale-user-login": WRONG_LOGIN });
    await page.goto("/");
    await expect(page.getByTestId("error-banner")).toContainText("HTTP 403", { timeout: 15000 });
    const html = await page.content();
    expect(html).not.toContain("BOTSITTER_API_TOKEN");
    await expect(page.locator('input[type="password"]')).toHaveCount(0);
  });
});
