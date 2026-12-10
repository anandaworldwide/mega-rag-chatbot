/** @jest-environment node */

import jwt from "jsonwebtoken";
import { NextRequest } from "next/server";
import { logTtfbMetrics } from "@/utils/server/ttfbMetrics";
import { CHAT_METRICS_MAX_BODY_BYTES } from "@/utils/server/browserTtfbMetrics";

jest.mock("@/utils/server/ttfbMetrics", () => ({
  logTtfbMetrics: jest.fn(),
}));

jest.mock("@/utils/server/genericRateLimiter", () => ({
  genericRateLimiter: jest.fn().mockResolvedValue(true),
}));

jest.mock("@/utils/server/loadSiteConfig", () => ({
  loadSiteConfigSync: jest.fn().mockReturnValue({
    siteId: "test",
    requireLogin: true,
    allowedFrontEndDomains: [],
  }),
}));

jest.mock("@/utils/server/corsMiddleware", () => ({
  handleCors: jest.fn().mockReturnValue(null),
  addCorsHeaders: jest.fn().mockImplementation((response) => response),
}));

jest.mock("@/utils/env", () => ({
  isDevelopment: jest.fn().mockReturnValue(false),
}));

process.env.SECURE_TOKEN = "test-secure-token";

import { POST } from "@/app/api/chat/metrics/route";

function signToken(): string {
  return jwt.sign({ client: "web" }, process.env.SECURE_TOKEN as string, {
    expiresIn: "15m",
    algorithm: "HS256",
    issuer: "mega-rag-chatbot",
    audience: "mega-rag-chatbot-users",
  });
}

function createMockRequest(options: {
  body?: string;
  authorization?: string | null;
  contentLength?: string | null;
}): NextRequest {
  const raw = options.body ?? "";
  const contentLength = options.contentLength ?? String(Buffer.byteLength(raw, "utf8"));
  return {
    method: "POST",
    text: jest.fn().mockResolvedValue(raw),
    cookies: {
      get: jest.fn(() => undefined),
    },
    headers: {
      get: jest.fn((name: string) => {
        const key = name.toLowerCase();
        if (key === "authorization") return options.authorization ?? null;
        if (key === "content-length") return contentLength;
        if (key === "x-forwarded-for") return "127.0.0.1";
        if (key === "content-type") return "application/json";
        return null;
      }),
    },
  } as unknown as NextRequest;
}

describe("/api/chat/metrics", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("returns 401 when no token is provided", async () => {
    const req = createMockRequest({
      body: JSON.stringify({ metricsId: "join-id_1", browserTtfbMs: 10 }),
    });
    const response = await POST(req);
    expect(response.status).toBe(401);
    expect(logTtfbMetrics).not.toHaveBeenCalled();
  });

  test("returns 400 for a bad body", async () => {
    const req = createMockRequest({
      authorization: `Bearer ${signToken()}`,
      body: JSON.stringify({ requestId: "abc 123", browserTtfbMs: 10 }),
    });
    const response = await POST(req);
    expect(response.status).toBe(400);
    expect(logTtfbMetrics).not.toHaveBeenCalled();
  });

  test("returns 200 and logs once for a good body", async () => {
    const req = createMockRequest({
      authorization: `Bearer ${signToken()}`,
      body: JSON.stringify({
        requestId: "abc123",
        metricsId: "join-id_1",
        browserTtfbMs: 42,
      }),
    });
    const response = await POST(req);
    const data = await response.json();
    expect(response.status).toBe(200);
    expect(data.ok).toBe(true);
    expect(logTtfbMetrics).toHaveBeenCalledTimes(1);
    expect(logTtfbMetrics).toHaveBeenCalledWith({
      source: "browser",
      requestId: "abc123",
      metricsId: "join-id_1",
      clientRequestId: null,
      browserTtfbMs: 42,
    });
  });

  test("returns 413 when the body is larger than 1 KB", async () => {
    const oversized = JSON.stringify({
      metricsId: "join-id_1",
      browserTtfbMs: 1,
      pad: "x".repeat(CHAT_METRICS_MAX_BODY_BYTES),
    });
    expect(Buffer.byteLength(oversized, "utf8")).toBeGreaterThan(CHAT_METRICS_MAX_BODY_BYTES);
    const req = createMockRequest({
      authorization: `Bearer ${signToken()}`,
      body: oversized,
    });
    const response = await POST(req);
    expect(response.status).toBe(413);
    expect(logTtfbMetrics).not.toHaveBeenCalled();
  });
});
