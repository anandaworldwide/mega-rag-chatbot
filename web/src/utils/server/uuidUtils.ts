import type { NextApiRequest, NextApiResponse } from "next";
import { NextRequest } from "next/server";
import { loadSiteConfigSync } from "@/utils/server/loadSiteConfig";
import { JwtPayload } from "@/utils/server/jwtUtils";
import { db } from "@/services/firebase";
import { getUsersCollectionName } from "@/utils/server/firestoreUtils";
import { firestoreGet } from "@/utils/server/firestoreRetryUtils";
import crypto from "crypto";
import Cookies from "cookies";
import { cookieHeaderFromPagesRequest, cookieValuesNamed } from "@/utils/server/cookieHeader";

const UUID_COOKIE_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;
const UUID_COOKIE_MAX_AGE_SEC = 180 * 24 * 60 * 60;

/** Signed visitor id for browsers that block third-party cookies. */
export const VISITOR_TOKEN_HEADER = "X-Visitor-Token";

// UUID cookie signing using HMAC-SHA256 with SECRET_KEY
if (!process.env.SECRET_KEY) {
  throw new Error(
    "SECRET_KEY environment variable is required. Application cannot start without proper encryption key."
  );
}

const secretKey = crypto.createHash("sha256").update(process.env.SECRET_KEY).digest();

/**
 * Creates HMAC signature for UUID cookie
 * @param uuid - The UUID to sign
 * @returns HMAC-SHA256 signature as hex string
 */
function signUUID(uuid: string): string {
  const hmac = crypto.createHmac("sha256", secretKey);
  hmac.update(uuid);
  return hmac.digest("hex");
}

/**
 * Verifies HMAC signature for UUID cookie
 * @param uuid - The UUID to verify
 * @param signature - The signature to verify against
 * @returns true if signature is valid
 */
function verifyUUIDSignature(uuid: string, signature: string): boolean {
  const expectedSignature = signUUID(uuid);
  // timingSafeEqual requires buffers of the same length
  if (signature.length !== expectedSignature.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSignature));
}

/**
 * Validates UUID format (RFC 4122)
 * @param uuid - String to validate
 * @returns true if valid UUID format
 */
function isValidUUID(uuid: string): boolean {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return uuidRegex.test(uuid);
}

/**
 * Creates a signed UUID cookie value
 * Format: {uuid}--{hmac_signature}
 * @param uuid - The UUID to sign
 * @returns Signed cookie value
 */
export function createSignedUUIDCookie(uuid: string): string {
  const signature = signUUID(uuid);
  return `${uuid}--${signature}`;
}

export function getAnonymousVisitorUuidCookieOptions(): {
  httpOnly: true;
  sameSite: "none";
  secure: true;
  maxAge: number;
  path: "/";
} {
  return {
    httpOnly: true,
    sameSite: "none",
    secure: true,
    maxAge: UUID_COOKIE_MAX_AGE_MS,
    path: "/",
  };
}

export function serializeAnonymousVisitorUuidCookie(signedValue: string): string {
  return `uuid=${encodeURIComponent(signedValue)}; Max-Age=${UUID_COOKIE_MAX_AGE_SEC}; Path=/; HttpOnly; Secure; SameSite=None`;
}

export function mintAnonymousVisitorUuid(): { uuid: string; signedValue: string } {
  const uuid = crypto.randomUUID();
  return { uuid, signedValue: createSignedUUIDCookie(uuid) };
}

export function attachAnonymousVisitorIdentity(
  headers: { append: (name: string, value: string) => void; set: (name: string, value: string) => void },
  uuid: string
): void {
  const signedValue = createSignedUUIDCookie(uuid);
  headers.append("Set-Cookie", serializeAnonymousVisitorUuidCookie(signedValue));
  headers.set(VISITOR_TOKEN_HEADER, signedValue);
}

export type AnonymousVisitorIdentity =
  | { status: "verified"; uuid: string }
  | { status: "missing" }
  | { status: "invalid"; error: string; statusCode: number };

