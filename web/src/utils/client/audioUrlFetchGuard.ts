export type AudioUrlErrorCode = "401" | "404" | "429" | "network" | "other";

export const MAX_AUDIO_URL_FETCH_ATTEMPTS = 3;
export const AUDIO_URL_FETCH_RETRY_DELAYS_MS = [500, 1500] as const;
export const AUDIO_URL_FETCH_429_FALLBACK_MS = 10 * 1000;

export type AudioUrlFetchGuardSnapshot = {
  failedAttempts: number;
  inFlight: boolean;
  exhausted: boolean;
  errorLogged: boolean;
  lastErrorMessage: string | null;
  errorCode: AudioUrlErrorCode | null;
  retryScheduled: boolean;
};

type GuardState = {
  failedAttempts: number;
  inFlight: boolean;
  exhausted: boolean;
  errorLogged: boolean;
  lastErrorMessage: string | null;
  errorCode: AudioUrlErrorCode | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
};

export type AudioUrlFetchAttemptResult =
  | { outcome: "success" }
  | {
      outcome: "retry";
      delayMs: number;
      message: string;
      errorCode: AudioUrlErrorCode;
    }
  | {
      outcome: "final";
      message: string;
      errorCode: AudioUrlErrorCode;
      shouldLog: boolean;
    };

const stateByAudioId = new Map<string, GuardState>();

function createState(): GuardState {
  return {
    failedAttempts: 0,
    inFlight: false,
    exhausted: false,
    errorLogged: false,
    lastErrorMessage: null,
    errorCode: null,
    retryTimer: null,
  };
}

function getOrCreateState(audioId: string): GuardState {
  let state = stateByAudioId.get(audioId);
  if (!state) {
    state = createState();
    stateByAudioId.set(audioId, state);
  }
  return state;
}

export function getAudioUrlFetchGuardState(audioId: string): AudioUrlFetchGuardSnapshot {
  const state = getOrCreateState(audioId);
  return {
    failedAttempts: state.failedAttempts,
    inFlight: state.inFlight,
    exhausted: state.exhausted,
    errorLogged: state.errorLogged,
    lastErrorMessage: state.lastErrorMessage,
    errorCode: state.errorCode,
    retryScheduled: state.retryTimer !== null,
  };
}

export function clearAudioUrlFetchGuard(): void {
  for (const state of stateByAudioId.values()) {
    if (state.retryTimer !== null) {
      clearTimeout(state.retryTimer);
    }
  }
  stateByAudioId.clear();
}

function getErrorStatus(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number" && Number.isFinite(status)) {
      return status;
    }
  }
  return undefined;
}

export function getRetryAfterMs(error: unknown): number | null {
  if (error && typeof error === "object" && "retryAfterMs" in error) {
    const value = (error as { retryAfterMs?: unknown }).retryAfterMs;
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      return value;
    }
  }
  return null;
}

function isNetworkError(error: unknown): boolean {
  if (error instanceof TypeError) {
    return true;
  }
  if (error instanceof Error) {
    const message = error.message.toLowerCase();
    return (
      message === "failed to fetch" ||
      message === "load failed" ||
      message === "network request failed" ||
      message.includes("networkerror") ||
      message.includes("network error")
    );
  }
  return false;
}

export function mapAudioUrlErrorCode(error: unknown): AudioUrlErrorCode {
  const status = getErrorStatus(error);
  if (status === 401 || status === 404 || status === 429) {
    return String(status) as AudioUrlErrorCode;
  }
  if (isNetworkError(error)) {
    return "network";
  }
  return "other";
}

export function getAudioUrlFetchRetryDelayMs(failedAttemptsAfterThis: number, error: unknown): number {
  const delayIndex = Math.max(0, failedAttemptsAfterThis - 1);
  const backoff =
    AUDIO_URL_FETCH_RETRY_DELAYS_MS[delayIndex] ??
    AUDIO_URL_FETCH_RETRY_DELAYS_MS[AUDIO_URL_FETCH_RETRY_DELAYS_MS.length - 1];
  const retryAfter = getRetryAfterMs(error);
  if (retryAfter !== null) {
    return Math.max(backoff, retryAfter);
  }
  if (mapAudioUrlErrorCode(error) === "429") {
    return Math.max(backoff, AUDIO_URL_FETCH_429_FALLBACK_MS);
  }
  return backoff;
}

export function beginAudioUrlFetchAttempt(audioId: string): boolean {
  const state = getOrCreateState(audioId);
  if (state.exhausted || state.inFlight) {
    return false;
  }
  if (state.failedAttempts >= MAX_AUDIO_URL_FETCH_ATTEMPTS) {
    state.exhausted = true;
    return false;
  }
  if (state.retryTimer !== null) {
    return false;
  }
  state.inFlight = true;
  return true;
}

export function completeAudioUrlFetchAttempt(
  audioId: string,
  error: unknown | null,
  getMessage: (error: unknown) => string
): AudioUrlFetchAttemptResult {
  const state = getOrCreateState(audioId);
  state.inFlight = false;

  if (error === null) {
    if (state.retryTimer !== null) {
      clearTimeout(state.retryTimer);
      state.retryTimer = null;
    }
    state.failedAttempts = 0;
    state.exhausted = false;
    state.errorLogged = false;
    state.lastErrorMessage = null;
    state.errorCode = null;
    return { outcome: "success" };
  }

  const message = getMessage(error);
  const errorCode = mapAudioUrlErrorCode(error);
  state.failedAttempts += 1;
  state.lastErrorMessage = message;
  state.errorCode = errorCode;

  if (state.failedAttempts < MAX_AUDIO_URL_FETCH_ATTEMPTS) {
    return {
      outcome: "retry",
      delayMs: getAudioUrlFetchRetryDelayMs(state.failedAttempts, error),
      message,
      errorCode,
    };
  }

  state.exhausted = true;
  const shouldLog = !state.errorLogged;
  state.errorLogged = true;
  return { outcome: "final", message, errorCode, shouldLog };
}

export function scheduleAudioUrlFetchRetry(audioId: string, delayMs: number, onRetry: () => void): void {
  const state = getOrCreateState(audioId);
  if (state.retryTimer !== null) {
    clearTimeout(state.retryTimer);
  }
  state.retryTimer = setTimeout(() => {
    state.retryTimer = null;
    onRetry();
  }, delayMs);
}

type AudioUrlFetchUiHandler = {
  onSuccess: (url: string) => void;
  onFailure: (payload: {
    message: string;
    errorCode: AudioUrlErrorCode;
    isFinal: boolean;
    shouldLog: boolean;
  }) => void;
  onLoading: (loading: boolean) => void;
};

const uiHandlers = new Map<string, AudioUrlFetchUiHandler>();

export function registerAudioUrlFetchUiHandler(audioId: string, handler: AudioUrlFetchUiHandler): () => void {
  uiHandlers.set(audioId, handler);
  return () => {
    if (uiHandlers.get(audioId) === handler) {
      uiHandlers.delete(audioId);
    }
  };
}

export function getAudioUrlFetchUiHandler(audioId: string): AudioUrlFetchUiHandler | undefined {
  return uiHandlers.get(audioId);
}
