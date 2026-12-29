/** @jest-environment node */

import { NextRequest } from "next/server";
import jwt from "jsonwebtoken";
import { loadSiteConfigSync } from "@/utils/server/loadSiteConfig";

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
    includedLibraries: ["Test Library"],
    queriesPerUserPerDay: 200,
    enabledMediaTypes: ["text"],
    modelName: "gpt-4o",
    defaultNumSources: 4,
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

process.env.SECURE_TOKEN = "source-count-ignored-secret";

function signToken() {
  return jwt.sign({ client: "web" }, process.env.SECURE_TOKEN as string, {
    algorithm: "HS256",
    issuer: "mega-rag-chatbot",
    audience: "mega-rag-chatbot-users",
    expiresIn: "15m",
  });
}

function chatRequest(extra: Record<string, unknown> = {}) {
  const body = {
    question: "What is karma?",
    collection: "whole_library",
    uuid: "423e4567-e89b-42d3-a456-426614174000",
    temporarySession: true,
    ...extra,
  };
  const token = signToken();
  const request = new NextRequest("http://localhost/api/chat/v1", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://example.com",
      authorization: `Bearer ${token}`,
    },
  });
  request.json = async () => body;
  return request;
}

async function consumeSse(response: Response) {
  const body = response.body as ReadableStream<Uint8Array> | null | undefined;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    while (true) {
      const { done } = await reader.read();
      if (done) {
        break;
      }
    }
  }
  for (let i = 0; i < 50 && mockMakechain.mock.calls.length === 0; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function chainSourceCount(): number | undefined {
  const call = mockMakechain.mock.calls[0] as unknown[] | undefined;
  if (!call) {
    return undefined;
  }
  return call[4] as number;
}

describe("chat v1 ignores client sourceCount", () => {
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
    (loadSiteConfigSync as jest.Mock).mockReturnValue({
      siteId: "test-site",
      name: "Test",
      allowedFrontEndDomains: ["example.com", "localhost:3000"],
      requireLogin: false,
      collectionConfig: { whole_library: "Whole library" },
      includedLibraries: ["Test Library"],
      queriesPerUserPerDay: 200,
      enabledMediaTypes: ["text"],
      modelName: "gpt-4o",
      defaultNumSources: 4,
    });
  });

  test("a request without sourceCount uses the server default", async () => {
    const { POST } = await import("@/app/api/chat/v1/route");
    const response = await POST(chatRequest());
    expect(response.status).toBe(200);
    await consumeSse(response);
    expect(mockMakechain).toHaveBeenCalled();
    expect(chainSourceCount()).toBe(4);
  });

  test("an old request with sourceCount 10 succeeds and still uses the server default", async () => {
    const { POST } = await import("@/app/api/chat/v1/route");
    const response = await POST(chatRequest({ sourceCount: 10 }));
    expect(response.status).not.toBe(400);
    expect(response.status).toBe(200);
    await consumeSse(response);
    expect(mockMakechain).toHaveBeenCalled();
    expect(chainSourceCount()).toBe(4);
    expect(chainSourceCount()).not.toBe(10);
  });

  test("a non-numeric sourceCount does not 400 and uses the server default", async () => {
    const { POST } = await import("@/app/api/chat/v1/route");
    const response = await POST(chatRequest({ sourceCount: "ten" }));
    expect(response.status).not.toBe(400);
    expect(response.status).toBe(200);
    await consumeSse(response);
    expect(chainSourceCount()).toBe(4);
  });

  test("the server default follows siteConfig.defaultNumSources even when the client sends 10", async () => {
    (loadSiteConfigSync as jest.Mock).mockReturnValue({
      siteId: "test-site",
      name: "Test",
      allowedFrontEndDomains: ["example.com", "localhost:3000"],
      requireLogin: false,
      collectionConfig: { whole_library: "Whole library" },
      includedLibraries: ["Test Library"],
      queriesPerUserPerDay: 200,
      enabledMediaTypes: ["text"],
      modelName: "gpt-4o",
      defaultNumSources: 6,
    });
    const { POST } = await import("@/app/api/chat/v1/route");
    const response = await POST(chatRequest({ sourceCount: 10 }));
    expect(response.status).toBe(200);
    await consumeSse(response);
    expect(chainSourceCount()).toBe(6);
  });
});
