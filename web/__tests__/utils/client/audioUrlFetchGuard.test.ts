import {
  MAX_AUDIO_URL_FETCH_ATTEMPTS,
  beginAudioUrlFetchAttempt,
  clearAudioUrlFetchGuard,
  completeAudioUrlFetchAttempt,
  getAudioUrlFetchGuardState,
  getAudioUrlFetchRetryDelayMs,
  mapAudioUrlErrorCode,
} from "@/utils/client/audioUrlFetchGuard";

function errorWithStatus(message: string, status: number): Error & { status: number } {
  const error = new Error(message) as Error & { status: number };
  error.status = status;
  return error;
}

describe("mapAudioUrlErrorCode", () => {
  afterEach(() => {
    clearAudioUrlFetchGuard();
  });

  it("maps 401 from a structured status", () => {
    expect(mapAudioUrlErrorCode(errorWithStatus("Authentication required for audio access", 401))).toBe("401");
  });

  it("maps 404 from a structured status", () => {
    expect(mapAudioUrlErrorCode(errorWithStatus("Audio file not found", 404))).toBe("404");
  });

  it("maps 429 from a structured status", () => {
    expect(mapAudioUrlErrorCode(errorWithStatus("Too many requests, wait a moment", 429))).toBe("429");
  });

  it("maps a TypeError to network", () => {
    expect(mapAudioUrlErrorCode(new TypeError("Failed to fetch"))).toBe("network");
  });

  it("maps unknown failures to other", () => {
    expect(mapAudioUrlErrorCode(errorWithStatus("Access denied to audio file", 403))).toBe("other");
    expect(mapAudioUrlErrorCode(new Error("Failed to access audio file"))).toBe("other");
  });
});

describe("audio URL fetch attempt cap", () => {
  afterEach(() => {
    clearAudioUrlFetchGuard();
  });

  it("allows one try and two retries, then blocks further attempts", () => {
    const audioId = "guard-cap-1";
    const getMessage = (error: unknown) => (error instanceof Error ? error.message : "fail");

    for (let i = 0; i < MAX_AUDIO_URL_FETCH_ATTEMPTS; i += 1) {
      expect(beginAudioUrlFetchAttempt(audioId)).toBe(true);
      const result = completeAudioUrlFetchAttempt(audioId, new TypeError("Failed to fetch"), getMessage);
      if (i < MAX_AUDIO_URL_FETCH_ATTEMPTS - 1) {
        expect(result.outcome).toBe("retry");
      } else {
        expect(result).toMatchObject({ outcome: "final", shouldLog: true, errorCode: "network" });
      }
    }

    expect(beginAudioUrlFetchAttempt(audioId)).toBe(false);
    expect(getAudioUrlFetchGuardState(audioId).exhausted).toBe(true);
    expect(getAudioUrlFetchGuardState(audioId).failedAttempts).toBe(MAX_AUDIO_URL_FETCH_ATTEMPTS);

    const extra = completeAudioUrlFetchAttempt(audioId, new TypeError("Failed to fetch"), getMessage);
    expect(extra).toMatchObject({ outcome: "final", shouldLog: false });
  });

  it("uses backoff delays and honors retryAfterMs for 429", () => {
    expect(getAudioUrlFetchRetryDelayMs(1, new TypeError("Failed to fetch"))).toBe(500);
    expect(getAudioUrlFetchRetryDelayMs(2, new TypeError("Failed to fetch"))).toBe(1500);

    const rateLimited = errorWithStatus("Too many requests, wait a moment", 429) as Error & {
      status: number;
      retryAfterMs: number;
    };
    rateLimited.retryAfterMs = 4000;
    expect(getAudioUrlFetchRetryDelayMs(1, rateLimited)).toBe(4000);
  });
});
