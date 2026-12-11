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

import { OPTIONS, POST } from "@/app/api/router-measure/route";
import { genericRateLimiter } from "@/utils/server/genericRateLimiter";
import {
  invokeRouterMeasureModel,
  ROUTER_MEASURE_MODEL,
  ROUTER_MEASURE_RATE_LIMIT_MAX,
  ROUTER_MEASURE_RATE_LIMIT_NAME,
  ROUTER_MEASURE_RATE_LIMIT_WINDOW_MS,
  ROUTER_MEASURE_SUCCESSOR_MODEL,
  ROUTER_MEASURE_TEXT_MAX_CHARS,
} from "@/utils/server/routerMeasure";

const mockInvoke = invokeRouterMeasureModel as jest.MockedFunction<typeof invokeRouterMeasureModel>;
const mockRateLimiter = genericRateLimiter as jest.MockedFunction<typeof genericRateLimiter>;

function signToken(): string {
  return jwt.sign({ client: "web" }, process.env.SECURE_TOKEN as string, {
    expiresIn: "15m",
    algorithm: "HS256",
    issuer: "mega-rag-chatbot",
    audience: "mega-rag-chatbot-users",
  });
}

function createMockRequest(options: {
  body?: unknown;
  authorization?: string | null;
  method?: string;
}): NextRequest {
  const body = options.body ?? {};
  return {
    method: options.method ?? "POST",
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

function loggedText(spies: Array<jest.SpyInstance>): string {
  return spies
    .flatMap((spy) => spy.mock.calls)
    .map((args) =>
      args
        .map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg)))
        .join(" ")
    )
    .join("\n");
}

