import {
  getSignedVisitorToken,
  rememberSignedVisitorToken,
  syncProfileUuid,
  syncUuidFromSignedCookie,
  VISITOR_TOKEN_HEADER,
} from "@/utils/client/uuid";
import { resetAudioUrlStateOnAuthChange } from "@/utils/client/audioUrlFetchGuard";

/**
 * Token Manager
 *
 * This utility manages JWT tokens for secure frontend-to-backend API access:
 * - Fetches tokens from the web-token endpoint
 * - Caches tokens in memory to avoid unnecessary requests
 * - Handles token expiration and refresh
 * - Provides a standard way to include tokens in API requests
 * - Implements retry mechanism for failed auth attempts
 *
 * AUTHENTICATION TYPES:
 * 1. JWT token - Required for ALL frontend-to-backend API calls
 *    - This is a security measure to ensure only our frontend can access our backend
 *    - Required regardless of whether the user is logged in
 *    - Examples: Contact form, audio playback, etc.
 * 2. siteAuth cookie - Optional, only for logged-in user features
 *    - This is separate from JWT auth and only needed for logged-in features
 *    - Examples: User profile, saved content, etc.
 *
 * Implementation uses in-memory storage instead of localStorage for better security.
 */

// Store token and its expiration time in memory
interface TokenData {
  token: string;
  expiresAt: number; // Timestamp when the token expires
}

// We keep the token in memory to avoid exposing it in localStorage
let tokenData: TokenData | null = null;
// First token (including anonymous) only records identity. A later token with a
// different identity resets audio fetch state. Null during a same-user refresh does not.
let lastAudioAuthIdentity: string | undefined;

function getJwtIdentity(token: string | null | undefined): string | null {
  if (!token || isPlaceholderToken(token)) {
    return null;
  }
  try {
    const payload = JSON.parse(atob(token.split(".")[1]));
    if (typeof payload?.email === "string" && payload.email.trim()) {
      return `user:${payload.email.trim().toLowerCase()}`;
    }
    return "anonymous";
  } catch {
    return "anonymous";
  }
}

function assignTokenData(next: TokenData | null): void {
  tokenData = next;
  const nextIdentity = getJwtIdentity(next?.token);
  // Token clear / 401 refresh: keep the last known identity until a real JWT arrives.
  if (nextIdentity === null) {
    return;
  }
  if (lastAudioAuthIdentity === undefined) {
    lastAudioAuthIdentity = nextIdentity;
    return;
  }
  if (nextIdentity !== lastAudioAuthIdentity) {
    lastAudioAuthIdentity = nextIdentity;
    resetAudioUrlStateOnAuthChange();
  }
}
// Dedupe concurrent token fetches across the app
let inflightFetchPromise: Promise<string | null> | null = null;

// Time buffer before expiration to refresh token (5 seconds)
// Reduced from 30s to 5s to prevent false session expiration warnings
const EXPIRATION_BUFFER = 5 * 1000;

// Maximum number of retry attempts
const MAX_RETRY_ATTEMPTS = 3;

// Track initialization state
let isInitializing = false;
let initializationPromise: Promise<string | null> | null = null;

export function resetTokenManagerForTests(): void {
  tokenData = null;
  lastAudioAuthIdentity = undefined;
  inflightFetchPromise = null;
  isInitializing = false;
  initializationPromise = null;
}

export function isPlaceholderToken(token: string | null | undefined): boolean {
  return typeof token === "string" && token.includes("placeholder");
}

/** Logged-out share/answer viewers must not be bounced to /login on a 401. */
export function isPublicShareOrAnswerPath(pathname: string): boolean {
  return pathname.startsWith("/share/") || pathname.startsWith("/answers/");
}

function syncUuidFromTokenPayload(token: string): void {
  if (isPlaceholderToken(token)) {
    return;
  }

  try {
    const payload = JSON.parse(atob(token.split(".")[1]));
    if (typeof payload?.uuid === "string") {
      syncProfileUuid(payload.uuid);
    }
  } catch {
    // Non-fatal: profile sync also runs from _app bootstrap.
  }
}

/**
 * Parse JWT token to get expiration time
 */
