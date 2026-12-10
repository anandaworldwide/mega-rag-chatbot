/**
 * Tokens/sec for streamed chat answers.
 *
 * Rate = provider completion tokens / (last token time - first token time).
 * Character counts are not tokens. Tool turns often deliver the whole answer
 * in one chunk; those turns are flagged as blob turns.
 */

export const STREAM_RATE_MIN_DURATION_MS = 1;

export type StreamRateInput = {
  completionTokens: number;
  firstTokenTime?: number | null;
  lastTokenTime?: number | null;
  tokenChunkCount: number;
};

export type StreamRateResult = {
  tokensPerSecond: number;
  isBlobTurn: boolean;
  streamDurationMs: number;
};

function toFiniteNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function isBlobTurn(tokenChunkCount: number): boolean {
  return tokenChunkCount === 1;
}

export function computeStreamRate(input: StreamRateInput): StreamRateResult {
  const blob = isBlobTurn(input.tokenChunkCount);
  const first = input.firstTokenTime;
  const last = input.lastTokenTime;
  if (
    typeof first !== "number" ||
    typeof last !== "number" ||
    !Number.isFinite(first) ||
    !Number.isFinite(last)
  ) {
    return { tokensPerSecond: 0, isBlobTurn: blob, streamDurationMs: 0 };
  }

  const streamDurationMs = Math.max(0, last - first);
  if (streamDurationMs < STREAM_RATE_MIN_DURATION_MS) {
    return { tokensPerSecond: 0, isBlobTurn: blob, streamDurationMs };
  }

  const completionTokens = Math.max(0, toFiniteNumber(input.completionTokens));
  const tokensPerSecond = Math.round((completionTokens / streamDurationMs) * 1000);
  return { tokensPerSecond, isBlobTurn: blob, streamDurationMs };
}
