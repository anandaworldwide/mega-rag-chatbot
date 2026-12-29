/** @jest-environment node */

import { NextRequest } from "next/server";
import jwt from "jsonwebtoken";

const mockMakechain = jest.fn();

jest.mock("@/utils/server/makechain", () => ({
  setupAndExecuteLanguageModelChain: (...args: unknown[]) => mockMakechain(...args),
}));

jest.mock("@/utils/server/genericRateLimiter", () => ({
  genericRateLimiter: jest.fn().mockResolvedValue(true),
}));

jest.mock("@/utils/server/loadSiteConfig", () => ({
  loadSiteConfigSync: jest.fn().mockReturnValue({
    siteId: "test-site",
    name: "Test",
    allowedFrontEndDomains: ["example.com", "localhost:3000"],
    requireLogin: false,
    collectionConfig: { whole_library: "Whole library" },
    includedLibraries: ["Ananda Library"],
    queriesPerUserPerDay: 200,
    enabledMediaTypes: ["text"],
    modelName: "gpt-4o",
  }),
}));

jest.mock("@/utils/server/accessLevelUtils", () => ({
  resolveEffectiveAccessLevelForEmail: jest.fn().mockResolvedValue({ level: 0 }),
  buildPineconeAccessFilterClauses: jest.fn().mockReturnValue([]),
}));

jest.mock("@/utils/server/uuidUtils", () => {
  const actual = jest.requireActual("@/utils/server/uuidUtils");
  return {
    ...actual,
    resolvePersistUuidForRequest: jest.fn().mockResolvedValue({
      success: true,
      uuid: "423e4567-e89b-42d3-a456-426614174000",
    }),
    resolveAnonymousVisitorIdentity: jest.fn().mockReturnValue({
      status: "verified",
      uuid: "423e4567-e89b-42d3-a456-426614174000",
    }),
    collectUuidCookieValuesFromAppRequest: jest.fn().mockReturnValue([]),
    attachAnonymousVisitorIdentity: jest.fn(),
  };
});

jest.mock("@/utils/server/chatRequestIdempotency", () => ({
  ...jest.requireActual("@/utils/server/chatRequestIdempotency"),
  acquireChatRequestLock: jest.fn().mockResolvedValue("skipped"),
  releaseChatRequestLock: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/utils/server/titleCatalog", () => ({
  resolveTitleScopeSelection: jest.fn().mockResolvedValue(null),
  getTitleScopeFilterConflict: jest.fn().mockResolvedValue(null),
  TitleCatalogDataError: class TitleCatalogDataError extends Error {},
  TitleScopeResolutionError: class TitleScopeResolutionError extends Error {},
}));

jest.mock("@/utils/server/pinecone-config", () => ({
  getPineconeIndexName: jest.fn().mockReturnValue("test-index"),
}));

jest.mock("@/utils/server/pinecone-client", () => ({
  getCachedPineconeIndex: jest.fn().mockResolvedValue({ query: jest.fn() }),
}));

jest.mock("@langchain/pinecone", () => ({
  PineconeStore: {
    fromExistingIndex: jest.fn().mockResolvedValue({
      asRetriever: jest.fn().mockReturnValue({ getRelevantDocuments: jest.fn().mockResolvedValue([]) }),
    }),
  },
}));

jest.mock("@langchain/openai", () => ({
  OpenAIEmbeddings: jest.fn().mockImplementation(() => ({
    embedQuery: jest.fn().mockResolvedValue([0.1, 0.2, 0.3]),
  })),
}));

jest.mock("@/utils/server/blacklist", () => ({
  checkEmailBlacklist: jest.fn().mockResolvedValue({ blocked: false }),
}));

jest.mock("@/services/firebase", () => ({
  db: null,
}));

jest.mock("@/utils/server/emailOps", () => ({
  sendOpsAlert: jest.fn(),
}));

process.env.SECURE_TOKEN = "stream-followup-protocol-secret";

function signToken() {
  return jwt.sign({ client: "web" }, process.env.SECURE_TOKEN as string, {
    algorithm: "HS256",
    issuer: "mega-rag-chatbot",
    audience: "mega-rag-chatbot-users",
    expiresIn: "15m",
  });
}

function chatRequest(extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const body = {
    question: "What is karma?",
    collection: "whole_library",
    uuid: "423e4567-e89b-42d3-a456-426614174000",
    temporarySession: true,
    ...extra,
  };
  const request = new NextRequest("http://localhost/api/chat/v1", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://example.com",
      ...headers,
    },
  });
  request.json = async () => body;
  return request;
}

async function consumeSse(response: Response): Promise<Record<string, unknown>[]> {
  const events: Record<string, unknown>[] = [];
  const body = response.body as ReadableStream<Uint8Array> | null | undefined;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (value) {
        buffer += decoder.decode(value, { stream: !done });
      }
      if (done) {
        break;
      }
    }
    for (const line of buffer.split("\n")) {
      if (!line.startsWith("data: ")) {
        continue;
      }
      try {
        events.push(JSON.parse(line.slice(6)) as Record<string, unknown>);
      } catch {
        // Ignore a trailing partial line.
      }
    }
  }
  for (let i = 0; i < 50 && mockMakechain.mock.calls.length === 0; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  return events;
}

