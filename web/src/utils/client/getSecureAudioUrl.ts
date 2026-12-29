import { getToken } from "./tokenManager";
import { getOrCreateUUID } from "./uuid";
import { clampRetryAfterMs, getAudioUrlFetchEpoch, registerAudioUrlAuthReset } from "./audioUrlFetchGuard";

interface AudioUrlResponse {
  signedUrl: string;
  contentType: string;
  expiresIn: number;
}

interface AudioUrlError {
  message: string;
  validExtensions?: string[];
  actualType?: string;
}

type AudioUrlRequestError = Error & {
  status?: number;
  retryAfterMs?: number;
};

function createAudioUrlRequestError(message: string, status?: number, retryAfterMs?: number): AudioUrlRequestError {
  const error = new Error(message) as AudioUrlRequestError;
  if (status !== undefined) {
    error.status = status;
  }
  if (retryAfterMs !== undefined) {
    error.retryAfterMs = retryAfterMs;
  }
  return error;
}

/**
 * Securely fetches a signed URL for an audio file through the API
 * This replaces the direct S3 URL construction with proper server-side validation
 *
 * @param filename - The audio filename (e.g., "meditation.mp3")
 * @param library - Optional library/collection name for path resolution
 * @returns Promise<string> - The secure signed URL for the audio file
 * @throws Error if the audio file cannot be accessed or is invalid
 */
export async function getSecureAudioUrl(filename: string, library?: string, docId?: string): Promise<string> {
  try {
    // Get JWT token for authentication
    const token = await getToken();
    const uuid = getOrCreateUUID();

    // Prepare request body based on authentication status
    const requestBody: any = {
      audioS3Key: filename,
      library,
    };

    if (docId) {
      requestBody.docId = docId;
    }

    // For authenticated users, include UUID
    if (token && !token.includes("placeholder")) {
      requestBody.uuid = uuid;
    }

    // Make request to secure audio endpoint
    const response = await fetch("/api/getAudioSignedUrl", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token && !token.includes("placeholder") ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(requestBody),
    });

    if (!response.ok) {
      // Handle different error types
      const errorData: AudioUrlError = await response.json();

      switch (response.status) {
        case 400:
          throw createAudioUrlRequestError(`Invalid audio file: ${errorData.message}`, 400);
        case 401:
          throw createAudioUrlRequestError("Authentication required for audio access", 401);
        case 403:
          throw createAudioUrlRequestError("Access denied to audio file", 403);
        case 404:
          throw createAudioUrlRequestError("Audio file not found", 404);
        case 429: {
          const retryAfterHeader = response.headers.get("Retry-After");
          let retryAfterMs: number | undefined;
          if (retryAfterHeader) {
            const seconds = Number(retryAfterHeader);
            if (Number.isFinite(seconds)) {
              retryAfterMs = clampRetryAfterMs(seconds * 1000);
            }
          }
          throw createAudioUrlRequestError("Too many requests, wait a moment", 429, retryAfterMs);
        }
        default:
          throw createAudioUrlRequestError(`Failed to access audio file: ${errorData.message}`, response.status);
      }
    }

    const data: AudioUrlResponse = await response.json();
    return data.signedUrl;
  } catch (error) {
    console.error("Error fetching secure audio URL:", error);

    // Re-throw with more context
    if (error instanceof Error) {
      throw error;
    } else {
      throw new Error("Failed to access audio file");
    }
  }
}

/**
 * Cache for storing audio URLs to avoid repeated API calls
 * URLs are cached with expiration time to respect signed URL validity
 */
interface CachedAudioUrl {
  url: string;
  expiresAt: number;
  missing?: boolean;
}

const audioUrlCache = new Map<string, CachedAudioUrl>();
const inflightByKey = new Map<string, { promise: Promise<string>; epoch: number }>();
const NOT_FOUND_CACHE_MS = 60 * 1000;

function audioUrlCacheKey(filename: string, library?: string): string {
  return `${library || "default"}:${filename}`;
}

export function getAudioUrlCacheEntry(
  filename: string,
  library?: string
): { url: string; missing?: boolean; expiresAt: number } | undefined {
  const cached = audioUrlCache.get(audioUrlCacheKey(filename, library));
  if (!cached) {
    return undefined;
  }
  return { url: cached.url, missing: cached.missing, expiresAt: cached.expiresAt };
}

async function fetchAndCacheSecureAudioUrl(filename: string, library?: string, docId?: string): Promise<string> {
  const cacheKey = audioUrlCacheKey(filename, library);
  const requestEpoch = getAudioUrlFetchEpoch();

  try {
    const url = await getSecureAudioUrl(filename, library, docId);
    if (requestEpoch !== getAudioUrlFetchEpoch()) {
      throw createAudioUrlRequestError("Signed audio URL fetch is stale after auth change");
    }

    // Cache for 3.5 hours (30 minutes before the 4-hour expiration)
    audioUrlCache.set(cacheKey, {
      url,
      expiresAt: Date.now() + 3.5 * 60 * 60 * 1000,
    });

    return url;
  } catch (error) {
    if (requestEpoch !== getAudioUrlFetchEpoch()) {
      throw error;
    }
    if (error instanceof Error && error.message === "Audio file not found") {
      audioUrlCache.set(cacheKey, {
        url: "",
        expiresAt: Date.now() + NOT_FOUND_CACHE_MS,
        missing: true,
      });
    }
    throw error;
  }
}

/**
 * Gets a secure audio URL with caching to improve performance
 *
 * @param filename - The audio filename
 * @param library - Optional library name
 * @returns Promise<string> - The secure signed URL
 */
export async function getCachedSecureAudioUrl(filename: string, library?: string, docId?: string): Promise<string> {
  const cacheKey = audioUrlCacheKey(filename, library);
  const cached = audioUrlCache.get(cacheKey);

  // Keep a 404 result for 60 seconds so other players do not call the API again.
  if (cached?.missing && cached.expiresAt > Date.now()) {
    throw createAudioUrlRequestError("Audio file not found", 404);
  }

  // Check if we have a valid cached URL (with 30 minute buffer before expiration)
  if (cached && !cached.missing && cached.expiresAt > Date.now() + 30 * 60 * 1000) {
    return cached.url;
  }

  const existing = inflightByKey.get(cacheKey);
  if (existing && existing.epoch === getAudioUrlFetchEpoch()) {
    return existing.promise;
  }

  const requestEpoch = getAudioUrlFetchEpoch();
  const pending = fetchAndCacheSecureAudioUrl(filename, library, docId);
  inflightByKey.set(cacheKey, { promise: pending, epoch: requestEpoch });
  try {
    return await pending;
  } finally {
    const current = inflightByKey.get(cacheKey);
    if (current?.promise === pending) {
      inflightByKey.delete(cacheKey);
    }
  }
}

/**
 * Clears the audio URL cache (useful for logout or cache invalidation)
 */
export function clearAudioUrlCache(): void {
  audioUrlCache.clear();
  inflightByKey.clear();
}

registerAudioUrlAuthReset(clearAudioUrlCache);
