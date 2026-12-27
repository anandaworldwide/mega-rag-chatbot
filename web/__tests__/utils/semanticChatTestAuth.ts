/**
 * Auth headers and JWTs for live semantic query tests.
 * Login sites need the authToken cookie. proxy.ts checks that cookie.
 * A Bearer header does not skip the cookie gate except on cron paths.
 */

import jwt from "jsonwebtoken";
import { loadSiteConfigSync } from "@/utils/server/loadSiteConfig";

/** Cookie name that proxy.ts verifies on login-required routes. */
export const AUTH_TOKEN_COOKIE_NAME = "authToken";

const JWT_ISSUER = "mega-rag-chatbot";
const JWT_AUDIENCE = "mega-rag-chatbot-users";

export type SemanticTestTokenOptions = {
  client?: string;
  uuid?: string;
};

/**
 * True when site config requires login.
 * Reads requireLogin. Does not hard-code a site name.
 */
export function siteRequiresLogin(siteId?: string): boolean {
  return loadSiteConfigSync(siteId)?.requireLogin === true;
}

function liveSemanticQuerySuiteIsActive(): boolean {
  return process.env.RUN_SEMANTIC_TESTS === "true" || process.env.RUN_LOCATION_TESTS === "true";
}

/**
 * Sign a test JWT the same way the live semantic suites do.
 * Uses new Date(), not Date.now(). Jest setup pins Date.now to 2021.
 */
export function generateSemanticTestToken(options: SemanticTestTokenOptions = {}): string {
  const secretKey = process.env.SECURE_TOKEN;
  if (!secretKey) {
    if (!liveSemanticQuerySuiteIsActive()) {
      return "mock-jwt-token-for-testing";
    }
    throw new Error("SECURE_TOKEN environment variable is not set. Cannot generate test JWT.");
  }

  const currentDate = new Date();
  const nowInSeconds = Math.floor(currentDate.getTime() / 1000);
  const expInSeconds = nowInSeconds + 3600;
  const client = options.client ?? "web";

  return jwt.sign(
    {
      client,
      ...(options.uuid ? { uuid: options.uuid } : {}),
      iat: nowInSeconds,
      exp: expInSeconds,
    },
    secretKey,
    {
      algorithm: "HS256",
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    }
  );
}

/**
 * Headers for a semantic chat POST.
 * Always send Bearer. Send the authToken cookie when login is required and a token
 * is present.
 */
export function buildSemanticChatAuthHeaders(
  token: string,
  extra: Record<string, string> = {},
  loginRequired = false
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    ...extra,
  };
  if (loginRequired && token) {
    const cookie = `${AUTH_TOKEN_COOKIE_NAME}=${token}`;
    headers.Cookie = headers.Cookie ? `${headers.Cookie}; ${cookie}` : cookie;
  }
  return headers;
}
