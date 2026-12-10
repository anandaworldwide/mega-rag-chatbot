/** @jest-environment node */

import { computeStreamRate, STREAM_RATE_MIN_DURATION_MS } from "@/utils/server/streamRate";

describe("computeStreamRate", () => {
  test("normal stream uses completion tokens over first-to-last token time", () => {
    const result = computeStreamRate({
      completionTokens: 100,
      firstTokenTime: 1_000,
      lastTokenTime: 3_000,
      tokenChunkCount: 20,
    });
    expect(result.tokensPerSecond).toBe(50);
    expect(result.isBlobTurn).toBe(false);
    expect(result.streamDurationMs).toBe(2_000);
  });

  test("blob turn flags a single chunk and does not invent a huge rate", () => {
    const result = computeStreamRate({
      completionTokens: 400,
      firstTokenTime: 5_000,
      lastTokenTime: 5_000,
      tokenChunkCount: 1,
    });
    expect(result.isBlobTurn).toBe(true);
    expect(result.tokensPerSecond).toBe(0);
    expect(result.streamDurationMs).toBe(0);
  });

  test("zero-duration guard avoids divide by zero when last equals first", () => {
    const result = computeStreamRate({
      completionTokens: 250,
      firstTokenTime: 10_000,
      lastTokenTime: 10_000,
      tokenChunkCount: 8,
    });
    expect(result.streamDurationMs).toBeLessThan(STREAM_RATE_MIN_DURATION_MS);
    expect(result.tokensPerSecond).toBe(0);
    expect(Number.isFinite(result.tokensPerSecond)).toBe(true);
    expect(result.isBlobTurn).toBe(false);
  });
});