export function resolveAnonymousVisitorIdentity(
  cookieValues: string[],
  headerValue: string | null | undefined
): AnonymousVisitorIdentity {
  for (const value of cookieValues) {
    const verified = getVerifiedUuidFromSignedCookie(value);
    if (verified) {
      return { status: "verified", uuid: verified };
    }
  }

  const trimmedHeader = typeof headerValue === "string" ? headerValue.trim() : "";
  if (trimmedHeader) {
    const verified = getVerifiedUuidFromSignedCookie(trimmedHeader);
    if (verified) {
      return { status: "verified", uuid: verified };
    }
    return { status: "invalid", error: "Invalid visitor token", statusCode: 401 };
  }

  return { status: "missing" };
}

export function collectUuidCookieValuesFromAppRequest(req: NextRequest): string[] {
  const values = cookieValuesNamed(req.headers?.get?.("cookie"), "uuid");
  const direct = req.cookies.get("uuid")?.value;
  if (direct) {
    values.push(direct);
  }
  return values;
}

function pickVerifiedUuidFromPagesRequest(req: NextApiRequest): string | null {
  const values = cookieValuesNamed(cookieHeaderFromPagesRequest(req), "uuid");
  if (req.cookies?.["uuid"]) {
    values.push(req.cookies["uuid"]);
  }
  for (const value of values) {
    const verified = getVerifiedUuidFromSignedCookie(value);
    if (verified) {
      return verified;
    }
  }
  return null;
}

/**
 * Ensures anonymous visitors on public sites have a signed uuid cookie.
 * Called from /api/web-token and no-login chat so cookie-based endpoints work
 * without client-side unsigned cookie writes.
 * Cookie flags: HttpOnly, Secure, SameSite=None for cross-site widgets.
 *
 * Returns the visitor uuid when this site can issue or reuse one.
 * Returns null on login-required sites.
 */
export function ensureAnonymousVisitorUuidCookie(req: NextApiRequest, res: NextApiResponse): string | null {
  const siteConfig = loadSiteConfigSync();
  if (siteConfig?.requireLogin) {
    return null;
  }

  const existing = pickVerifiedUuidFromPagesRequest(req);
  if (existing) {
    writeVisitorTokenHeader(res, createSignedUUIDCookie(existing));
    return existing;
  }

  // Sign only ids that this server makes. Do not sign a client-supplied value.
  const minted = mintAnonymousVisitorUuid();

  try {
    const cookies = new Cookies(req, res, { secure: true });
    cookies.set("uuid", minted.signedValue, getAnonymousVisitorUuidCookieOptions());
  } catch (error) {
    console.warn("Failed to set signed uuid cookie for anonymous visitor:", error);
  }

  writeVisitorTokenHeader(res, minted.signedValue);
  return minted.uuid;
}

function writeVisitorTokenHeader(res: NextApiResponse, signedValue: string): void {
  if (typeof res.setHeader === "function") {
    res.setHeader(VISITOR_TOKEN_HEADER, signedValue);
  }
}

/**
 * Parses and verifies a signed UUID cookie
 * @param cookieValue - The signed cookie value ({uuid}--{signature})
 * @returns Object with uuid and isValidSignature flag, or null if malformed
 */
function parseUUIDCookie(cookieValue: string): { uuid: string; isValidSignature: boolean } | null {
  if (!cookieValue || !cookieValue.includes("--")) {
    return null;
  }

  const [uuid, signature] = cookieValue.split("--");
  if (!uuid || !signature) {
    return null;
  }

  const isValid = verifyUUIDSignature(uuid, signature);
  return { uuid, isValidSignature: isValid };
}

/**
 * Returns the visitor UUID from a signed cookie only when the HMAC signature
 * is valid and the value is a UUID. Unsigned or invalid cookies return null.
 */
export function getVerifiedUuidFromSignedCookie(cookieValue: string | undefined): string | null {
  if (!cookieValue) {
    return null;
  }

  const parsed = parseUUIDCookie(cookieValue);
  if (!parsed?.isValidSignature || !isValidUUID(parsed.uuid)) {
    return null;
  }

  return parsed.uuid;
}