function parseJwtExpiration(token: string): number {
  try {
    // Extract payload from JWT (second part between dots)
    const payload = token.split(".")[1];
    // Decode base64
    const decoded = JSON.parse(atob(payload));
    // Get expiration timestamp in milliseconds
    return decoded.exp * 1000;
  } catch (error) {
    console.error("Error parsing JWT token:", error);
    // Default to 15 minutes from now if parsing fails
    return Date.now() + 15 * 60 * 1000;
  }
}

/**
 * Check if the current token is valid and not near expiration
 */
function isTokenValid(): boolean {
  if (!tokenData) return false;
  if (isPlaceholderToken(tokenData.token)) return false;

  // Consider token invalid if it's within the buffer period of expiration
  return tokenData.expiresAt > Date.now() + EXPIRATION_BUFFER;
}

/**
 * Custom error class for authentication failures
 * This allows AuthGuard to distinguish between auth failures and other errors
 */
export class AuthenticationError extends Error {
  public readonly status: number;
  public readonly shouldRedirect: boolean;

  constructor(message: string, status: number, shouldRedirect: boolean = false) {
    super(message);
    this.name = "AuthenticationError";
    this.status = status;
    this.shouldRedirect = shouldRedirect;
  }
}

/**
 * Backend token service is down (5xx / TOKEN_SERVICE_UNAVAILABLE).
 */
export class TokenServiceUnavailableError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(message: string, status: number = 503, code: string = "TOKEN_SERVICE_UNAVAILABLE") {
    super(message);
    this.name = "TokenServiceUnavailableError";
    this.status = status;
    this.code = code;
  }
}

/**
 * Fetch a new token from the server
 *
 * IMPORTANT: This function does NOT redirect on 401. Instead, it throws an
 * AuthenticationError that the caller (AuthGuard) can handle. This allows
 * AuthGuard to implement retry logic before deciding to redirect.
 */
async function fetchNewToken(): Promise<string | null> {
  // authToken is HttpOnly; hasSession is the client-readable session indicator.
  function hasAnyAuthCookie(): boolean {
    return document.cookie.includes("hasSession=");
  }

  try {
    // Fetch a JWT token from the server
    // The token will contain user info if the user is logged in (has valid auth cookie)
    // or will be anonymous (no user info) if not logged in
    // Include credentials to send HttpOnly authToken cookie with the request
    const response = await fetch("/api/web-token", {
      credentials: "include",
    });

    if (!response.ok) {
      // On login or magic-login pages, a 401 is expected - don't treat it as an error
      // Do not cache a fake token; AuthGuard retries must refetch a real JWT.
      if (
        response.status === 401 &&
        (window.location.pathname === "/login" || (window.location.pathname === "/magic-login" && !hasAnyAuthCookie()))
      ) {
        console.log("No authentication on login page - this is expected");
        assignTokenData(null);
        return null;
      }

      if (response.status === 401 && window.location.pathname !== "/login") {
        const path = window.location.pathname;
        // Public share/answer pages stay reachable; do not cache a fake token.
        if (isPublicShareOrAnswerPath(path)) {
          console.log("Public page 401 for web-token – no token available");
          assignTokenData(null);
          return null;
        }

        // Throw AuthenticationError instead of redirecting - let AuthGuard handle retry/redirect logic
        throw new AuthenticationError(
          "Authentication required - session may have expired",
          401,
          true // shouldRedirect - signals to AuthGuard this is a redirect-worthy auth failure
        );
      }

      let errorBody: { error?: string; code?: string } = {};
      try {
        errorBody = await response.json();
      } catch {
        // Non-JSON error body
      }

      if (response.status >= 500 || errorBody.code === "TOKEN_SERVICE_UNAVAILABLE") {
        throw new TokenServiceUnavailableError(
          errorBody.error ||
            "The chatbot authentication service is temporarily unavailable. Please try again shortly.",
          response.status,
          errorBody.code || "TOKEN_SERVICE_UNAVAILABLE"
        );
      }

      throw new Error(`Failed to fetch token: ${response.status}`);
    }

    rememberSignedVisitorToken(response.headers.get(VISITOR_TOKEN_HEADER));
    const data = await response.json();
    const token = data.token;

    if (!token) {
      throw new Error("No token received from server");
    }

    // Store token with expiration time
    assignTokenData({
      token,
      expiresAt: parseJwtExpiration(token),
    });
    syncUuidFromTokenPayload(token);
    syncUuidFromSignedCookie();

    return token;
  } catch (error) {
    // Re-throw AuthenticationError as-is for AuthGuard to handle
    if (error instanceof AuthenticationError || error instanceof TokenServiceUnavailableError) {
      throw error;
    }

    // Special handling for the login or magic-login pages - don't throw errors
    // After magic login succeeds we have cookies, so a real fetch is required.
    if (window.location.pathname === "/login" || (window.location.pathname === "/magic-login" && !hasAnyAuthCookie())) {
      console.log("Token fetch failed on login page, no token available");
      assignTokenData(null);
      return null;
    }

    console.error("Error fetching token:", error);
    throw error;
  }
}

