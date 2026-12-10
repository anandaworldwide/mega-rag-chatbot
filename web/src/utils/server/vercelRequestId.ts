import { v4 as uuidv4 } from "uuid";

/** Join ids in metrics logs and the x-vercel-id tail must match this pattern. */
export const METRICS_JOIN_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidMetricsJoinId(value: string): boolean {
  return METRICS_JOIN_ID_PATTERN.test(value);
}

/**
 * Vercel request id is the segment after the last "::" in x-vercel-id.
 * Example: "sfo1::iad1::abc123" → "abc123".
 * Returns null when the tail does not match METRICS_JOIN_ID_PATTERN.
 */
export function extractVercelRequestId(header: string | null | undefined): string | null {
  if (typeof header !== "string") {
    return null;
  }
  const trimmed = header.trim();
  if (!trimmed) {
    return null;
  }
  const parts = trimmed.split("::");
  const last = parts[parts.length - 1]?.trim();
  if (!last || !isValidMetricsJoinId(last)) {
    return null;
  }
  return last;
}

export function resolveRequestId(header: string | null | undefined, fallback: () => string = uuidv4): string {
  return extractVercelRequestId(header) || fallback();
}
