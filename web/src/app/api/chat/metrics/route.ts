/**
 * Fire-and-forget browser TTFB intake.
 * Logs [TTFB_METRICS] with requestId / metricsId / clientRequestId. Does not log question text.
 */

import { NextRequest, NextResponse } from "next/server";
import { withAppRouterJwtAuth } from "@/utils/server/appRouterJwtUtils";
import type { JwtPayload } from "@/utils/server/jwtUtils";
import { loadSiteConfigSync } from "@/utils/server/loadSiteConfig";
import * as corsMiddleware from "@/utils/server/corsMiddleware";
import { genericRateLimiter } from "@/utils/server/genericRateLimiter";
import { getClientIp } from "@/utils/server/ipUtils";
import {
  CHAT_METRICS_MAX_BODY_BYTES,
  logBrowserTtfbMetrics,
  parseBrowserTtfbBody,
} from "@/utils/server/browserTtfbMetrics";

export const runtime = "nodejs";

function jsonResponse(req: NextRequest, body: object, status: number): NextResponse {
  const siteConfig = loadSiteConfigSync();
  const response = NextResponse.json(body, { status });
  if (siteConfig) {
    return corsMiddleware.addCorsHeaders(response, req, siteConfig);
  }
  return response;
}

function isBodyTooLarge(req: NextRequest, raw: string): boolean {
  const header = req.headers.get("content-length");
  if (header) {
    const reported = Number(header);
    if (Number.isFinite(reported) && reported > CHAT_METRICS_MAX_BODY_BYTES) {
      return true;
    }
  }
  return Buffer.byteLength(raw, "utf8") > CHAT_METRICS_MAX_BODY_BYTES;
}

export const OPTIONS = async (req: NextRequest) => {
  const siteConfig = loadSiteConfigSync();
  if (!siteConfig) {
    return NextResponse.json({ error: "Failed to load site configuration" }, { status: 500 });
  }
  const response = new NextResponse(null, { status: 204 });
  return corsMiddleware.addCorsHeaders(response, req, siteConfig);
};

async function handleChatMetrics(req: NextRequest, _context: unknown, _token: JwtPayload) {
  const siteConfig = loadSiteConfigSync();
  if (!siteConfig) {
    return NextResponse.json({ error: "Failed to load site configuration" }, { status: 500 });
  }

  const corsCheckResult = corsMiddleware.handleCors(req, siteConfig);
  if (corsCheckResult) {
    return corsCheckResult;
  }

  const isAllowed = await genericRateLimiter(
    req,
    null,
    {
      windowMs: 60 * 1000,
      max: 60,
      name: "chat_browser_ttfb",
    },
    getClientIp(req)
  );
  if (!isAllowed) {
    return jsonResponse(req, { error: "Too many requests. Please wait a moment and try again." }, 429);
  }

  let raw: string;
  try {
    raw = await req.text();
  } catch {
    return jsonResponse(req, { error: "Invalid JSON in request body" }, 400);
  }

  if (isBodyTooLarge(req, raw)) {
    return jsonResponse(req, { error: "Request body is too large" }, 413);
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return jsonResponse(req, { error: "Invalid JSON in request body" }, 400);
  }

  const parsed = parseBrowserTtfbBody(body);
  if (!parsed.ok) {
    return jsonResponse(req, { error: parsed.error }, 400);
  }

  logBrowserTtfbMetrics(parsed.payload);
  return jsonResponse(req, { ok: true }, 200);
}

export const POST = withAppRouterJwtAuth(handleChatMetrics);