/**
 * Initialize the token manager and fetch the first token
 * This should be called early in the app lifecycle
 */
export async function initializeTokenManager(): Promise<string | null> {
  // If we're already initializing, return the existing promise
  if (isInitializing && initializationPromise) {
    return initializationPromise;
  }

  // If we already have a valid token, return it
  if (isTokenValid()) {
    return tokenData!.token;
  }

  const hasAuthCookies = typeof document !== "undefined" && document.cookie.includes("hasSession=");

  if (!tokenData && hasAuthCookies) {
    console.log("Browser session restoration detected - forcing fresh token fetch");
    // Clear any stale state
    assignTokenData(null);
    inflightFetchPromise = null;
  }

  // Start initialization and create a promise
  isInitializing = true;

  // Create a new promise to fetch the token
  initializationPromise = fetchNewToken()
    .then((token) => {
      isInitializing = false;
      return token;
    })
    .catch((error) => {
      isInitializing = false;
      initializationPromise = null;
      console.error("Failed to initialize token manager:", error);
      throw error;
    });

  // Return the promise
  return initializationPromise;
}

/**
 * Check if the user is currently authenticated
 * This doesn't attempt to fetch a new token - it only checks the current state
 *
 * @returns True if the user has a valid authentication token
 */
export function isAuthenticated(): boolean {
  if (tokenData && isPlaceholderToken(tokenData.token)) {
    return false;
  }

  if (isTokenValid() && tokenData) {
    // Check if the token contains user information (authenticated token)
    // Anonymous tokens won't have email/role fields
    try {
      const payload = tokenData.token.split(".")[1];
      const decoded = JSON.parse(atob(payload));
      // Token is authenticated if it has user email
      return !!decoded.email;
    } catch (error) {
      console.error("Error parsing JWT token for authentication check:", error);
      return false;
    }
  }

  return false;
}

/**
 * Ensures anonymous visitors have a signed uuid cookie before chat or cookie-gated API calls.
 * Awaits /api/web-token (which sets the cookie) and aligns in-memory uuid with the cookie.
 */
export async function ensureAnonymousUuidSynced(): Promise<void> {
  if (typeof window === "undefined") {
    return;
  }
  await getToken();
  syncUuidFromSignedCookie();
}

/**
 * Get a valid token, fetching a new one if necessary
 * This will await the initialization if it's in progress
 */
export async function getToken(): Promise<string | null> {
  // If initialization is in progress, wait for it
  if (isInitializing && initializationPromise) {
    return initializationPromise;
  }

  // If token is valid, return it
  if (isTokenValid()) {
    return tokenData!.token;
  }

  // Otherwise fetch a new token, but dedupe concurrent requests
  if (inflightFetchPromise) return inflightFetchPromise;
  inflightFetchPromise = fetchNewToken()
    .then((token) => token)
    .finally(() => {
      inflightFetchPromise = null;
    });
  return inflightFetchPromise;
}

/**
 * Add authorization header with Bearer token to fetch options
 *
 * @param options Optional fetch options to extend
 * @returns Fetch options with Authorization header
 */
export function authorizationHeadersForToken(token: string | null | undefined): Record<string, string> {
  if (!token || isPlaceholderToken(token)) {
    return {};
  }
  return { Authorization: `Bearer ${token}` };
}

export async function withAuth(options?: RequestInit): Promise<RequestInit> {
  const token = await getToken();
  const headers: Record<string, string> = {
    ...((options?.headers || {}) as Record<string, string>),
    ...authorizationHeadersForToken(token),
  };

  return {
    ...options,
    headers,
  };
}

/**
 * Fetch wrapper that automatically adds authentication
 * and implements retry logic for authentication failures
 *
 * @param url The URL to fetch
 * @param options Fetch options
 * @returns Fetch response
 */
