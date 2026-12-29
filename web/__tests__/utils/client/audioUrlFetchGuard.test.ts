import {
  MAX_AUDIO_URL_FETCH_ATTEMPTS,
  MAX_AUDIO_URL_FETCH_GUARD_ENTRIES,
  AUDIO_URL_FETCH_RETRY_AFTER_MAX_MS,
  beginAudioUrlFetchAttempt,
  buildAudioUrlFetchKey,
  cancelAudioUrlFetchRetry,
  clearAudioUrlFetchGuard,
  clampRetryAfterMs,
  completeAudioUrlFetchAttempt,
  forEachAudioUrlFetchUiHandler,
  getAudioUrlFetchEpoch,
  getAudioUrlFetchGuardEntryCount,
  getAudioUrlFetchGuardState,
  getAudioUrlFetchRetryDelayMs,
  getAudioUrlFetchUiHandlerCount,
  getRetryAfterMs,
  hasAudioUrlFetchGuard,
  isPermanentAudioUrlFailure,
  mapAudioUrlErrorCode,
  registerAudioUrlFetchUiHandler,
  resetAudioUrlStateOnAuthChange,
  scheduleAudioUrlFetchRetry,
} from "@/utils/client/audioUrlFetchGuard";

function errorWithStatus(message: string, status: number): Error & { status: number } {
  const error = new Error(message) as Error & { status: number };
  error.status = status;
  return error;
}

const getMessage = (error: unknown) => (error instanceof Error ? error.message : "fail");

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

describe("buildAudioUrlFetchKey", () => {
  it("uses docId, library, and filename so missing file_hash still keys distinct files", () => {
    const talkA = buildAudioUrlFetchKey({ docId: "share-1", library: "treasures", filename: "talk-a.mp3" });
    const talkB = buildAudioUrlFetchKey({ docId: "share-1", library: "treasures", filename: "talk-b.mp3" });
    expect(talkA).toBe("audio:share-1:treasures:talk-a.mp3");
    expect(talkB).toBe("audio:share-1:treasures:talk-b.mp3");
    expect(talkA).not.toBe(talkB);
  });

  it("falls back to local and default when docId or library is missing", () => {
    expect(buildAudioUrlFetchKey({ filename: "talk-a.mp3" })).toBe("audio:local:default:talk-a.mp3");
    expect(buildAudioUrlFetchKey({ library: "treasures", filename: "talk-a.mp3" })).toBe(
      "audio:local:treasures:talk-a.mp3"
    );
  });

  it("separates the same file across documents", () => {
    const first = buildAudioUrlFetchKey({ docId: "doc-a", library: "treasures", filename: "talk-a.mp3" });
    const second = buildAudioUrlFetchKey({ docId: "doc-b", library: "treasures", filename: "talk-a.mp3" });
    expect(first).toBe("audio:doc-a:treasures:talk-a.mp3");
    expect(second).toBe("audio:doc-b:treasures:talk-a.mp3");
  });

  it("falls back to the full source URL when filename is missing", () => {
    expect(
      buildAudioUrlFetchKey({
        docId: "share-1",
        library: "treasures",
        source: "https://example.com/talk-a",
      })
    ).toBe("audio:share-1:source:https://example.com/talk-a");
  });

  it("returns null when no identifying fields exist so callers skip a shared cap", () => {
    expect(buildAudioUrlFetchKey({ library: "treasures" })).toBeNull();
  });
});

