import { execSync } from "node:child_process";
import { defineConfig, devices } from "@playwright/test";

const APP_PORT = process.env.E2E_APP_PORT || "3000";
const FIXTURE_PORT = process.env.E2E_FIXTURE_PORT || "4173";
const APP_ORIGIN = `http://127.0.0.1:${APP_PORT}`;
const FIXTURE_ORIGIN = `http://127.0.0.1:${FIXTURE_PORT}`;

function getCommitSha(): string {
  if (process.env.GITHUB_SHA && process.env.GITHUB_SHA.trim()) {
    return process.env.GITHUB_SHA.trim();
  }
  return execSync("git rev-parse HEAD", { encoding: "utf8" }).trim();
}

const commitSha = getCommitSha();

if (!/^https?:\/\/127\.0\.0\.1(?::\d+)?$/i.test(APP_ORIGIN) || !/^https?:\/\/127\.0\.0\.1(?::\d+)?$/i.test(FIXTURE_ORIGIN)) {
  throw new Error("Playwright must use localhost origins only.");
}

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 60_000,
  expect: {
    timeout: 20_000,
  },
  reporter: [
    ["list"],
    ["json", { outputFile: `e2e-results/e2e-report-${commitSha}.json` }],
  ],
  metadata: {
    commitSha,
  },
  use: {
    baseURL: FIXTURE_ORIGIN,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "webkit",
      use: { ...devices["Desktop Safari"] },
    },
  ],
  webServer: [
    {
      command: "node e2e/start-app.mjs",
      url: APP_ORIGIN,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
    },
    {
      command: "node e2e/serve-fixture.mjs",
      url: FIXTURE_ORIGIN,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
  ],
});
