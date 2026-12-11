/**
 * Measure-only tool-decision router.
 * This route does not change the chat answer path.
 * The route runs only when VERCEL_ENV is preview or development.
 * Any other VERCEL_ENV value, including unset or empty, returns 404 first.
 */

import { NextRequest, NextResponse } from "next/server";
import { withAppRouterJwtAuth } from "@/utils/server/appRouterJwtUtils";
import type { JwtPayload } from "@/utils/server/jwtUtils";
import { loadSiteConfigSync } from "@/utils/server/loadSiteConfig";
import * as corsMiddleware from "@/utils/server/corsMiddleware";
import { genericRateLimiter } from "@/utils/server/genericRateLimiter";
import { getClientIp } from "@/utils/server/ipUtils";
import {
  ROUTER_MEASURE_RATE_LIMIT_MAX,
  ROUTER_MEASURE_RATE_LIMIT_NAME,
  ROUTER_MEASURE_RATE_LIMIT_WINDOW_MS,
  ROUTER_MEASURE_TEXT_MAX_CHARS,
  buildRouterMeasureLogFields,
  buildRouterMeasureUserMessage,
  invokeRouterMeasureModel,
  parseRouterMeasureModelText,
  resolveRouterMeasureModel,
  resolveRouterMeasurePromptVersion,
} from "@/utils/server/routerMeasure";

export const runtime = "nodejs";

function isRouterMeasureEnvAllowed(): boolean {
  return process.env.VERCEL_ENV === "preview" || process.env.VERCEL_ENV === "development";
}

function envNotFound(): NextResponse {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

function jsonResponse(req: NextRequest, body: object, status: number): NextResponse {
  const siteConfig = loadSiteConfigSync();
  const response = NextResponse.json(body, { status });
  if (siteConfig) {
    return corsMiddleware.addCorsHeaders(response, req, siteConfig);
  }
  return response;
}

function readOptionalText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new Error(`${field} must be a string or null`);
  }
  return value;
}

export const OPTIONS = async (req: NextRequest) => {
  if (!isRouterMeasureEnvAllowed()) {
    return envNotFound();
  }

  const siteConfig = loadSiteConfigSync();
  if (!siteConfig) {
    return NextResponse.json({ error: "Failed to load site configuration" }, { status: 500 });
  }

  const response = new NextResponse(null, { status: 204 });
  return corsMiddleware.addCorsHeaders(response, req, siteConfig);
};

async function handleRouterMeasure(req: NextRequest, _context: unknown, _token: JwtPayload) {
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
      windowMs: ROUTER_MEASURE_RATE_LIMIT_WINDOW_MS,
      max: ROUTER_MEASURE_RATE_LIMIT_MAX,
      name: ROUTER_MEASURE_RATE_LIMIT_NAME,
    },
    getClientIp(req)
  );
  if (!isAllowed) {
    return jsonResponse(req, { error: "Daily router-measure limit reached. Please try again tomorrow." }, 429);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonResponse(req, { error: "Invalid JSON in request body" }, 400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse(req, { error: "Request body must be a JSON object" }, 400);
  }

  const record = body as Record<string, unknown>;
  if (typeof record.current !== "string") {
    return jsonResponse(req, { error: "current must be a string" }, 400);
  }
  if (record.current.length > ROUTER_MEASURE_TEXT_MAX_CHARS) {
    return jsonResponse(req, { error: `current exceeds maximum length of ${ROUTER_MEASURE_TEXT_MAX_CHARS} characters` }, 400);
  }

  let priorUser: string | null;
  let priorAnswer: string | null;
  try {
    priorUser = readOptionalText(record.priorUser, "priorUser");
    priorAnswer = readOptionalText(record.priorAnswer, "priorAnswer");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid input";
    return jsonResponse(req, { error: message }, 400);
  }

  if (priorUser !== null && priorUser.length > ROUTER_MEASURE_TEXT_MAX_CHARS) {
    return jsonResponse(req, { error: `priorUser exceeds maximum length of ${ROUTER_MEASURE_TEXT_MAX_CHARS} characters` }, 400);
  }

  const promptVersion = resolveRouterMeasurePromptVersion(record.promptVersion);
  if (promptVersion === "invalid") {
    return jsonResponse(req, { error: "promptVersion must be v1 or v2" }, 400);
  }

  const modelId = resolveRouterMeasureModel(record.model);
  if (modelId === "invalid") {
    return jsonResponse(req, { error: "model is not in the allowlist" }, 400);
  }

  const userMessage = buildRouterMeasureUserMessage({
    current: record.current,
    priorUser,
    priorAnswer,
  });

  const startedAt = Date.now();
  let rawText: string;
  try {
    rawText = await invokeRouterMeasureModel(userMessage, { promptVersion, model: modelId });
  } catch (error) {
    const errorName = error instanceof Error ? error.name : "unknown";
    console.error("[router-measure] model call failed", { errorName });
    return jsonResponse(req, { error: "Router measure failed" }, 502);
  }
  const latencyMs = Date.now() - startedAt;

  const parsed = parseRouterMeasureModelText(rawText);
  const logFields = parsed.parseOk
    ? buildRouterMeasureLogFields({
        parseOk: true,
        latencyMs,
        router: parsed.router,
      })
    : buildRouterMeasureLogFields({
        parseOk: false,
        latencyMs,
        router: null,
        rawLength: parsed.rawLength,
      });
  console.info("[router-measure]", logFields);

  if (!parsed.parseOk) {
    return jsonResponse(
      req,
      {
        router: { rawLength: parsed.rawLength },
        parseOk: false,
        latencyMs,
        model: modelId,
        promptVersion,
      },
      200
    );
  }

  return jsonResponse(
    req,
    {
      router: parsed.router,
      parseOk: true,
      latencyMs,
      model: modelId,
      promptVersion,
    },
    200
  );
}

export const POST = async (req: NextRequest, context: unknown = {}) => {
  if (!isRouterMeasureEnvAllowed()) {
    return envNotFound();
  }
  return withAppRouterJwtAuth(handleRouterMeasure)(req, context);
};
