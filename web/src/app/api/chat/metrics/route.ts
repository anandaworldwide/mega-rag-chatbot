/**
 * Fire-and-forget browser TTFB intake.
 * Logs [TTFB_METRICS] with requestId / clientRequestId. Does not log question text.
 */

import { NextRequest, NextResponse } from "next/server";
import { withAppRouterJwtAuth } from "@/utils/server/appRouterJwtUtils";
import type { JwtPayload } from "@/utils/server/jwtUtils";
import { loadSiteConfigSync } from "@/utils/server/loadSiteConfig";
import * as corsMiddleware from "@/utils/server/corsMiddleware";
import { genericRateLimiter } from "@/utils/server/genericRateLimiter";
import { getClientIp } from "@/utils/server/ipUtils";
import { logBrowserTtfbMetrics, parseBrowserTtfbBody } from "@/utils/server/browserTtfbMetrics";

export const runtime = "nodejs";

function jsonResponse(req: NextRequest, body: object, status: number): NextResponse {
  const siteConfig = loadSiteConfigSync();
  const response = NextResponse.json(body, { status });
  if (siteConfig) {
    return corsMiddleware.addCorsHeaders(response, req, siteConfig);
  }
  return response;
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

  let body: unknown;
  try {
    body = await req.json();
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
