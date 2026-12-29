export type AudioUrlErrorCode = "401" | "404" | "429" | "network" | "other";

export const MAX_AUDIO_URL_FETCH_ATTEMPTS = 3;
export const AUDIO_URL_FETCH_RETRY_DELAYS_MS = [500, 1500] as const;
export const AUDIO_URL_FETCH_429_FALLBACK_MS = 10 * 1000;
export const AUDIO_URL_FETCH_RETRY_AFTER_MAX_MS = 60 * 1000;
export const MAX_AUDIO_URL_FETCH_GUARD_ENTRIES = 200;
const PERMANENT_AUDIO_URL_STATUSES = new Set([401, 403, 404]);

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

const stateByAudioId = new Map<string, GuardState>();
const uiHandlers = new Map<string, Set<AudioUrlFetchUiHandler>>();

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

function canEvictGuard(audioId: string, state: GuardState): boolean {
  if (state.inFlight || state.retryTimer !== null) {
    return false;
  }
  const subscribers = uiHandlers.get(audioId);
  return !subscribers || subscribers.size === 0;
}

function evictStaleGuards(): void {
  if (stateByAudioId.size <= MAX_AUDIO_URL_FETCH_GUARD_ENTRIES) {
    return;
  }
  for (const [id, state] of stateByAudioId) {
    if (stateByAudioId.size <= MAX_AUDIO_URL_FETCH_GUARD_ENTRIES) {
      return;
    }
    if (!canEvictGuard(id, state)) {
      continue;
    }
    stateByAudioId.delete(id);
  }
}

function rememberState(audioId: string, state: GuardState): void {
  if (stateByAudioId.has(audioId)) {
    stateByAudioId.delete(audioId);
  }
  stateByAudioId.set(audioId, state);
  evictStaleGuards();
}

function getOrCreateState(audioId: string): GuardState {
  let state = stateByAudioId.get(audioId);
  if (!state) {
    state = createState();
  }
  rememberState(audioId, state);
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

function cancelRetryTimer(state: GuardState): void {
  if (state.retryTimer !== null) {
    clearTimeout(state.retryTimer);
    state.retryTimer = null;
  }
}

export function clearAudioUrlFetchGuard(): void {
  for (const state of stateByAudioId.values()) {
    cancelRetryTimer(state);
  }
  stateByAudioId.clear();
  uiHandlers.clear();
}

let extraAuthReset: (() => void) | null = null;

export function registerAudioUrlAuthReset(fn: () => void): void {
  extraAuthReset = fn;
}

export function resetAudioUrlStateOnAuthChange(): void {
  clearAudioUrlFetchGuard();
  extraAuthReset?.();
}

/**
 * Retry key unique per audio file. Audio ingestion stores library + filename,
 * not file_hash. The signed-URL API uses those same fields (audioS3Key + library).
 * Missing identity fields fall back to the source URL. Return null to skip a shared cap.
 */
export function buildAudioUrlFetchKey(input: {
  library?: string | null;
  filename?: string | null;
  source?: string | null;
  url?: string | null;
}): string | null {
  const filename = typeof input.filename === "string" ? input.filename.trim() : "";
  const library = typeof input.library === "string" ? input.library.trim() : "";
  if (filename) {
    return `audio:${library || "default"}:${filename}`;
  }
  const source = typeof input.source === "string" ? input.source.trim() : "";
  if (source) {
    return `audio:source:${source}`;
  }
  const url = typeof input.url === "string" ? input.url.trim() : "";
  if (url) {
    return `audio:source:${url}`;
  }
  return null;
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

export function clampRetryAfterMs(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.min(Math.floor(value), AUDIO_URL_FETCH_RETRY_AFTER_MAX_MS);
}

export function getRetryAfterMs(error: unknown): number | null {
  if (error && typeof error === "object" && "retryAfterMs" in error) {
    const value = (error as { retryAfterMs?: unknown }).retryAfterMs;
    if (typeof value === "number" && Number.isFinite(value)) {
      return clampRetryAfterMs(value);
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

export function isPermanentAudioUrlFailure(error: unknown): boolean {
  const status = getErrorStatus(error);
  return status !== undefined && PERMANENT_AUDIO_URL_STATUSES.has(status);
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

function markFinalFailure(state: GuardState, message: string, errorCode: AudioUrlErrorCode): AudioUrlFetchAttemptResult {
  state.exhausted = true;
  state.lastErrorMessage = message;
  state.errorCode = errorCode;
  const shouldLog = !state.errorLogged;
  state.errorLogged = true;
  return { outcome: "final", message, errorCode, shouldLog };
}

export function completeAudioUrlFetchAttempt(
  audioId: string,
  error: unknown | null,
  getMessage: (error: unknown) => string
): AudioUrlFetchAttemptResult {
  const state = getOrCreateState(audioId);
  state.inFlight = false;

  if (error === null) {
    cancelRetryTimer(state);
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

  if (isPermanentAudioUrlFailure(error) || state.failedAttempts >= MAX_AUDIO_URL_FETCH_ATTEMPTS) {
    return markFinalFailure(state, message, errorCode);
  }

  return {
    outcome: "retry",
    delayMs: getAudioUrlFetchRetryDelayMs(state.failedAttempts, error),
    message,
    errorCode,
  };
}

export function scheduleAudioUrlFetchRetry(audioId: string, delayMs: number, onRetry: () => void): void {
  const state = getOrCreateState(audioId);
  cancelRetryTimer(state);
  const waitMs = clampRetryAfterMs(delayMs);
  state.retryTimer = setTimeout(() => {
    state.retryTimer = null;
    onRetry();
  }, waitMs);
}

export function cancelAudioUrlFetchRetry(audioId: string): void {
  const state = stateByAudioId.get(audioId);
  if (!state) {
    return;
  }
  cancelRetryTimer(state);
}

export function registerAudioUrlFetchUiHandler(audioId: string, handler: AudioUrlFetchUiHandler): () => void {
  let handlers = uiHandlers.get(audioId);
  if (!handlers) {
    handlers = new Set();
    uiHandlers.set(audioId, handlers);
  }
  handlers.add(handler);
  return () => {
    const current = uiHandlers.get(audioId);
    if (!current) {
      return;
    }
    current.delete(handler);
    if (current.size === 0) {
      uiHandlers.delete(audioId);
      cancelAudioUrlFetchRetry(audioId);
    }
  };
}

export function forEachAudioUrlFetchUiHandler(
  audioId: string,
  fn: (handler: AudioUrlFetchUiHandler) => void
): void {
  const handlers = uiHandlers.get(audioId);
  if (!handlers) {
    return;
  }
  for (const handler of [...handlers]) {
    fn(handler);
  }
}

export function getAudioUrlFetchUiHandlerCount(audioId: string): number {
  return uiHandlers.get(audioId)?.size ?? 0;
}

export function getAudioUrlFetchGuardEntryCount(): number {
  return stateByAudioId.size;
}

export function hasAudioUrlFetchGuard(audioId: string): boolean {
  return stateByAudioId.has(audioId);
}
