import { v4 as uuidv4 } from "uuid";
import Cookies from "js-cookie";

/**
 * Extracts UUID from signed cookie format
 * Format: {uuid}--{signature}
 */
function extractUUIDFromCookie(cookieValue: string | undefined): string | null {
  if (!cookieValue || !cookieValue.includes("--")) {
    return null;
  }

  const [uuid] = cookieValue.split("--");
  return uuid || null;
}

function readSignedUuidFromCookie(): string | null {
  return extractUUIDFromCookie(Cookies.get("uuid"));
}

/** UUID from authenticated profile sync (login-required sites). Takes precedence over cookies. */
let authProfileUuid: string | null = null;
/** Client-generated UUID used only until /api/web-token sets a signed cookie. */
let provisionalUuid: string | null = null;
/** Server-signed visitor token from X-Visitor-Token. Used when the cookie is HttpOnly. */
let signedVisitorToken: string | null = null;

export const VISITOR_TOKEN_HEADER = "X-Visitor-Token";

function isUuidFormat(uuid: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid);
}

/**
 * Align the client with the authenticated profile uuid (login-required sites).
 * Keeps chat body, sidebar history, and interact ownership checks on the same uuid.
 *
 * Stores the uuid in-memory only. We intentionally do NOT write the cookie here:
 * the authoritative uuid cookie is HMAC-signed server-side at login, and writing an
 * unsigned value from the client would diverge from that security model. All client
 * reads go through getOrCreateUUID, which prefers this in-memory value.
 */
export function syncProfileUuid(uuid: string): void {
  if (!uuid) {
    return;
  }
  authProfileUuid = uuid;
  provisionalUuid = null;
}

/**
 * Align the client with the server-signed uuid cookie set by /api/web-token or login.
 * Clears any provisional in-memory uuid so cookie-based endpoints match chat persistence.
 */
export function syncUuidFromSignedCookie(): string | null {
  const uuid = readSignedUuidFromCookie();
  if (uuid) {
    provisionalUuid = null;
  }
  return uuid;
}

/** @internal Clears in-memory profile uuid cache (tests only). */
export function resetProfileUuidCacheForTests(): void {
  authProfileUuid = null;
  provisionalUuid = null;
  signedVisitorToken = null;
}

/**
 * Stores a server-signed visitor token from X-Visitor-Token.
 * Chat uses this when JavaScript cannot read the HttpOnly uuid cookie.
 */
export function rememberSignedVisitorToken(token?: string | null): void {
  if (!token) {
    signedVisitorToken = null;
    return;
  }
  const uuid = extractUUIDFromCookie(token);
  if (!uuid || !isUuidFormat(uuid)) {
    return;
  }
  signedVisitorToken = token;
  provisionalUuid = null;
}

export function getSignedVisitorToken(): string | null {
  return signedVisitorToken;
}

/**
 * UUID for chat persistence. Uses only a server-signed id.
 * Returns an empty string when the client has no signed id yet.
 */
export function getChatUuid(): string {
  if (authProfileUuid) {
    return authProfileUuid;
  }

  const cookieUuid = readSignedUuidFromCookie();
  if (cookieUuid) {
    return cookieUuid;
  }

  const tokenUuid = extractUUIDFromCookie(signedVisitorToken ?? undefined);
  if (tokenUuid && isUuidFormat(tokenUuid)) {
    return tokenUuid;
  }

  return "";
}

/**
 * Gets or creates UUID for the current session.
 *
 * Priority: authenticated profile uuid > signed cookie > provisional in-memory uuid.
 * The server signs cookies via Set-Cookie on /api/web-token and login paths.
 */
export const getOrCreateUUID = (): string => {
  if (authProfileUuid) {
    return authProfileUuid;
  }

  const cookieUuid = readSignedUuidFromCookie();
  if (cookieUuid) {
    return cookieUuid;
  }

  if (provisionalUuid) {
    return provisionalUuid;
  }

  provisionalUuid = uuidv4();
  return provisionalUuid;
};
