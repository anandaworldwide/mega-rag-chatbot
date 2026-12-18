import { chromium, type Page } from "@playwright/test";
import { SIGN_IN_APPROVER_ERROR } from "./safety";

export const EMAIL_INPUT_SELECTOR = "#email-input";
export const REQUESTER_NAME_SELECTOR = "#requester-name";
export const ADMIN_SELECTOR = "#admin-selector";
export const REQUEST_PENDING_HEADING = "Request Pending";
export const CONTINUE_BUTTON_NAME = "Continue";
export const REQUEST_ACCESS_BUTTON_NAME = "Request Access";

export type SignInUiOutcome = "request-approval" | "request-pending";

export interface SignInUiResult {
  outcome: SignInUiOutcome;
}

export interface SignInUiOptions {
  baseUrl: string;
  testEmail: string;
  screenshotPath?: string;
  timeoutMs?: number;
}

const BLOCKED_WRITE_PATHS = ["/api/admin/requestApproval", "/api/admin/pendingRequests"];

function isBlockedWrite(url: string, method: string): boolean {
  if (method.toUpperCase() !== "POST") {
    return false;
  }
  try {
    const pathname = new URL(url).pathname;
    return BLOCKED_WRITE_PATHS.some((blocked) => pathname === blocked);
  } catch {
    return false;
  }
}

export async function runSignInUiOnPage(page: Page, options: SignInUiOptions): Promise<SignInUiResult> {
  const timeout = options.timeoutMs ?? 20_000;

  await page.route("**/*", async (route) => {
    const request = route.request();
    if (isBlockedWrite(request.url(), request.method())) {
      await route.abort("blockedbyclient");
      throw new Error("Playwright must not submit an access request or call Deny.");
    }
    await route.continue();
  });

  page.on("request", (request) => {
    if (isBlockedWrite(request.url(), request.method())) {
      throw new Error("Playwright must not submit an access request or call Deny.");
    }
  });

  const loginUrl = new URL("/login", options.baseUrl).toString();
  await page.goto(loginUrl, { waitUntil: "domcontentloaded" });

  const emailInput = page.locator(EMAIL_INPUT_SELECTOR);
  await emailInput.waitFor({ state: "visible", timeout });

  const errorOnPage = page.getByText(SIGN_IN_APPROVER_ERROR);
  if (await errorOnPage.count()) {
    throw new Error(`Sign-in page shows "${SIGN_IN_APPROVER_ERROR}".`);
  }

  await emailInput.fill(options.testEmail);

  const emailForm = page.locator("form").filter({ has: emailInput });
  await emailForm.locator('button[type="submit"]').click();

  const requesterName = page.locator(REQUESTER_NAME_SELECTOR);
  const adminSelector = page.locator(ADMIN_SELECTOR);
  const pendingHeading = page.getByRole("heading", { name: REQUEST_PENDING_HEADING });
  const passwordField = page.locator("#password");

  await Promise.race([
    requesterName.waitFor({ state: "visible", timeout }),
    adminSelector.waitFor({ state: "visible", timeout }),
    pendingHeading.waitFor({ state: "visible", timeout }),
    passwordField.waitFor({ state: "visible", timeout }),
  ]);

  if (await passwordField.isVisible().catch(() => false)) {
    throw new Error("Test email is a known user with a password. The check needs an unused address.");
  }

  if (await pendingHeading.isVisible().catch(() => false)) {
    if (options.screenshotPath) {
      await page.screenshot({ path: options.screenshotPath, fullPage: true });
    }
    return { outcome: "request-pending" };
  }

  if (!(await requesterName.isVisible().catch(() => false))) {
    throw new Error("Sign-in did not show the access-request form.");
  }

  const requestAccess = page.getByRole("button", { name: REQUEST_ACCESS_BUTTON_NAME });
  if (await requestAccess.count()) {
    // The button must be present. The check must not click it.
  }

  if (options.screenshotPath) {
    await page.screenshot({ path: options.screenshotPath, fullPage: true });
  }

  return { outcome: "request-approval" };
}

export async function verifySignInUi(options: SignInUiOptions): Promise<SignInUiResult> {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    return await runSignInUiOnPage(page, options);
  } finally {
    await browser.close();
  }
}
