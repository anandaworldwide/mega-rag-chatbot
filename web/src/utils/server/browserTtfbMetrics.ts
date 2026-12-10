import { isValidClientRequestId } from "@/utils/server/chatRequestIdempotency";
import { logTtfbMetrics } from "@/utils/server/ttfbMetrics";

export const BROWSER_TTFB_SOURCE = "browser" as const;
const MAX_BROWSER_TTFB_MS = 10 * 60 * 1000;
const MAX_REQUEST_ID_LENGTH = 128;

export type BrowserTtfbLogPayload = {
  source: typeof BROWSER_TTFB_SOURCE;
  requestId: string | null;
  clientRequestId: string | null;
  browserTtfbMs: number;
};

export type BrowserTtfbParseResult =
  | { ok: true; payload: BrowserTtfbLogPayload }
  | { ok: false; error: string };

function readTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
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
  const rawRequestId = readTrimmedString(record.requestId).slice(0, MAX_REQUEST_ID_LENGTH);
  const rawClientRequestId = readTrimmedString(record.clientRequestId);
  const requestId = rawRequestId || null;
  const clientRequestId = isValidClientRequestId(rawClientRequestId) ? rawClientRequestId : null;

  if (!requestId && !clientRequestId) {
    return { ok: false, error: "requestId or clientRequestId is required" };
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
      clientRequestId,
      browserTtfbMs: Math.round(browserTtfbMs),
    },
  };
}

export function logBrowserTtfbMetrics(payload: BrowserTtfbLogPayload): void {
  logTtfbMetrics(payload);
}