describe("audio URL fetch attempt cap", () => {
  afterEach(() => {
    clearAudioUrlFetchGuard();
    jest.useRealTimers();
  });

  it("allows one try and two retries, then blocks further attempts", () => {
    const audioId = "guard-cap-1";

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

  it("fails at once for permanent 4xx other than 429", () => {
    for (const status of [401, 403, 404]) {
      const audioId = `guard-permanent-${status}`;
      expect(isPermanentAudioUrlFailure(errorWithStatus("fail", status))).toBe(true);
      expect(beginAudioUrlFetchAttempt(audioId)).toBe(true);
      const result = completeAudioUrlFetchAttempt(audioId, errorWithStatus("fail", status), getMessage);
      expect(result.outcome).toBe("final");
      expect(beginAudioUrlFetchAttempt(audioId)).toBe(false);
      expect(getAudioUrlFetchGuardState(audioId).failedAttempts).toBe(1);
    }
    expect(isPermanentAudioUrlFailure(errorWithStatus("Too many requests", 429))).toBe(false);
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

  it("clamps retryAfterMs to 0..60s", () => {
    expect(clampRetryAfterMs(-5)).toBe(0);
    expect(clampRetryAfterMs(Number.NaN)).toBe(0);
    expect(clampRetryAfterMs(90_000)).toBe(AUDIO_URL_FETCH_RETRY_AFTER_MAX_MS);

    const tooLong = errorWithStatus("Too many requests", 429) as Error & { status: number; retryAfterMs: number };
    tooLong.retryAfterMs = 120_000;
    expect(getRetryAfterMs(tooLong)).toBe(AUDIO_URL_FETCH_RETRY_AFTER_MAX_MS);
    expect(getAudioUrlFetchRetryDelayMs(1, tooLong)).toBe(AUDIO_URL_FETCH_RETRY_AFTER_MAX_MS);

    const negative = errorWithStatus("Too many requests", 429) as Error & { status: number; retryAfterMs: number };
    negative.retryAfterMs = -2500;
    expect(getRetryAfterMs(negative)).toBe(0);
  });

  it("notifies every subscriber on success and final failure", () => {
    const audioId = "guard-subscribers";
    const first = {
      onSuccess: jest.fn(),
      onFailure: jest.fn(),
      onLoading: jest.fn(),
    };
    const second = {
      onSuccess: jest.fn(),
      onFailure: jest.fn(),
      onLoading: jest.fn(),
    };
    registerAudioUrlFetchUiHandler(audioId, first);
    registerAudioUrlFetchUiHandler(audioId, second);
    expect(getAudioUrlFetchUiHandlerCount(audioId)).toBe(2);

    forEachAudioUrlFetchUiHandler(audioId, (handler) => handler.onSuccess("https://signed.example/a.mp3"));
    expect(first.onSuccess).toHaveBeenCalledWith("https://signed.example/a.mp3");
    expect(second.onSuccess).toHaveBeenCalledWith("https://signed.example/a.mp3");

    const payload = { message: "Audio file not found", errorCode: "404" as const, isFinal: true, shouldLog: true };
    forEachAudioUrlFetchUiHandler(audioId, (handler) => handler.onFailure(payload));
    expect(first.onFailure).toHaveBeenCalledWith(payload);
    expect(second.onFailure).toHaveBeenCalledWith(payload);
  });

  it("cancels the retry timer when the last subscriber unmounts", () => {
    jest.useFakeTimers();
    const audioId = "guard-unmount-timer";
    const onRetry = jest.fn();
    const unsubscribeA = registerAudioUrlFetchUiHandler(audioId, {
      onSuccess: jest.fn(),
      onFailure: jest.fn(),
      onLoading: jest.fn(),
    });
    const unsubscribeB = registerAudioUrlFetchUiHandler(audioId, {
      onSuccess: jest.fn(),
      onFailure: jest.fn(),
      onLoading: jest.fn(),
    });

    scheduleAudioUrlFetchRetry(audioId, 500, onRetry);
    expect(getAudioUrlFetchGuardState(audioId).retryScheduled).toBe(true);

    unsubscribeA();
    expect(getAudioUrlFetchGuardState(audioId).retryScheduled).toBe(true);

    unsubscribeB();
    expect(getAudioUrlFetchUiHandlerCount(audioId)).toBe(0);
    expect(getAudioUrlFetchGuardState(audioId).remainingRetryDelayMs).toBeGreaterThan(0);

    jest.advanceTimersByTime(1000);
    expect(onRetry).not.toHaveBeenCalled();
    cancelAudioUrlFetchRetry(audioId);
  });

  it("evicts idle entries when the map exceeds 200", () => {
    for (let i = 0; i < MAX_AUDIO_URL_FETCH_GUARD_ENTRIES + 1; i += 1) {
      const audioId = `guard-lru-${i}`;
      expect(beginAudioUrlFetchAttempt(audioId)).toBe(true);
      completeAudioUrlFetchAttempt(audioId, null, getMessage);
    }
    expect(getAudioUrlFetchGuardEntryCount()).toBe(MAX_AUDIO_URL_FETCH_GUARD_ENTRIES);
    expect(hasAudioUrlFetchGuard("guard-lru-0")).toBe(false);
    expect(hasAudioUrlFetchGuard(`guard-lru-${MAX_AUDIO_URL_FETCH_GUARD_ENTRIES}`)).toBe(true);
  });

  it("resets failure state on auth change but keeps subscribers", () => {
    const audioId = "guard-auth";
    const handler = {
      onSuccess: jest.fn(),
      onFailure: jest.fn(),
      onLoading: jest.fn(),
      onReset: jest.fn(),
    };
    registerAudioUrlFetchUiHandler(audioId, handler);
    expect(beginAudioUrlFetchAttempt(audioId)).toBe(true);
    completeAudioUrlFetchAttempt(audioId, errorWithStatus("Authentication required", 401), getMessage);
    expect(getAudioUrlFetchGuardState(audioId).exhausted).toBe(true);

    const epochBefore = getAudioUrlFetchEpoch();
    resetAudioUrlStateOnAuthChange();
    expect(getAudioUrlFetchEpoch()).toBe(epochBefore + 1);
    expect(getAudioUrlFetchUiHandlerCount(audioId)).toBe(1);
    expect(handler.onReset).toHaveBeenCalledTimes(1);
    expect(getAudioUrlFetchGuardState(audioId).exhausted).toBe(false);
    expect(getAudioUrlFetchGuardState(audioId).failedAttempts).toBe(0);
    expect(beginAudioUrlFetchAttempt(audioId)).toBe(true);
  });

  it("uses exact 500 ms then 1500 ms backoff delays", () => {
    jest.useFakeTimers();
    const audioId = "guard-exact-delay";
    const onRetry = jest.fn();
    registerAudioUrlFetchUiHandler(audioId, {
      onSuccess: jest.fn(),
      onFailure: jest.fn(),
      onLoading: jest.fn(),
    });

    expect(beginAudioUrlFetchAttempt(audioId)).toBe(true);
    const first = completeAudioUrlFetchAttempt(audioId, new TypeError("Failed to fetch"), getMessage);
    expect(first).toMatchObject({ outcome: "retry", delayMs: 500 });
    scheduleAudioUrlFetchRetry(audioId, first.outcome === "retry" ? first.delayMs : 0, onRetry);

    jest.advanceTimersByTime(499);
    expect(onRetry).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(onRetry).toHaveBeenCalledTimes(1);

    expect(beginAudioUrlFetchAttempt(audioId)).toBe(true);
    const second = completeAudioUrlFetchAttempt(audioId, new TypeError("Failed to fetch"), getMessage);
    expect(second).toMatchObject({ outcome: "retry", delayMs: 1500 });
    scheduleAudioUrlFetchRetry(audioId, second.outcome === "retry" ? second.delayMs : 0, onRetry);

    jest.advanceTimersByTime(1499);
    expect(onRetry).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it("drops a pending retry when the last subscriber unmounts during an in-flight request", () => {
    jest.useFakeTimers();
    const audioId = "guard-inflight-unmount";
    const onRetry = jest.fn();
    const unsubscribe = registerAudioUrlFetchUiHandler(audioId, {
      onSuccess: jest.fn(),
      onFailure: jest.fn(),
      onLoading: jest.fn(),
    });

    expect(beginAudioUrlFetchAttempt(audioId)).toBe(true);
    unsubscribe();
    const result = completeAudioUrlFetchAttempt(audioId, new TypeError("Failed to fetch"), getMessage);
    expect(result.outcome).toBe("retry");
    if (result.outcome === "retry") {
      scheduleAudioUrlFetchRetry(audioId, result.delayMs, onRetry);
    }
    expect(getAudioUrlFetchUiHandlerCount(audioId)).toBe(0);
    expect(getAudioUrlFetchGuardState(audioId).remainingRetryDelayMs).toBe(500);

    jest.advanceTimersByTime(1000);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("keeps remaining backoff after a canceled retry, including 429 retryAfterMs", () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2020-01-01T00:00:00.000Z"));
    const audioId = "guard-remount-backoff";
    const onRetry = jest.fn();
    const handler = {
      onSuccess: jest.fn(),
      onFailure: jest.fn(),
      onLoading: jest.fn(),
    };
    const unsubscribe = registerAudioUrlFetchUiHandler(audioId, handler);

    expect(beginAudioUrlFetchAttempt(audioId)).toBe(true);
    const rateLimited = errorWithStatus("Too many requests", 429) as Error & {
      status: number;
      retryAfterMs: number;
    };
    rateLimited.retryAfterMs = 4000;
    const result = completeAudioUrlFetchAttempt(audioId, rateLimited, getMessage);
    expect(result).toMatchObject({ outcome: "retry", delayMs: 4000 });
    if (result.outcome === "retry") {
      scheduleAudioUrlFetchRetry(audioId, result.delayMs, onRetry);
    }

    jest.advanceTimersByTime(1500);
    unsubscribe();
    expect(onRetry).not.toHaveBeenCalled();
    expect(getAudioUrlFetchGuardState(audioId).remainingRetryDelayMs).toBe(2500);
    expect(beginAudioUrlFetchAttempt(audioId)).toBe(false);

    registerAudioUrlFetchUiHandler(audioId, handler);
    scheduleAudioUrlFetchRetry(audioId, getAudioUrlFetchGuardState(audioId).remainingRetryDelayMs, onRetry);

    jest.advanceTimersByTime(2499);
    expect(onRetry).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("ignores a stale in-flight complete after an auth reset", () => {
    const audioId = "guard-stale";
    const epoch = getAudioUrlFetchEpoch();
    expect(beginAudioUrlFetchAttempt(audioId)).toBe(true);
    resetAudioUrlStateOnAuthChange();
    expect(getAudioUrlFetchGuardState(audioId).inFlight).toBe(false);
    expect(beginAudioUrlFetchAttempt(audioId)).toBe(true);

    const stale = completeAudioUrlFetchAttempt(audioId, null, getMessage, epoch);
    expect(stale.outcome).toBe("stale");
    expect(getAudioUrlFetchGuardState(audioId).inFlight).toBe(true);
    expect(getAudioUrlFetchGuardState(audioId).failedAttempts).toBe(0);

    const fresh = completeAudioUrlFetchAttempt(audioId, null, getMessage, getAudioUrlFetchEpoch());
    expect(fresh.outcome).toBe("success");
  });
});
