import { expect, test, type Page } from "@playwright/test";
import { rawHtmlHasEmailInput } from "../scripts/login-happy-path-check/safety";
import { runSignInUiOnPage } from "../scripts/login-happy-path-check/signInUi";

const LOOPBACK_RE = /^(127\.0\.0\.1|localhost)$/i;
const TEST_EMAIL = "login-happy-path-check@example.com";

function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

test.beforeEach(async ({ page }) => {
  page.on("request", (request) => {
    const hostname = hostnameOf(request.url());
    if (hostname && !LOOPBACK_RE.test(hostname)) {
      throw new Error("The login happy-path fixture test must stay on localhost.");
    }
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/admin/requestApproval") {
      throw new Error("Playwright must not submit an access request.");
    }
  });
});

function assertLoopbackPage(page: Page): void {
  const hostname = hostnameOf(page.url());
  if (!hostname || !LOOPBACK_RE.test(hostname)) {
    throw new Error("The login happy-path fixture test must stay on localhost.");
  }
}

test("GET /login HTML has the word email but not the email input", async ({ request }) => {
  const response = await request.get("/login");
  expect(response.status()).toBe(200);
  const html = await response.text();
  expect(html.toLowerCase()).toContain("email");
  expect(rawHtmlHasEmailInput(html)).toBe(false);
  expect(html).not.toMatch(/id\s*=\s*["']email-input["']/i);
});

test("Playwright sees the email field and the access-request form", async ({ page, baseURL }) => {
  const result = await runSignInUiOnPage(page, {
    baseUrl: baseURL || "http://127.0.0.1:4173",
    testEmail: TEST_EMAIL,
  });
  assertLoopbackPage(page);
  expect(result.outcome).toBe("request-approval");
  await expect(page.locator("#requester-name")).toBeVisible();
  await expect(page.locator("#admin-selector")).toBeVisible();
  await expect(page.getByRole("button", { name: "Request Access" })).toBeVisible();
  const submitted = await page.evaluate(() => {
    return Boolean((window as Window & { __LOGIN_ACCESS_REQUEST_SUBMITTED?: boolean }).__LOGIN_ACCESS_REQUEST_SUBMITTED);
  });
  expect(submitted).toBe(false);
});