function eventFingerprint(events: Record<string, unknown>[]) {
  return events.map((event) => {
    const rest = { ...event };
    delete rest.requestId;
    delete rest.metricsId;
    delete rest.timing;
    return rest;
  });
}

function chainOptions(call: unknown[] | undefined): { streamFollowUp?: boolean } {
  if (!call || call.length === 0) {
    return {};
  }
  const last = call[call.length - 1];
  if (last && typeof last === "object" && !Array.isArray(last) && "streamFollowUp" in (last as object)) {
    return last as { streamFollowUp?: boolean };
  }
  return {};
}

describe("streamFollowUp protocol route", () => {
  beforeEach(() => {
    mockMakechain.mockReset();
    mockMakechain.mockImplementation(async (_retriever, _question, _history, sendData: (data: object) => void) => {
      sendData({ token: "Hello" });
      sendData({ done: true });
      return {
        fullResponse: "Hello",
        finalDocs: [],
        restatedQuestion: "What is karma?",
        suggestionsPromise: Promise.resolve([]),
        model: "gpt-4o",
        temperature: 0.3,
        isLocationQuery: false,
      };
    });
  });

  test("a request without streamFollowUp gets the same events as before", async () => {
    const { POST } = await import("@/app/api/chat/v1/route");
    const token = signToken();
    const response = await POST(chatRequest({}, { authorization: `Bearer ${token}` }));
    expect(response.status).toBe(200);
    const events = await consumeSse(response);
    expect(events.some((event) => event.replace === true)).toBe(false);
    expect(events.some((event) => event.token === "Hello")).toBe(true);
    expect(chainOptions(mockMakechain.mock.calls[0]).streamFollowUp).not.toBe(true);
  });

  test("streamFollowUp with a non-boolean value is ignored", async () => {
    const { POST } = await import("@/app/api/chat/v1/route");
    const token = signToken();
    const response = await POST(
      chatRequest({ streamFollowUp: "yes" }, { authorization: `Bearer ${token}` })
    );
    expect(response.status).not.toBe(400);
    expect(response.status).toBe(200);
    const events = await consumeSse(response);
    expect(events.some((event) => event.replace === true)).toBe(false);
    expect(chainOptions(mockMakechain.mock.calls[0]).streamFollowUp).toBeUndefined();
    expect(mockMakechain.mock.calls[0].at(-1)).toEqual(
      expect.objectContaining({
        streamFollowUp: undefined,
        pendingGeoIntent: expect.any(Promise),
      })
    );
  });

  test("route passes streamFollowUp and keeps the security order auth, rate limit, access", async () => {
    const { POST } = await import("@/app/api/chat/v1/route");
    const token = signToken();
    const withFlag = await POST(
      chatRequest({ streamFollowUp: true }, { authorization: `Bearer ${token}` })
    );
    expect(withFlag.status).toBe(200);
    const flaggedEvents = await consumeSse(withFlag);
    expect(mockMakechain).toHaveBeenCalled();
    expect(mockMakechain.mock.calls[0].at(-1)).toEqual(
      expect.objectContaining({
        streamFollowUp: true,
        pendingGeoIntent: expect.any(Promise),
      })
    );
    expect(flaggedEvents.some((event) => event.replace === true)).toBe(false);

    mockMakechain.mockClear();
    const { genericRateLimiter } = await import("@/utils/server/genericRateLimiter");
    (genericRateLimiter as jest.Mock).mockResolvedValueOnce(false);
    const rateLimited = await POST(
      chatRequest({ streamFollowUp: true }, { authorization: `Bearer ${token}` })
    );
    expect(rateLimited.status).toBe(429);
    expect(mockMakechain).not.toHaveBeenCalled();

    mockMakechain.mockClear();
    const noAuth = await POST(chatRequest({ streamFollowUp: true }));
    expect(noAuth.status).toBe(401);
    expect(mockMakechain).not.toHaveBeenCalled();

    const { resolveEffectiveAccessLevelForEmail } = await import("@/utils/server/accessLevelUtils");
    (resolveEffectiveAccessLevelForEmail as jest.Mock).mockRejectedValueOnce(new Error("denied"));
    const denied = await POST(
      chatRequest({ streamFollowUp: true }, { authorization: `Bearer ${token}` })
    );
    expect(denied.status).toBe(403);
    expect(mockMakechain).not.toHaveBeenCalled();
  });

  test("streamFollowUp true does not change events versus omit", async () => {
    const { POST } = await import("@/app/api/chat/v1/route");
    const token = signToken();
    const withoutFlag = await POST(chatRequest({}, { authorization: `Bearer ${token}` }));
    const withoutEvents = eventFingerprint(await consumeSse(withoutFlag));

    mockMakechain.mockClear();
    const withFlag = await POST(
      chatRequest({ streamFollowUp: true }, { authorization: `Bearer ${token}` })
    );
    const withEvents = eventFingerprint(await consumeSse(withFlag));
    expect(withEvents).toEqual(withoutEvents);
  });
});
