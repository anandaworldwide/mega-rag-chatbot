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

jest.mock("@/utils/server/claudeAbTest", () => ({
  resolveClaudeAbTestModel: jest.fn().mockResolvedValue(null),
}));

process.env.SECURE_TOKEN = "security-order-secret";

function signToken() {
  return jwt.sign({ client: "web" }, process.env.SECURE_TOKEN as string, {
    algorithm: "HS256",
    issuer: "mega-rag-chatbot",
    audience: "mega-rag-chatbot-users",
    expiresIn: "15m",
  });
}

function chatRequest(headers: Record<string, string>) {
  const body = {
    question: "What is karma?",
    collection: "whole_library",
    uuid: "423e4567-e89b-42d3-a456-426614174000",
    temporarySession: true,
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

describe("chat route security order", () => {
  beforeEach(() => {
    mockMakechain.mockReset();
    mockMakechain.mockResolvedValue({
      fullResponse: "answer",
      finalDocs: [],
      restatedQuestion: "What is karma?",
      suggestionsPromise: Promise.resolve([]),
      model: "gpt-4o",
      temperature: 0.3,
      isLocationQuery: false,
    });
  });

  test("failed auth sends no model output", async () => {
    const { POST } = await import("@/app/api/chat/v1/route");
    const response = await POST(chatRequest({}));
    const text = await response.text();
    expect(response.status).toBe(401);
    expect(mockMakechain).not.toHaveBeenCalled();
    expect(text).not.toContain('"token"');
  });

  test("failed rate limit sends no model output", async () => {
    const { genericRateLimiter } = await import("@/utils/server/genericRateLimiter");
    (genericRateLimiter as jest.Mock).mockResolvedValueOnce(false);
    const { POST } = await import("@/app/api/chat/v1/route");
    const token = signToken();
    const response = await POST(chatRequest({ authorization: `Bearer ${token}` }));
    const text = await response.text();
    expect(response.status).toBe(429);
    expect(mockMakechain).not.toHaveBeenCalled();
    expect(text).not.toContain('"token"');
  });

  test("failed access sends no model output", async () => {
    const { resolveEffectiveAccessLevelForEmail } = await import("@/utils/server/accessLevelUtils");
    (resolveEffectiveAccessLevelForEmail as jest.Mock).mockRejectedValueOnce(new Error("denied"));
    const { POST } = await import("@/app/api/chat/v1/route");
    const token = signToken();
    const response = await POST(chatRequest({ authorization: `Bearer ${token}` }));
    const text = await response.text();
    expect(response.status).toBe(403);
    expect(mockMakechain).not.toHaveBeenCalled();
    expect(text).not.toContain('"token"');
  });
});
