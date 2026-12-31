/**
 * Playwright browser integration tests — gateway-shaped fixture.
 *
 * The exported Expo web UI talks to the same origin at /api, exactly like the
 * tailnet gateway deployment. The loopback fixture
 * (tests/browser/gateway-fixture.js) serves the static bundle and the /api
 * surface, requiring the Tailscale-User-Login header that `tailscale serve`
 * injects in production. The client must never send an Authorization header.
 *
 * No production endpoints. No real BotSitter operation. No key is entered.
 */
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

const BASE = "http://127.0.0.1:8090";
const ALLOWED_LOGIN = "shiv@example.invalid";
const WRONG_LOGIN = "eve@example.invalid";

interface RecordedRequest {
  method: string;
  path: string;
  login: string | null;
  hasAuthorization: boolean;
}

async function resetFixture(request: APIRequestContext) {
  await request.post(`${BASE}/__fixture/reset`);
}

async function recordedRequests(request: APIRequestContext): Promise<RecordedRequest[]> {
  const response = await request.get(`${BASE}/__fixture/requests`);
  expect(response.ok()).toBe(true);
  const payload = (await response.json()) as { requests: RecordedRequest[] };
  return payload.requests;
}

/** Load the app as an allowed tailnet identity. */
async function gotoAllowed(page: Page) {
  await page.setExtraHTTPHeaders({ "tailscale-user-login": ALLOWED_LOGIN });
  await page.goto("/");
}

test.beforeEach(async ({ request }) => {
  await resetFixture(request);
});

test.describe("Gateway-direct startup", () => {
  test("shows the placeholder with no login or key UI", async ({ page }) => {
    await gotoAllowed(page);
    await expect(page.locator('[data-testid="placeholder-screen"]')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('[data-testid="probe-status"]')).toHaveText("ok", { timeout: 10000 });

    await expect(page.locator('[data-testid="login-button"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="endpoint-input"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="token-input"]')).toHaveCount(0);
    await expect(page.locator('input[type="password"]')).toHaveCount(0);
    // Settings is native-only; the web build must not offer key entry.
    await expect(page.locator('[data-testid="settings-button"]')).toHaveCount(0);
  });

  test("calls same-origin /api/botsitter and never sends Authorization", async ({ page, request }) => {
    await gotoAllowed(page);
    await expect(page.locator('[data-testid="probe-status"]')).toHaveText("ok", { timeout: 10000 });

    const requests = await recordedRequests(request);
    const probe = requests.find((entry) => entry.path === "/api/botsitter");
    expect(probe).toBeTruthy();
    expect(probe?.method).toBe("GET");
    expect(probe?.hasAuthorization).toBe(false);
    expect(probe?.login).toBe(ALLOWED_LOGIN);

    // The echo proves the gateway forwarded the checked login and held the key.
    await expect(page.locator('[data-testid="probe-path"]')).toContainText("/");
    await expect(page.locator('[data-testid="probe-login"]')).toContainText(ALLOWED_LOGIN);
    await expect(page.locator('[data-testid="probe-key"]')).toContainText("yes");
  });

  test("shows the short event stream without buffering", async ({ page }) => {
    await gotoAllowed(page);
    await expect(page.locator('[data-testid="stream-count"]')).toHaveText(/3 events received/, {
      timeout: 15000,
    });
  });

  test("explains a refused tailnet identity without leaking anything", async ({ page }) => {
    await page.setExtraHTTPHeaders({ "tailscale-user-login": WRONG_LOGIN });
    await page.goto("/");
    await expect(page.locator('[data-testid="placeholder-screen"]')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('[data-testid="gateway-error"]')).toContainText("HTTP 403", {
      timeout: 10000,
    });
    // The page source is the public bundle; it must not contain key material.
    const html = await page.content();
    expect(html).not.toContain("BOTSITTER_API_TOKEN");
  });
});
