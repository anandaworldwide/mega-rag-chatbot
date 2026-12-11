/** @jest-environment node */

import jwt from "jsonwebtoken";
import { NextRequest } from "next/server";

jest.mock("@/utils/server/genericRateLimiter", () => ({
  genericRateLimiter: jest.fn().mockResolvedValue(true),
}));

jest.mock("@/utils/server/loadSiteConfig", () => ({
  loadSiteConfigSync: jest.fn().mockReturnValue({
    siteId: "test",
    requireLogin: true,
    allowedFrontEndDomains: [],
    queriesPerUserPerDay: 100,
  }),
}));

jest.mock("@/utils/server/corsMiddleware", () => ({
  handleCors: jest.fn().mockReturnValue(null),
  addCorsHeaders: jest.fn().mockImplementation((response) => response),
}));

jest.mock("@/utils/env", () => ({
  isDevelopment: jest.fn().mockReturnValue(false),
}));

jest.mock("@/utils/server/routerMeasure", () => {
  const actual = jest.requireActual("@/utils/server/routerMeasure");
  return {
    ...actual,
    invokeRouterMeasureModel: jest.fn(),
  };
});

process.env.SECURE_TOKEN = "test-secure-token";

import { POST } from "@/app/api/router-measure/route";
import { genericRateLimiter } from "@/utils/server/genericRateLimiter";
import { invokeRouterMeasureModel, ROUTER_MEASURE_MODEL } from "@/utils/server/routerMeasure";

const mockInvoke = invokeRouterMeasureModel as jest.MockedFunction<typeof invokeRouterMeasureModel>;

function signToken(): string {
  return jwt.sign({ client: "web" }, process.env.SECURE_TOKEN as string, {
    expiresIn: "15m",
    algorithm: "HS256",
    issuer: "mega-rag-chatbot",
    audience: "mega-rag-chatbot-users",
  });
}

function createMockRequest(options: { body?: unknown; authorization?: string | null }): NextRequest {
  const body = options.body ?? {};
  return {
    method: "POST",
    json: jest.fn().mockResolvedValue(body),
    cookies: {
      get: jest.fn(() => undefined),
    },
    headers: {
      get: jest.fn((name: string) => {
        const key = name.toLowerCase();
        if (key === "authorization") return options.authorization ?? null;
        if (key === "x-forwarded-for") return "127.0.0.1";
        if (key === "content-type") return "application/json";
        return null;
      }),
    },
  } as unknown as NextRequest;
}

describe("/api/router-measure", () => {
  const originalVercelEnv = process.env.VERCEL_ENV;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.VERCEL_ENV = "preview";
    mockInvoke.mockResolvedValue(
      JSON.stringify({
        expand_sources: false,
        location: false,
        technique_request: false,
        list_request: false,
        metaphor_nearness: false,
        language: "en",
        confidence: 0.5,
        reason: "short reason",
      })
    );
  });

  afterEach(() => {
    if (originalVercelEnv === undefined) {
      delete process.env.VERCEL_ENV;
    } else {
      process.env.VERCEL_ENV = originalVercelEnv;
    }
  });

  it("returns 404 in production before auth or a model call", async () => {
    process.env.VERCEL_ENV = "production";
    const req = createMockRequest({
      body: { current: "hello", priorUser: null, priorAnswer: null },
    });

    const response = await POST(req);
    const data = await response.json();

    expect(response.status).toBe(404);
    expect(data.error).toBe("Not found");
    expect(genericRateLimiter).not.toHaveBeenCalled();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated call", async () => {
    const req = createMockRequest({
      body: { current: "hello", priorUser: null, priorAnswer: null },
    });

    const response = await POST(req);
    const data = await response.json();

    expect(response.status).toBe(401);
    expect(data.error).toBeDefined();
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(genericRateLimiter).not.toHaveBeenCalled();
  });

  it("truncates priorAnswer before the model call", async () => {
    const priorAnswer = `${"b".repeat(300)}KEEP_OUT`;
    const req = createMockRequest({
      authorization: `Bearer ${signToken()}`,
      body: {
        current: "more please",
        priorUser: "What is kriya?",
        priorAnswer,
      },
    });

    const response = await POST(req);
    expect(response.status).toBe(200);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    const userMessage = mockInvoke.mock.calls[0][0];
    expect(userMessage).toContain(`Prior answer (first 300 characters): ${"b".repeat(300)}`);
    expect(userMessage).not.toContain("KEEP_OUT");
    expect(genericRateLimiter).toHaveBeenCalledWith(
      req,
      null,
      expect.objectContaining({ name: "query" }),
      expect.anything()
    );
  });

  it("returns parseOk false and rawLength only when the model text is not JSON", async () => {
    const raw = "this is not json";
    mockInvoke.mockResolvedValueOnce(raw);

    const req = createMockRequest({
      authorization: `Bearer ${signToken()}`,
      body: { current: "hello", priorUser: null, priorAnswer: null },
    });

    const response = await POST(req);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.parseOk).toBe(false);
    expect(data.model).toBe(ROUTER_MEASURE_MODEL);
    expect(typeof data.latencyMs).toBe("number");
    expect(data.router).toEqual({ rawLength: raw.length });
    expect(JSON.stringify(data)).not.toContain(raw);
  });
});
