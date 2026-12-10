import { v4 as uuidv4 } from "uuid";

/**
 * Vercel request id is the segment after the last "::" in x-vercel-id.
 * Example: "sfo1::iad1::abc123" → "abc123".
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
  return last || null;
}

export function resolveRequestId(header: string | null | undefined, fallback: () => string = uuidv4): string {
  return extractVercelRequestId(header) || fallback();
}