describe("/api/router-measure", () => {
  const originalVercelEnv = process.env.VERCEL_ENV;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.VERCEL_ENV = "preview";
    mockRateLimiter.mockResolvedValue(true);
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

  it("returns 404 when VERCEL_ENV is production", async () => {
    process.env.VERCEL_ENV = "production";
    const req = createMockRequest({
      body: { current: "hello", priorUser: null, priorAnswer: null },
    });

    const response = await POST(req);
    const data = await response.json();

    expect(response.status).toBe(404);
    expect(data.error).toBe("Not found");
    expect(mockRateLimiter).not.toHaveBeenCalled();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("returns 404 when VERCEL_ENV is unset", async () => {
    delete process.env.VERCEL_ENV;
    const req = createMockRequest({
      authorization: `Bearer ${signToken()}`,
      body: { current: "hello", priorUser: null, priorAnswer: null },
    });

    const response = await POST(req);

    expect(response.status).toBe(404);
    expect(mockRateLimiter).not.toHaveBeenCalled();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("returns 404 when VERCEL_ENV is empty", async () => {
    process.env.VERCEL_ENV = "";
    const req = createMockRequest({
      authorization: `Bearer ${signToken()}`,
      body: { current: "hello", priorUser: null, priorAnswer: null },
    });

    const response = await POST(req);

    expect(response.status).toBe(404);
    expect(mockRateLimiter).not.toHaveBeenCalled();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("runs when VERCEL_ENV is preview", async () => {
    process.env.VERCEL_ENV = "preview";
    const req = createMockRequest({
      authorization: `Bearer ${signToken()}`,
      body: { current: "hello", priorUser: null, priorAnswer: null },
    });

    const response = await POST(req);

    expect(response.status).toBe(200);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });

  it("runs when VERCEL_ENV is development", async () => {
    process.env.VERCEL_ENV = "development";
    const req = createMockRequest({
      authorization: `Bearer ${signToken()}`,
      body: { current: "hello", priorUser: null, priorAnswer: null },
    });

    const response = await POST(req);

    expect(response.status).toBe(200);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });

  it("uses the router-measure bucket with limit 1000 and does not use query", async () => {
    const req = createMockRequest({
      authorization: `Bearer ${signToken()}`,
      body: { current: "hello", priorUser: null, priorAnswer: null },
    });

    const response = await POST(req);

    expect(response.status).toBe(200);
    expect(mockRateLimiter).toHaveBeenCalledTimes(1);
    expect(mockRateLimiter).toHaveBeenCalledWith(
      req,
      null,
      {
        windowMs: ROUTER_MEASURE_RATE_LIMIT_WINDOW_MS,
        max: ROUTER_MEASURE_RATE_LIMIT_MAX,
        name: ROUTER_MEASURE_RATE_LIMIT_NAME,
      },
      expect.anything()
    );
    expect(ROUTER_MEASURE_RATE_LIMIT_NAME).toBe("router-measure");
    expect(ROUTER_MEASURE_RATE_LIMIT_MAX).toBe(1000);
    const config = mockRateLimiter.mock.calls[0][2] as { name: string; max: number };
    expect(config.name).not.toBe("query");
    expect(config.max).toBe(1000);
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
    expect(mockRateLimiter).not.toHaveBeenCalled();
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
    expect(data.promptVersion).toBe("v1");
    expect(typeof data.latencyMs).toBe("number");
    expect(data.router).toEqual({ rawLength: raw.length });
    expect(JSON.stringify(data)).not.toContain(raw);
  });

  it("returns 404 for OPTIONS in production", async () => {
    process.env.VERCEL_ENV = "production";
    const req = createMockRequest({ method: "OPTIONS" });

    const response = await OPTIONS(req);
    const data = await response.json();

    expect(response.status).toBe(404);
    expect(data.error).toBe("Not found");
    expect(mockRateLimiter).not.toHaveBeenCalled();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("returns 400 when current text is over the length limit", async () => {
    const req = createMockRequest({
      authorization: `Bearer ${signToken()}`,
      body: {
        current: "x".repeat(ROUTER_MEASURE_TEXT_MAX_CHARS + 1),
        priorUser: null,
        priorAnswer: null,
      },
    });

    const response = await POST(req);
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).toContain("current exceeds maximum length");
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("returns 429 when the router-measure limit is reached", async () => {
    mockRateLimiter.mockResolvedValueOnce(false);
    const req = createMockRequest({
      authorization: `Bearer ${signToken()}`,
      body: { current: "hello", priorUser: null, priorAnswer: null },
    });

    const response = await POST(req);
    const data = await response.json();

    expect(response.status).toBe(429);
    expect(data.error).toContain("router-measure");
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(mockRateLimiter).toHaveBeenCalledWith(
      req,
      null,
      expect.objectContaining({ name: "router-measure", max: 1000 }),
      expect.anything()
    );
  });

  it("returns 502 without question text in the body or logs", async () => {
    const secretQuestion = "UNIQUE_QUESTION_XYZ_SHOULD_NOT_LEAK";
    mockInvoke.mockRejectedValueOnce(new Error(`model failed for ${secretQuestion}`));
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const infoSpy = jest.spyOn(console, "info").mockImplementation(() => undefined);

    try {
      const req = createMockRequest({
        authorization: `Bearer ${signToken()}`,
        body: { current: secretQuestion, priorUser: null, priorAnswer: null },
      });

      const response = await POST(req);
      const data = await response.json();
      const logs = loggedText([errorSpy, infoSpy]);

      expect(response.status).toBe(502);
      expect(JSON.stringify(data)).not.toContain(secretQuestion);
      expect(logs).not.toContain(secretQuestion);
    } finally {
      errorSpy.mockRestore();
      infoSpy.mockRestore();
    }
  });

  it("uses promptVersion v1 and returns it", async () => {
    const req = createMockRequest({
      authorization: `Bearer ${signToken()}`,
      body: { current: "hello", priorUser: null, priorAnswer: null, promptVersion: "v1" },
    });

    const response = await POST(req);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.promptVersion).toBe("v1");
    expect(data.model).toBe(ROUTER_MEASURE_MODEL);
    expect(mockInvoke).toHaveBeenCalledWith(expect.any(String), {
      promptVersion: "v1",
      model: ROUTER_MEASURE_MODEL,
    });
  });

  it("uses promptVersion v2 and returns it", async () => {
    const req = createMockRequest({
      authorization: `Bearer ${signToken()}`,
      body: { current: "hello", priorUser: null, priorAnswer: null, promptVersion: "v2" },
    });

    const response = await POST(req);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.promptVersion).toBe("v2");
    expect(data.model).toBe(ROUTER_MEASURE_MODEL);
    expect(mockInvoke).toHaveBeenCalledWith(expect.any(String), {
      promptVersion: "v2",
      model: ROUTER_MEASURE_MODEL,
    });
  });

  it("defaults promptVersion to v1 and model to gpt-4.1-mini", async () => {
    const req = createMockRequest({
      authorization: `Bearer ${signToken()}`,
      body: { current: "hello", priorUser: null, priorAnswer: null },
    });

    const response = await POST(req);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.promptVersion).toBe("v1");
    expect(data.model).toBe(ROUTER_MEASURE_MODEL);
    expect(mockInvoke).toHaveBeenCalledWith(expect.any(String), {
      promptVersion: "v1",
      model: ROUTER_MEASURE_MODEL,
    });
  });

  it("accepts gpt-6-luna from the model allowlist", async () => {
    const req = createMockRequest({
      authorization: `Bearer ${signToken()}`,
      body: {
        current: "hello",
        priorUser: null,
        priorAnswer: null,
        model: ROUTER_MEASURE_SUCCESSOR_MODEL,
      },
    });

    const response = await POST(req);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.model).toBe(ROUTER_MEASURE_SUCCESSOR_MODEL);
    expect(data.promptVersion).toBe("v1");
    expect(mockInvoke).toHaveBeenCalledWith(expect.any(String), {
      promptVersion: "v1",
      model: ROUTER_MEASURE_SUCCESSOR_MODEL,
    });
  });

  it("returns 400 for a model outside the allowlist", async () => {
    const req = createMockRequest({
      authorization: `Bearer ${signToken()}`,
      body: { current: "hello", priorUser: null, priorAnswer: null, model: "gpt-5-mini" },
    });

    const response = await POST(req);
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).toContain("allowlist");
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("returns 400 for an unknown promptVersion", async () => {
    const req = createMockRequest({
      authorization: `Bearer ${signToken()}`,
      body: { current: "hello", priorUser: null, priorAnswer: null, promptVersion: "v3" },
    });

    const response = await POST(req);
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).toContain("promptVersion");
    expect(mockInvoke).not.toHaveBeenCalled();
  });
});
