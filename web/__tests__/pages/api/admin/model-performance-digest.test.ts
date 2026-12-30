/** @jest-environment node */

import { NextApiRequest, NextApiResponse } from "next";
import { createMocks } from "node-mocks-http";
import handler, { formatModelPerformanceDigestEmail } from "@/pages/api/admin/model-performance-digest";
import { genericRateLimiter } from "@/utils/server/genericRateLimiter";
import { firestoreQueryGet } from "@/utils/server/firestoreRetryUtils";
import { sendOpsAlert } from "@/utils/server/emailOps";

jest.mock("@/utils/server/cronAuthUtils", () => ({ withJwtOrCronAuth: (h: any) => h }));
jest.mock("@/utils/server/apiMiddleware", () => ({ withApiMiddleware: (h: any) => h }));
jest.mock("@/utils/server/genericRateLimiter");
jest.mock("@/utils/server/firestoreRetryUtils");
jest.mock("@/utils/server/emailOps", () => ({ sendOpsAlert: jest.fn() }));
jest.mock("@/services/firebase", () => ({ db: { collection: jest.fn() } }));
jest.mock("@/utils/server/firestoreUtils", () => ({
  getModelPerformanceCollectionName: jest.fn().mockReturnValue("model_perf"),
}));
jest.mock("firebase-admin", () => ({
  apps: [{}],
  initializeApp: jest.fn(),
  credential: { cert: jest.fn() },
  firestore: Object.assign(() => ({}), { Timestamp: { fromDate: jest.fn((d: Date) => ({ d })) } }),
}));

const mockRateLimiter = genericRateLimiter as jest.MockedFunction<typeof genericRateLimiter>;
const mockFirestoreQueryGet = firestoreQueryGet as jest.MockedFunction<typeof firestoreQueryGet>;
const mockSendOpsAlert = sendOpsAlert as jest.MockedFunction<typeof sendOpsAlert>;
const { db } = jest.requireMock("@/services/firebase");

function snapshotOf(records: any[]) {
  return { forEach: (cb: (doc: any) => void) => records.forEach((r) => cb({ data: () => r })) } as any;
}

const sampleRecord = {
  model: "gpt-4o",
  status: "success",
  totalTokens: 200,
  tokensPerSecond: 50,
  timings: { ttfb: 3000, answerStreaming: 1000, totalSessionTime: 5000 },
};

describe("/api/admin/model-performance-digest", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRateLimiter.mockResolvedValue(true);
    mockSendOpsAlert.mockResolvedValue(undefined as any);
    db.collection = jest.fn(() => ({ where: jest.fn().mockReturnThis() }));
  });

  it("rejects unsupported methods", async () => {
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({ method: "DELETE" });
    await handler(req, res);
    expect(res.statusCode).toBe(405);
  });

  it("returns totals without alerting when there are no records", async () => {
    mockFirestoreQueryGet.mockResolvedValue(snapshotOf([]));
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({ method: "GET" });
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res._getJSONData()).toMatchObject({ ok: true, totals: { totalRecords: 0 } });
    expect(mockSendOpsAlert).not.toHaveBeenCalled();
  });

  it("formats digest text with median, p90, stalled counts, and excluded records", () => {
    const { subject, body } = formatModelPerformanceDigestEmail({
      siteId: "example",
      environment: "prod",
      sinceIso: "2026-12-27T00:00:00.000Z",
      totals: { totalRecords: 3, errorRecords: 0, excludedRecords: 2 },
      overallTtfb: {
        mean: 8000,
        stdDev: 0,
        count: 3,
        median: 3000,
        p90: 20000,
        stalledCount: 1,
      },
      summaries: [
        {
          model: "gpt-4o",
          count: 2,
          stalledCount: 0,
          metrics: {
            ttfbMs: { mean: 2500, stdDev: 500, count: 2, median: 2500, p90: 2800, stalledCount: 0 },
            answerStreamingMs: { mean: 1000, stdDev: 0, count: 2 },
            totalSessionMs: { mean: 4000, stdDev: 0, count: 2 },
            tokensPerSecond: { mean: 50, stdDev: 0, count: 2 },
            totalTokens: { mean: 200, stdDev: 0, count: 2 },
          },
        },
        {
          model: "gpt-4.1",
          count: 1,
          stalledCount: 1,
          metrics: {
            ttfbMs: { mean: 20000, stdDev: 0, count: 1, median: 20000, p90: 20000, stalledCount: 1 },
            answerStreamingMs: { mean: 1000, stdDev: 0, count: 1 },
            totalSessionMs: { mean: 21000, stdDev: 0, count: 1 },
            tokensPerSecond: { mean: 40, stdDev: 0, count: 1 },
            totalTokens: { mean: 100, stdDev: 0, count: 1 },
          },
        },
      ],
    });

    expect(subject).toBe("Model performance TTFB 🔴 8.00s");
    expect(body).toContain("Excluded records: 2");
    expect(body).toContain("TTFB mean: 🔴 [CRITICAL] 8.00s (n=3)");
    expect(body).toContain("TTFB median: 3.00s");
    expect(body).toContain("TTFB p90: 20.00s");
    expect(body).toContain("Stalled answers (TTFB >= 20.00s): 1");
    expect(body).toContain("MODEL: gpt-4o (n=2)");
    expect(body).toContain("MODEL: gpt-4.1 (n=1)");
    expect(body).toContain("- ✅ [GOOD] < 4.00s (4000ms)");
    expect(body).toContain("- ⚠️ [WARNING] >= 4.00s (4000ms)");
    expect(body).toContain("- 🔴 [CRITICAL] >= 6.00s (6000ms)");
  });

  it("aggregates records and sends an ops alert", async () => {
    mockFirestoreQueryGet.mockResolvedValue(
      snapshotOf([
        sampleRecord,
        { ...sampleRecord, timings: { ttfb: 7000, answerStreaming: 2000, totalSessionTime: 8000 } },
      ])
    );
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({ method: "POST", body: {} });
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    const data = res._getJSONData();
    expect(data.totals.totalRecords).toBe(2);
    expect(data.models).toHaveLength(1);
    expect(mockSendOpsAlert).toHaveBeenCalled();
  });

  it("excludes preview and experimentTag records and reports the excluded count", async () => {
    mockFirestoreQueryGet.mockResolvedValue(
      snapshotOf([
        sampleRecord,
        {
          ...sampleRecord,
          deploymentEnv: "production",
          timings: { ttfb: 2000, answerStreaming: 1000, totalSessionTime: 4000 },
        },
        {
          ...sampleRecord,
          deploymentEnv: "preview",
          timings: { ttfb: 9000, answerStreaming: 1000, totalSessionTime: 10000 },
        },
        {
          ...sampleRecord,
          experimentTag: "load-test",
          timings: { ttfb: 25000, answerStreaming: 1000, totalSessionTime: 26000 },
        },
      ])
    );
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({ method: "POST", body: {} });
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    const data = res._getJSONData();
    expect(data.totals.totalRecords).toBe(2);
    expect(data.totals.excludedRecords).toBe(2);
    expect(data.overallTtfb.stalledCount).toBe(0);
    expect(mockSendOpsAlert).toHaveBeenCalled();
    const body = mockSendOpsAlert.mock.calls[0][1] as string;
    expect(body).toContain("Excluded records: 2");
  });

  it("returns 500 when the query throws a non-index error", async () => {
    mockFirestoreQueryGet.mockRejectedValue(new Error("boom"));
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({ method: "GET" });
    await handler(req, res);
    expect(res.statusCode).toBe(500);
  });
});
