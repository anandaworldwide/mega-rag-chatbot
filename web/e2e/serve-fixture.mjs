#!/usr/bin/env node
/**
 * Serve the widget fixture and a WordPress AJAX mock.
 * Bind 127.0.0.1 only.
 * Do not proxy to production.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyE2eAppEnv, assertLoopbackOrigin, E2E_APP_ORIGIN, E2E_FIXTURE_PORT, E2E_SITE_ID } from "./env.mjs";

applyE2eAppEnv();
assertLoopbackOrigin(E2E_APP_ORIGIN, "E2E app origin");

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const pluginAssets = path.join(repoRoot, "wordpress", "plugins", "ananda-ai-chatbot", "assets");
const fixtureHtmlPath = path.join(here, "fixtures", "widget.html");

const PLUGIN_FILES = {
  "chatbot.css": path.join(pluginAssets, "css", "chatbot.css"),
  "chatbot.js": path.join(pluginAssets, "js", "chatbot.js"),
  "chatbot-auth.js": path.join(pluginAssets, "js", "chatbot-auth.js"),
};

const CONTENT_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

function send(res, status, body, contentType = "text/plain; charset=utf-8") {
  const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function signJwt(payload, secret) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto.createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${signature}`;
}

function buildWordpressJwt() {
  const now = Math.floor(Date.now() / 1000);
  return signJwt(
    {
      client: "wordpress",
      iat: now,
      exp: now + 15 * 60,
      iss: "mega-rag-chatbot",
      aud: "mega-rag-chatbot-users",
    },
    process.env.SECURE_TOKEN
  );
}

function servePluginFile(res, fileName) {
  const filePath = PLUGIN_FILES[fileName];
  if (!filePath) {
    send(res, 404, "not found");
    return;
  }
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(pluginAssets)) {
    send(res, 404, "not found");
    return;
  }
  if (!fs.existsSync(resolved)) {
    send(res, 404, "plugin file missing");
    return;
  }
  const ext = path.extname(resolved);
  send(res, 200, fs.readFileSync(resolved), CONTENT_TYPES[ext] || "application/octet-stream");
}

function serveWidgetHtml(res) {
  const template = fs.readFileSync(fixtureHtmlPath, "utf8");
  const html = template
    .replaceAll("__E2E_APP_ORIGIN__", E2E_APP_ORIGIN)
    .replaceAll("__E2E_FIXTURE_ORIGIN__", `http://127.0.0.1:${E2E_FIXTURE_PORT}`)
    .replaceAll("__E2E_SITE_ID__", E2E_SITE_ID);
  send(res, 200, html, CONTENT_TYPES[".html"]);
}

function handleAdminAjax(req, res, requestUrl) {
  const action = requestUrl.searchParams.get("action") || "";
  if (action === "aichatbot_get_chat_nonce") {
    send(res, 200, { success: true, data: { nonce: "e2e-nonce" } }, CONTENT_TYPES[".json"]);
    return;
  }
  if (action === "aichatbot_get_token") {
    send(res, 200, { success: true, data: { token: buildWordpressJwt() } }, CONTENT_TYPES[".json"]);
    return;
  }
  send(res, 200, { success: false, data: { message: "unknown action", code: "unknown_action" } }, CONTENT_TYPES[".json"]);
}

const server = http.createServer((req, res) => {
  const requestUrl = new URL(req.url || "/", `http://127.0.0.1:${E2E_FIXTURE_PORT}`);
  const pathname = requestUrl.pathname;

  if (pathname === "/" || pathname === "/index.html") {
    serveWidgetHtml(res);
    return;
  }
  if (pathname === "/login") {
    send(res, 200, fs.readFileSync(path.join(here, "fixtures", "login-happy-path.html")), CONTENT_TYPES[".html"]);
    return;
  }
  if (pathname === "/admin-ajax.php") {
    handleAdminAjax(req, res, requestUrl);
    return;
  }
  const pluginMatch = pathname.match(/^\/plugin\/([^/]+)$/);
  if (pluginMatch) {
    servePluginFile(res, pluginMatch[1]);
    return;
  }
  send(res, 404, "not found");
});

server.listen(Number(E2E_FIXTURE_PORT), "127.0.0.1", () => {
  console.log(`E2E fixture listening on http://127.0.0.1:${E2E_FIXTURE_PORT}`);
});
