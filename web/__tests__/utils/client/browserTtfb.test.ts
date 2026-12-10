import {
  buildBrowserTtfbReport,
  createBrowserTtfbSession,
  measureBrowserTtfbMs,
  reportBrowserTtfb,
} from "@/utils/client/browserTtfb";

describe("browser TTFB client", () => {
  test("measures send to first token", () => {
    expect(measureBrowserTtfbMs(1000, 2450)).toBe(1450);
  });

  test("report payload has join ids and no question text", () => {
    const payload = buildBrowserTtfbReport({
      requestId: "abc123",
      metricsId: "423e4567-e89b-42d3-a456-426614174000",
      browserTtfbMs: 1800,
    });
    const serialized = JSON.stringify(payload);
    expect(payload.requestId).toBe("abc123");
    expect(payload.metricsId).toBe("423e4567-e89b-42d3-a456-426614174000");
    expect(serialized).not.toContain("clientRequestId");
    expect(serialized).not.toContain("question");
    expect(serialized).not.toContain("What is");
  });

  test("session reports once on first token and does not block", () => {
    const reports: unknown[] = [];
    let now = 10;
    const session = createBrowserTtfbSession({
      now: () => now,
      createId: () => "423e4567-e89b-42d3-a456-426614174000",
      report: (payload) => {
        reports.push(payload);
      },
    });
    session.noteSseData({ requestId: "req-1" });
    now = 1510;
    session.noteSseData({ token: "Hello" });
    session.noteSseData({ token: " world" });
    expect(reports).toEqual([
      {
        requestId: "req-1",
        metricsId: "423e4567-e89b-42d3-a456-426614174000",
        browserTtfbMs: 1500,
      },
    ]);
    expect(session.hasReported()).toBe(true);
  });

  test("reportBrowserTtfb does not await the network call", () => {
    let resolvePost: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => {
      resolvePost = resolve;
    });
    const post = jest.fn().mockReturnValue(pending);
    reportBrowserTtfb(
      {
        requestId: "abc",
        metricsId: "423e4567-e89b-42d3-a456-426614174000",
        browserTtfbMs: 12,
      },
      post
    );
    expect(post).toHaveBeenCalledTimes(1);
    const [, init] = post.mock.calls[0];
    expect(init.keepalive).toBe(true);
    const body = JSON.parse(init.body as string);
    expect(body.question).toBeUndefined();
    expect(body.clientRequestId).toBeUndefined();
    expect(body.metricsId).toBe("423e4567-e89b-42d3-a456-426614174000");
    resolvePost();
  });
});
