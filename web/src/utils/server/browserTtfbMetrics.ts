import { isValidClientRequestId } from "@/utils/server/chatRequestIdempotency";
import { isValidMetricsJoinId } from "@/utils/server/vercelRequestId";
import { logTtfbMetrics } from "@/utils/server/ttfbMetrics";

export const BROWSER_TTFB_SOURCE = "browser" as const;
export const MAX_BROWSER_TTFB_MS = 600_000;
export const CHAT_METRICS_MAX_BODY_BYTES = 1024;

export type BrowserTtfbLogPayload = {
  source: typeof BROWSER_TTFB_SOURCE;
  requestId: string | null;
  metricsId: string | null;
  clientRequestId: string | null;
  browserTtfbMs: number;
};

export type BrowserTtfbParseResult =
  | { ok: true; payload: BrowserTtfbLogPayload }
  | { ok: false; error: string };

function parseJoinIdField(value: unknown, field: "requestId" | "metricsId"): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (typeof value !== "string" || !isValidMetricsJoinId(value)) {
    return { ok: false, error: `${field} is invalid` };
  }
  return { ok: true, value };
}

function parseClientRequestIdField(value: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (typeof value !== "string" || value === "") {
    return { ok: true, value: null };
  }
  if (!isValidClientRequestId(value)) {
    return { ok: false, error: "clientRequestId is invalid" };
  }
  return { ok: true, value };
}

/**
 * Build a browser TTFB log payload from a POST body.
 * Only allowlisted fields are copied. Question text is never logged.
 */
export function parseBrowserTtfbBody(body: unknown): BrowserTtfbParseResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Invalid JSON body" };
  }

  const record = body as Record<string, unknown>;
  const requestIdResult = parseJoinIdField(record.requestId, "requestId");
  if (!requestIdResult.ok) {
    return requestIdResult;
  }
  const metricsIdResult = parseJoinIdField(record.metricsId, "metricsId");
  if (!metricsIdResult.ok) {
    return metricsIdResult;
  }
  const clientRequestIdResult = parseClientRequestIdField(record.clientRequestId);
  if (!clientRequestIdResult.ok) {
    return clientRequestIdResult;
  }

  const requestId = requestIdResult.value;
  const metricsId = metricsIdResult.value;
  const clientRequestId = clientRequestIdResult.value;

  if (!requestId && !metricsId && !clientRequestId) {
    return { ok: false, error: "requestId, metricsId, or clientRequestId is required" };
  }

  const browserTtfbMs = record.browserTtfbMs;
  if (typeof browserTtfbMs !== "number" || !Number.isFinite(browserTtfbMs)) {
    return { ok: false, error: "browserTtfbMs must be a finite number" };
  }
  if (browserTtfbMs < 0 || browserTtfbMs > MAX_BROWSER_TTFB_MS) {
    return { ok: false, error: "browserTtfbMs is out of range" };
  }

  return {
    ok: true,
    payload: {
      source: BROWSER_TTFB_SOURCE,
      requestId,
      metricsId,
      clientRequestId,
      browserTtfbMs: Math.round(browserTtfbMs),
    },
  };
}

export function logBrowserTtfbMetrics(payload: BrowserTtfbLogPayload): void {
  logTtfbMetrics(payload);
}
