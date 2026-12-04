#!/usr/bin/env node
/**
 * Start the Next.js app for Playwright.
 * Bind 127.0.0.1 only.
 * Do not point NEXT_PUBLIC_BASE_URL at production.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyE2eAppEnv, E2E_APP_PORT } from "./env.mjs";

applyE2eAppEnv();

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nextBins = [
  path.join(webDir, "node_modules", ".bin", "next"),
  path.join(webDir, "..", "node_modules", ".bin", "next"),
];
const nextBin = nextBins.find((candidate) => fs.existsSync(candidate));
if (!nextBin) {
  console.error("Missing next binary. Run: cd web && npm ci");
  process.exit(1);
}

const hasBuild = fs.existsSync(path.join(webDir, ".next", "BUILD_ID"));
const args = hasBuild
  ? ["start", "--hostname", "127.0.0.1", "--port", E2E_APP_PORT]
  : ["dev", "--webpack", "-H", "127.0.0.1", "-p", E2E_APP_PORT];

const child = spawn(nextBin, args, {
  cwd: webDir,
  env: process.env,
  stdio: "inherit",
});

const stop = (signal) => {
  if (!child.killed) {
    child.kill(signal);
  }
};

process.on("SIGINT", () => stop("SIGINT"));
process.on("SIGTERM", () => stop("SIGTERM"));

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