/**
 * Securely retrieves UUID based on site configuration and authentication status
 *
 * For authenticated sites (requireLogin: true):
 * - Uses UUID from JWT token payload (secure, cryptographically signed)
 *
 * For anonymous sites (requireLogin: false):
 * - Uses UUID from cookies (signed with HMAC to prevent spoofing)
 *
 * @param req - Next.js API request object
 * @param res - Next.js API response object (optional, retained for call-site compatibility)
 * @param userPayload - Verified JWT payload (if authenticated)
 * @returns Object with success/error status and UUID or error message
 */
export function getSecureUUID(
  req: NextApiRequest,
  res?: NextApiResponse,
  userPayload?: JwtPayload
): { success: true; uuid: string } | { success: false; error: string; statusCode: number } {
  const siteConfig = loadSiteConfigSync();

  if (siteConfig?.requireLogin) {
    // For authenticated sites: Use secure UUID from JWT token
    if (!userPayload?.uuid) {
      return {
        success: false,
        error: "UUID not found in authentication token",
        statusCode: 400,
      };
    }
    return { success: true, uuid: userPayload.uuid };
  } else {
    // For anonymous sites: Use UUID from cookies (signed to prevent spoofing).
    // Scan every uuid value. Pages cookie.parse keeps the first name, so a
    // parent-domain .ananda.org uuid can hide the signed host cookie.
    const picked = pickVerifiedUuidFromPagesRequest(req);
    if (picked) {
      return { success: true, uuid: picked };
    }

    const headerTokenRaw = req.headers["x-visitor-token"];
    const headerToken = Array.isArray(headerTokenRaw) ? headerTokenRaw[0] : headerTokenRaw;
    if (typeof headerToken === "string" && headerToken.trim()) {
      const headerUuid = getVerifiedUuidFromSignedCookie(headerToken.trim());
      if (headerUuid) {
        return { success: true, uuid: headerUuid };
      }
      return {
        success: false,
        error: "Invalid visitor token",
        statusCode: 401,
      };
    }

    const rawCookie = req.cookies?.["uuid"];
    if (!rawCookie) {
      return {
        success: false,
        error: "UUID not found in cookies",
        statusCode: 400,
      };
    }

    const parsed = parseUUIDCookie(rawCookie);
    if (!parsed) {
      return {
        success: false,
        error: "Invalid UUID cookie format",
        statusCode: 400,
      };
    }

    const { uuid, isValidSignature } = parsed;

    if (!isValidUUID(uuid)) {
      return {
        success: false,
        error: "Invalid UUID format",
        statusCode: 400,
      };
    }

    if (!isValidSignature) {
      return {
        success: false,
        error: "Invalid UUID cookie signature",
        statusCode: 400,
      };
    }

    return { success: true, uuid };
  }
}

/**
 * Securely resolves UUID from an App Router request.
 * Prefer {@link resolveSecureUuidFromAppRequest} for login-required sites.
 */
export function getSecureUUIDFromAppRequest(
  req: NextRequest,
  userPayload?: JwtPayload
): UuidResolutionResult {
  const siteConfig = loadSiteConfigSync();

  if (siteConfig?.requireLogin) {
    if (!userPayload?.uuid) {
      return {
        success: false,
        error: "UUID not found in authentication token",
        statusCode: 400,
      };
    }
    return { success: true, uuid: userPayload.uuid };
  }

  return resolveUuidFromAppRequestCookie(req);
}

export type UuidResolutionResult =
  | { success: true; uuid: string }
  | { success: false; error: string; statusCode: number };

/**
 * Resolves the authenticated user's profile UUID for login-required sites.
 * Uses JWT uuid when present; otherwise loads uuid from the user's Firestore profile.
 */
