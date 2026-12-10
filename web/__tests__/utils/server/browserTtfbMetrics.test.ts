/** @jest-environment node */

import { logBrowserTtfbMetrics, parseBrowserTtfbBody } from "@/utils/server/browserTtfbMetrics";
import { logTtfbMetrics } from "@/utils/server/ttfbMetrics";

jest.mock("@/utils/server/ttfbMetrics", () => ({
  logTtfbMetrics: jest.fn(),
}));

describe("browser TTFB handling", () => {
  const clientRequestId = "423e4567-e89b-42d3-a456-426614174000";
  const metricsId = "423e4567-e89b-42d3-a456-426614174000";

  test("parses allowlisted fields and drops question text", () => {
    const parsed = parseBrowserTtfbBody({
      requestId: "abc123",
      metricsId,
      clientRequestId,
      browserTtfbMs: 1234.7,
      question: "What is karma?",
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.payload).toEqual({
      source: "browser",
      requestId: "abc123",
      metricsId,
      clientRequestId,
      browserTtfbMs: 1235,
    });
    expect(JSON.stringify(parsed.payload)).not.toContain("karma");
    expect(JSON.stringify(parsed.payload)).not.toContain("question");
  });

  test("requires requestId, metricsId, or clientRequestId", () => {
    const parsed = parseBrowserTtfbBody({ browserTtfbMs: 10 });
    expect(parsed.ok).toBe(false);
  });

  test("accepts metricsId as the join key without clientRequestId", () => {
    const parsed = parseBrowserTtfbBody({
      metricsId: "join-id_1",
      browserTtfbMs: 10,
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.payload.metricsId).toBe("join-id_1");
    expect(parsed.payload.clientRequestId).toBeNull();
  });

  test("rejects a long requestId", () => {
    const parsed = parseBrowserTtfbBody({
      requestId: "a".repeat(65),
      browserTtfbMs: 10,
    });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error).toContain("requestId");
  });

  test("rejects a requestId with spaces", () => {
    const parsed = parseBrowserTtfbBody({
      requestId: "abc 123",
      browserTtfbMs: 10,
    });
    expect(parsed.ok).toBe(false);
  });

  test("rejects a requestId with quotes", () => {
    const parsed = parseBrowserTtfbBody({
      requestId: 'abc"123',
      browserTtfbMs: 10,
    });
    expect(parsed.ok).toBe(false);
  });

  test("rejects a requestId with line breaks", () => {
    const parsed = parseBrowserTtfbBody({
      requestId: "abc\n123",
      browserTtfbMs: 10,
    });
    expect(parsed.ok).toBe(false);
  });

  test("rejects a bad metricsId", () => {
    const parsed = parseBrowserTtfbBody({
      metricsId: "bad id!",
      browserTtfbMs: 10,
    });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error).toContain("metricsId");
  });

  test("rejects a negative browserTtfbMs", () => {
    const parsed = parseBrowserTtfbBody({
      metricsId,
      browserTtfbMs: -1,
    });
    expect(parsed.ok).toBe(false);
  });

  test("rejects NaN browserTtfbMs", () => {
    const parsed = parseBrowserTtfbBody({
      metricsId,
      browserTtfbMs: Number.NaN,
    });
    expect(parsed.ok).toBe(false);
  });

  test("rejects a too-large browserTtfbMs", () => {
    const parsed = parseBrowserTtfbBody({
      metricsId,
      browserTtfbMs: 600_001,
    });
    expect(parsed.ok).toBe(false);
  });

  test("logs a [TTFB_METRICS] line with the join ids", () => {
    const parsed = parseBrowserTtfbBody({
      requestId: "vercel-id",
      metricsId,
      clientRequestId,
      browserTtfbMs: 900,
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    logBrowserTtfbMetrics(parsed.payload);
    expect(logTtfbMetrics).toHaveBeenCalledWith({
      source: "browser",
      requestId: "vercel-id",
      metricsId,
      clientRequestId,
      browserTtfbMs: 900,
    });
  });
});
