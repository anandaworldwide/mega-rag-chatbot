/**
 * Keep a post-login redirect on this site.
 * Rejects absolute URLs, protocol-relative paths, and backslash paths.
 */

const PARSE_BASE = "https://x.invalid";

function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function safeInternalPath(value: string | null | undefined): string | undefined {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) {
    return undefined;
  }
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) {
    return undefined;
  }
  if (value.includes("\\") || value.includes("://") || hasControlChar(value)) {
    return undefined;
  }

  try {
    const parsed = new URL(value, PARSE_BASE);
    if (parsed.host !== "x.invalid") {
      return undefined;
    }
    const dest = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    if (!dest.startsWith("/") || dest.startsWith("//") || dest.includes("\\") || hasControlChar(dest)) {
      return undefined;
    }
    return dest;
  } catch {
    return undefined;
  }
}