export async function resolveAuthenticatedProfileUuid(token: JwtPayload): Promise<UuidResolutionResult> {
  if (token.uuid && isValidUUID(token.uuid)) {
    return { success: true, uuid: token.uuid };
  }

  const email = typeof token.email === "string" ? token.email.toLowerCase() : null;
  if (!email) {
    return {
      success: false,
      error: "UUID not found in authentication token",
      statusCode: 400,
    };
  }

  if (!db) {
    return {
      success: false,
      error: "Database not available",
      statusCode: 503,
    };
  }

  const userDoc = await firestoreGet(
    db.collection(getUsersCollectionName()).doc(email),
    "resolve authenticated profile uuid",
    email
  );
  const profileUuid = userDoc.exists ? userDoc.data()?.uuid : undefined;

  if (typeof profileUuid === "string" && isValidUUID(profileUuid)) {
    return { success: true, uuid: profileUuid };
  }

  return {
    success: false,
    error: "User profile UUID not found",
    statusCode: 400,
  };
}

/**
 * Resolves the UUID that should be persisted on answer documents.
 * Login sites use the authenticated profile uuid.
 * No-login sites use the signed visitor cookie and reject a different body uuid.
 */
export async function resolvePersistUuidForRequest(
  requireLogin: boolean,
  token: JwtPayload,
  bodyUuid: string,
  signedCookieUuid?: string | null,
  signedFallbackUuid?: string | null
): Promise<UuidResolutionResult> {
  if (requireLogin) {
    return resolveAuthenticatedProfileUuid(token);
  }

  const verified =
    signedCookieUuid && isValidUUID(signedCookieUuid)
      ? signedCookieUuid
      : signedFallbackUuid && isValidUUID(signedFallbackUuid)
        ? signedFallbackUuid
        : null;

  if (!verified) {
    return {
      success: false,
      error: "UUID not found in cookies",
      statusCode: 401,
    };
  }

  if (bodyUuid && bodyUuid !== verified) {
    return {
      success: false,
      error: "UUID does not match the signed session",
      statusCode: 403,
    };
  }

  return { success: true, uuid: verified };
}

function resolveUuidFromAppRequestCookie(req: NextRequest): UuidResolutionResult {
  const headerValues = cookieValuesNamed(req.headers?.get?.("cookie"), "uuid");
  for (const value of headerValues) {
    const verified = getVerifiedUuidFromSignedCookie(value);
    if (verified) {
      return { success: true, uuid: verified };
    }
  }

  const rawCookie = req.cookies.get("uuid")?.value;
  if (!rawCookie) {
    return {
      success: false,
      error: "UUID not found in cookies",
      statusCode: 400,
    };
  }

  const parsed = parseUUIDCookie(rawCookie);
  if (!parsed) {
    return {
      success: false,
      error: "Invalid UUID cookie format",
      statusCode: 400,
    };
  }

  const { uuid, isValidSignature } = parsed;
  if (!isValidUUID(uuid)) {
    return {
      success: false,
      error: "Invalid UUID format",
      statusCode: 400,
    };
  }

  if (!isValidSignature) {
    return {
      success: false,
      error: "Invalid UUID cookie signature",
      statusCode: 400,
    };
  }

  return { success: true, uuid };
}

/**
 * Async App Router UUID resolver. Login-required sites load profile uuid from Firestore
 * when the JWT omits it; anonymous sites continue to use the signed uuid cookie.
 */
export async function resolveSecureUuidFromAppRequest(
  req: NextRequest,
  userPayload?: JwtPayload
): Promise<UuidResolutionResult> {
  const siteConfig = loadSiteConfigSync();

  if (siteConfig?.requireLogin) {
    if (!userPayload) {
      return {
        success: false,
        error: "Authentication required",
        statusCode: 401,
      };
    }
    return resolveAuthenticatedProfileUuid(userPayload);
  }

  return resolveUuidFromAppRequestCookie(req);
}

/**
 * Type guard to check if the result is successful
 */
export function isUUIDSuccess(result: ReturnType<typeof getSecureUUID>): result is { success: true; uuid: string } {
  return result.success;
}