export async function fetchWithAuth(url: string, options?: RequestInit): Promise<Response> {
  // Standard authenticated request with retry logic
  return fetchWithRetry(url, options);
}

/**
 * Helper function to implement retry logic for fetch requests
 * that might fail due to authentication issues
 */
async function isSessionRevokedResponse(response: Response): Promise<boolean> {
  if (response.status !== 401) return false;
  try {
    const clone = response.clone();
    const data = await clone.json();
    return data?.message === "session_revoked";
  } catch {
    return false;
  }
}

async function handleSessionRevoked(): Promise<Response> {
  assignTokenData(null);
  try {
    await fetch("/api/logout", { method: "POST", credentials: "include" });
  } catch {
    // Best-effort cookie clear; server already cleared them on the 401 response.
  }
  if (window.location.pathname !== "/login") {
    const fullPath = window.location.pathname + (window.location.search || "");
    window.location.href = `/login?reason=revoked&redirect=${encodeURIComponent(fullPath)}`;
  }
  return new Response("", { status: 401 });
}

async function fetchWithRetry(url: string, options?: RequestInit, retryCount = 0): Promise<Response> {
  try {
    const authOptions = await withAuth(options);
    const headers: Record<string, string> = {
      ...((authOptions.headers || {}) as Record<string, string>),
    };
    const visitorToken = getSignedVisitorToken();
    if (visitorToken) {
      headers[VISITOR_TOKEN_HEADER] = visitorToken;
    }
    const fetchOptions: RequestInit = {
      ...authOptions,
      headers,
      credentials: "include",
    };
    const response = await fetch(url, fetchOptions);
    rememberSignedVisitorToken(response.headers.get(VISITOR_TOKEN_HEADER));

    // Session revoked (e.g. email blacklisted server-side): skip retry, force logout + redirect.
    if (await isSessionRevokedResponse(response)) {
      return handleSessionRevoked();
    }

    // If we get a 401 Unauthorized, try to refresh the token and retry
    if (response.status === 401 && retryCount < MAX_RETRY_ATTEMPTS) {
      console.log(`Auth failed on attempt ${retryCount + 1}, refreshing token...`);

      // Force token refresh by invalidating the current one
      assignTokenData(null);

      // Retry with a new token
      return fetchWithRetry(url, options, retryCount + 1);
    }

    if (response.status === 401 && window.location.pathname !== "/login") {
      if (isPublicShareOrAnswerPath(window.location.pathname)) {
        return response;
      }
      // No-login sites (Vivek) have no session cookie. Show the API error
      // instead of sending the user to /login after a clone load 401.
      if (typeof document !== "undefined" && !document.cookie.includes("hasSession=")) {
        return response;
      }
      // Save current full path (path + search) for redirect after login
      const fullPath = window.location.pathname + (window.location.search || "");
      window.location.href = `/login?redirect=${encodeURIComponent(fullPath)}`;
      return new Response("", { status: 401 });
    }

    return response;
  } catch (error) {
    // Handle AuthenticationError from token refresh - redirect to login
    if (error instanceof AuthenticationError && error.shouldRedirect) {
      const hasSession =
        typeof document !== "undefined" && document.cookie.includes("hasSession=");
      if (
        window.location.pathname !== "/login" &&
        !isPublicShareOrAnswerPath(window.location.pathname) &&
        hasSession
      ) {
        const fullPath = window.location.pathname + (window.location.search || "");
        window.location.href = `/login?redirect=${encodeURIComponent(fullPath)}`;
      }
      return new Response("", { status: 401 });
    }

    // For network errors, retry if we haven't reached the max attempts
    if (retryCount < MAX_RETRY_ATTEMPTS && !(error instanceof AuthenticationError)) {
      console.log(`Network error on attempt ${retryCount + 1}, retrying...`);

      // Calculate exponential backoff delay with a maximum
      const delay =
        process.env.NODE_ENV === "test"
          ? Math.min(10 * Math.pow(2, retryCount), 50) // Much shorter in test: max 50ms
          : Math.min(500 * Math.pow(2, retryCount), 5000); // Normal: max 5000ms
      await new Promise((resolve) => setTimeout(resolve, delay));

      return fetchWithRetry(url, options, retryCount + 1);
    }

    // If we've reached max retries, throw the error
    throw error;
  }
}
