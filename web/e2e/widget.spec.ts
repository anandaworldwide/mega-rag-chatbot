import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

const BLOCKED_HOST_RE = /(^|\.)ananda\.org$/i;
const LOOPBACK_RE = /^(127\.0\.0\.1|localhost)$/i;

function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

function assertLoopbackPage(page: Page): void {
  const hostname = hostnameOf(page.url());
  if (!hostname || !LOOPBACK_RE.test(hostname)) {
    throw new Error("The widget test must stay on localhost.");
  }
}

test.beforeEach(async ({ page }) => {
  page.on("request", (request) => {
    const hostname = hostnameOf(request.url());
    if (hostname && BLOCKED_HOST_RE.test(hostname)) {
      throw new Error("Blocked a request to a production host.");
    }
    if (hostname && !LOOPBACK_RE.test(hostname)) {
      throw new Error("Blocked a request to a non-localhost host.");
    }
  });
});

test("widget streams an answer with sources", async ({ page }, testInfo) => {
  await page.goto("/");
  assertLoopbackPage(page);

  await page.locator("#aichatbot-bubble").click();
  await expect(page.locator("#aichatbot-window")).toBeVisible();

  await page.locator("#aichatbot-input").fill("What does this chatbot do?");
  await page.locator("#aichatbot-send").click();

  const sourceLink = page.locator(".aichatbot-source-link");
  await expect(sourceLink).toBeVisible({ timeout: 30_000 });
  await expect(sourceLink).toHaveAttribute("href", "http://127.0.0.1/e2e-mock-source");

  const answer = page.locator(".aichatbot-bot-message .aichatbot-message-content").last();
  await expect(answer).toContainText("mock answer");

  const screenshotDir = fs.existsSync("/opt/cursor/artifacts")
    ? "/opt/cursor/artifacts"
    : testInfo.outputDir;
  const screenshotPath = path.join(screenshotDir, `widget-streamed-answer-${testInfo.project.name}.png`);
  await page.screenshot({ path: screenshotPath, fullPage: true });
});

test("widget shows gathering status during a tool round then replaces it with tokens", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  assertLoopbackPage(page);

  await page.locator("#aichatbot-bubble").click();
  await expect(page.locator("#aichatbot-window")).toBeVisible();

  await page.locator("#aichatbot-input").fill("What does this chatbot do?");
  await page.locator("#aichatbot-send").click();

  const status = page.locator(".aichatbot-status-text");
  await expect(status).toHaveText("Gathering additional sources...");
  await expect(page.locator(".aichatbot-typing .typing-dots")).toBeVisible();

  const proofDir = path.join(here, "../../docs/proof/widget-tool-round-status");
  fs.mkdirSync(proofDir, { recursive: true });
  if (testInfo.project.name === "chromium") {
    const proofPath = path.join(proofDir, "widget-status.png");
    await page.locator("#aichatbot-window").screenshot({ path: proofPath });
    if (fs.existsSync("/opt/cursor/artifacts")) {
      await page.locator("#aichatbot-window").screenshot({
        path: path.join("/opt/cursor/artifacts", "widget-tool-round-status.png"),
      });
    }
  }

  const answer = page.locator(".aichatbot-bot-message .aichatbot-message-content").last();
  await expect(answer).toContainText("mock answer");
  await expect(status).toHaveCount(0);
});
