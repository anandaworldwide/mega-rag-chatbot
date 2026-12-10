/** @jest-environment node */

import { logBrowserTtfbMetrics, parseBrowserTtfbBody } from "@/utils/server/browserTtfbMetrics";
import { logTtfbMetrics } from "@/utils/server/ttfbMetrics";

jest.mock("@/utils/server/ttfbMetrics", () => ({
  logTtfbMetrics: jest.fn(),
}));

describe("browser TTFB handling", () => {
  const clientRequestId = "423e4567-e89b-42d3-a456-426614174000";

  test("parses allowlisted fields and drops question text", () => {
    const parsed = parseBrowserTtfbBody({
      requestId: "abc123",
      clientRequestId,
      browserTtfbMs: 1234.7,
      question: "What is karma?",
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.payload).toEqual({
      source: "browser",
      requestId: "abc123",
      clientRequestId,
      browserTtfbMs: 1235,
    });
    expect(JSON.stringify(parsed.payload)).not.toContain("karma");
    expect(JSON.stringify(parsed.payload)).not.toContain("question");
  });

  test("requires requestId or clientRequestId", () => {
    const parsed = parseBrowserTtfbBody({ browserTtfbMs: 10 });
    expect(parsed.ok).toBe(false);
  });

  test("logs a [TTFB_METRICS] line with the join ids", () => {
    const parsed = parseBrowserTtfbBody({
      requestId: "vercel-id",
      clientRequestId,
      browserTtfbMs: 900,
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    logBrowserTtfbMetrics(parsed.payload);
    expect(logTtfbMetrics).toHaveBeenCalledWith({
      source: "browser",
      requestId: "vercel-id",
      clientRequestId,
      browserTtfbMs: 900,
    });
  });
});
