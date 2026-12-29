/** @jest-environment node */
/**
 * WordPress widget visitor identity on no-login sites.
 *
 * These tests do not mock getVerifiedUuidFromSignedCookie.
 * They use the real HMAC verifier from uuidUtils.
 */

process.env.SECRET_KEY = process.env.SECRET_KEY || "test-secret-key-for-jest";
process.env.SECURE_TOKEN = process.env.SECURE_TOKEN || "test-jwt-secret-key";

jest.mock("firebase-admin", () => {
  const FieldValue = {
    serverTimestamp: jest.fn().mockReturnValue("mock-timestamp"),
  };
  const firestore = () => ({
    collection: jest.fn(() => ({
      add: jest.fn().mockResolvedValue({ id: "test-id-mocked-inline" }),
      where: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      doc: jest.fn((docId?: string) => ({
        id: docId || "saved-doc-1",
        set: jest.fn().mockResolvedValue(undefined),
        get: jest.fn().mockResolvedValue({ exists: false, data: () => undefined }),
        update: jest.fn().mockResolvedValue(undefined),
      })),
    })),
    FieldValue,
  });
  Object.assign(firestore, { FieldValue });
  return {
    apps: [{}],
    firestore,
    credential: { cert: jest.fn() },
    initializeApp: jest.fn(),
  };
});

jest.mock("firebase-admin/firestore", () => ({
  initializeFirestore: jest.fn(),
}));

jest.mock("@/services/firebase", () => ({
  db: {
    collection: jest.fn(() => ({
      add: jest.fn().mockResolvedValue({ id: "test-id-mocked-inline" }),
      where: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      doc: jest.fn((docId?: string) => ({
        id: docId || "saved-doc-1",
        set: jest.fn().mockResolvedValue(undefined),
        get: jest.fn().mockResolvedValue({ exists: false, data: () => undefined }),
        update: jest.fn().mockResolvedValue(undefined),
      })),
    })),
  },
}));

jest.mock("@/utils/server/pinecone-config", () => ({
  getPineconeIndexName: jest.fn().mockReturnValue("test-index"),
  __test__: { validatePineconeEnv: jest.fn() },
}));

jest.mock("@/utils/server/loadSiteConfig", () => {
  const mockConfig = {
    name: "Test Chatbot",
    shortname: "Test",
    siteId: "ananda-public",
    allowedFrontEndDomains: ["example.com", "www.example.com"],
    requireLogin: false,
    collectionConfig: {
      master_swami: "Master and Swami",
      whole_library: "All authors",
    },
    includedLibraries: ["Ananda Library"],
    libraryMappings: {},
    queriesPerUserPerDay: 200,
    enabledMediaTypes: ["text"],
    modelName: "gpt-4",
  };

  return {
    parseSiteConfig: jest.fn().mockReturnValue(mockConfig),
    getSiteConfigForRequest: jest.fn().mockReturnValue(mockConfig),
    loadSiteConfigSync: jest.fn().mockReturnValue(mockConfig),
  };
});

jest.mock("@/utils/server/emailOps", () => ({
  sendOpsAlert: jest.fn().mockResolvedValue(true),
}));

jest.mock("@/utils/server/makechain", () => ({
  makeChain: jest.fn(),
  setupAndExecuteLanguageModelChain: jest.fn().mockImplementation((_a, _b, _c, sendData, _d, _e, resolveDocs) => {
    sendData({ token: "Test response" });
    if (typeof resolveDocs === "function") {
      resolveDocs([]);
    }
    sendData({ done: true });
    return Promise.resolve({
      fullResponse: "Test response",
      finalDocs: [],
      restatedQuestion: "What is the meaning of life?",
      suggestionsPromise: Promise.resolve([]),
      model: "gpt-4o",
      temperature: 0.4,
      isLocationQuery: false,
    });
  }),
}));

jest.mock("@/utils/server/genericRateLimiter", () => ({
  genericRateLimiter: jest.fn().mockResolvedValue(true),
}));

jest.mock("@/utils/server/firestoreUtils", () => ({
  getAnswersCollectionName: jest.fn().mockReturnValue("answers"),
  getUsersCollectionName: jest.fn().mockReturnValue("test_users"),
}));

jest.mock("@/utils/server/firestoreRetryUtils", () => ({
  firestoreAdd: jest.fn().mockResolvedValue({ id: "saved-doc-1" }),
  firestoreSet: jest.fn().mockResolvedValue(undefined),
  firestoreUpdate: jest.fn().mockResolvedValue(undefined),
  firestoreQueryGet: jest.fn().mockResolvedValue({ empty: true, docs: [] }),
  firestoreGet: jest.fn(),
}));

jest.mock("@/utils/server/accessLevelUtils", () => ({
  resolveEffectiveAccessLevelForEmail: jest.fn().mockResolvedValue({ level: "full" }),
  buildPineconeAccessFilterClauses: jest.fn().mockReturnValue([]),
}));

jest.mock("@/utils/server/chatRequestIdempotency", () => ({
  ...jest.requireActual("@/utils/server/chatRequestIdempotency"),
  acquireChatRequestLock: jest.fn().mockResolvedValue("skipped"),
  releaseChatRequestLock: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/utils/server/userActivityUtils", () => ({
  updateUserActivity: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/utils/server/titleGeneration", () => ({
  generateTitle: jest.fn().mockResolvedValue("Mock conversation title"),
  generateAndUpdateTitle: jest.fn(),
}));

jest.mock("@/utils/env", () => ({
  getEnvName: jest.fn().mockReturnValue("test"),
  isDevelopment: jest.fn().mockReturnValue(false),
}));

jest.mock("@langchain/pinecone", () => ({
  PineconeStore: {
    fromExistingIndex: jest.fn().mockResolvedValue({
      asRetriever: jest.fn().mockReturnValue({
        getRelevantDocuments: jest.fn().mockResolvedValue([]),
      }),
    }),
  },
}));

jest.mock("@/utils/server/pinecone-client", () => ({
  getPineconeClient: jest.fn().mockResolvedValue({
    Index: jest.fn().mockReturnValue({
      namespace: jest.fn().mockReturnValue({
        query: jest.fn().mockResolvedValue({ matches: [] }),
      }),
    }),
  }),
  getCachedPineconeIndex: jest.fn().mockResolvedValue({
    namespace: jest.fn().mockReturnValue({
      query: jest.fn().mockResolvedValue({ matches: [] }),
    }),
  }),
}));

jest.mock("@langchain/openai", () => ({
  OpenAIEmbeddings: jest.fn().mockImplementation(() => ({
    embedQuery: jest.fn().mockResolvedValue([0.1, 0.2, 0.3]),
  })),
}));

jest.mock("@/utils/server/appRouterJwtUtils", () => ({
  withAppRouterJwtAuth: (handler: (req: unknown, context: unknown, token: unknown) => Promise<unknown>) => {
    return function wrappedHandler(req: unknown, context: unknown = {}) {
      return handler(req, context, { client: "wordpress" });
    };
  },
}));

import { NextRequest } from "next/server";
import { OPTIONS, POST } from "@/app/api/chat/v1/route";
import { createSignedUUIDCookie, getVerifiedUuidFromSignedCookie } from "@/utils/server/uuidUtils";
import { getChatUuid, rememberSignedVisitorToken, resetProfileUuidCacheForTests } from "@/utils/client/uuid";

const BODY_UUID = "423e4567-e89b-42d3-a456-426614174000";
const COOKIE_UUID = "523e4567-e89b-42d3-a456-426614174000";
const FALLBACK_UUID = "623e4567-e89b-42d3-a456-426614174000";

function chatBody(uuid: string): Record<string, unknown> {
  return {
    question: "What is joy?",
    collection: "whole_library",
    uuid,
    history: [],
    temporarySession: true,
    mediaTypes: { text: true },
  };
}

function chatRequest(headers: Record<string, string>, uuid = BODY_UUID): NextRequest {
  const req = new NextRequest("https://vivek.example.com/api/chat/v1", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://www.example.com",
      ...headers,
    },
  });
  Object.defineProperty(req, "json", { value: async () => chatBody(uuid) });
  return req;
}

function assertCrossSiteUuidCookie(setCookie: string | null): void {
  expect(setCookie).toEqual(expect.any(String));
  const value = setCookie as string;
  expect(value).toMatch(/uuid=/i);
  expect(value.toLowerCase()).toContain("httponly");
  expect(value.toLowerCase()).toContain("secure");
  expect(value.toLowerCase()).toMatch(/samesite=none/i);
  const signedMatch = value.match(/uuid=([^;]+)/i);
  expect(signedMatch).not.toBeNull();
  const signedValue = decodeURIComponent(signedMatch![1]);
  expect(getVerifiedUuidFromSignedCookie(signedValue)).toMatch(/^[0-9a-f-]{36}$/i);
}

describe("WordPress widget visitor uuid", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetProfileUuidCacheForTests();
    rememberSignedVisitorToken(null);
  });

  test("issues a signed id and succeeds when a no-login chat has JWT but no cookie", async () => {
    const response = await POST(chatRequest({}));

    expect(response.status).not.toBe(401);
    expect(response.status).toBe(200);
    assertCrossSiteUuidCookie(response.headers.get("set-cookie"));
    const issuedToken = response.headers.get("x-visitor-token");
    const issuedUuid = getVerifiedUuidFromSignedCookie(issuedToken ?? undefined);
    expect(issuedUuid).toMatch(/^[0-9a-f-]{36}$/i);

    const retry = await POST(
      chatRequest(
        {
          Cookie: `uuid=${issuedToken}`,
        },
        issuedUuid as string
      )
    );
    expect(retry.status).toBe(200);
  });

  test("succeeds with only a signed fallback token when cookies are blocked", async () => {
    const signedToken = createSignedUUIDCookie(FALLBACK_UUID);
    const response = await POST(
      chatRequest(
        {
          "X-Visitor-Token": signedToken,
        },
        FALLBACK_UUID
      )
    );

    expect(response.status).toBe(200);
    expect(getVerifiedUuidFromSignedCookie(response.headers.get("x-visitor-token") ?? undefined)).toBe(FALLBACK_UUID);
  });

  test("rejects a forged or unsigned fallback token", async () => {
    const unsigned = await POST(
      chatRequest({
        "X-Visitor-Token": FALLBACK_UUID,
      })
    );
    expect(unsigned.status).toBe(401);
    await expect(unsigned.json()).resolves.toEqual({ error: "Invalid visitor token" });

    const forged = await POST(
      chatRequest({
        "X-Visitor-Token": `${FALLBACK_UUID}--${"a".repeat(64)}`,
      })
    );
    expect(forged.status).toBe(401);
    await expect(forged.json()).resolves.toEqual({ error: "Invalid visitor token" });
  });

  test("first-party no-login chat with an HttpOnly cookie does not 403", async () => {
    const signedCookie = createSignedUUIDCookie(COOKIE_UUID);
    const bodyUuid = getChatUuid();
    expect(bodyUuid).not.toBe(COOKIE_UUID);

    const response = await POST(
      chatRequest(
        {
          Cookie: `uuid=${signedCookie}`,
        },
        bodyUuid
      )
    );

    expect(response.status).toBe(200);
  });

  test("first-party no-login chat keeps the same uuid on the first and second message", async () => {
    const first = await POST(chatRequest({}, getChatUuid()));
    expect(first.status).toBe(200);
    const issuedToken = first.headers.get("x-visitor-token");
    const issuedUuid = getVerifiedUuidFromSignedCookie(issuedToken ?? undefined);
    expect(issuedUuid).toMatch(/^[0-9a-f-]{36}$/i);
    rememberSignedVisitorToken(issuedToken);

    const second = await POST(
      chatRequest(
        {
          Cookie: `uuid=${issuedToken}`,
        },
        getChatUuid()
      )
    );
    expect(second.status).toBe(200);
    expect(getChatUuid()).toBe(issuedUuid);
  });

  test("widget chat with the token only keeps the same uuid on the first and second message", async () => {
    const first = await POST(chatRequest({}));
    expect(first.status).toBe(200);
    const issuedToken = first.headers.get("x-visitor-token");
    const issuedUuid = getVerifiedUuidFromSignedCookie(issuedToken ?? undefined);
    expect(issuedUuid).toMatch(/^[0-9a-f-]{36}$/i);

    const second = await POST(
      chatRequest(
        {
          "X-Visitor-Token": issuedToken as string,
        },
        issuedUuid as string
      )
    );
    expect(second.status).toBe(200);
    expect(getVerifiedUuidFromSignedCookie(second.headers.get("x-visitor-token") ?? undefined)).toBe(issuedUuid);
  });

  test("cookie uuid wins when a valid header token differs", async () => {
    const response = await POST(
      chatRequest(
        {
          Cookie: `uuid=${createSignedUUIDCookie(COOKIE_UUID)}`,
          "X-Visitor-Token": createSignedUUIDCookie(FALLBACK_UUID),
        },
        FALLBACK_UUID
      )
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "UUID does not match the signed session",
    });
    expect(getVerifiedUuidFromSignedCookie(response.headers.get("x-visitor-token") ?? undefined)).toBe(COOKIE_UUID);
  });

  test("rejects a signed cookie that differs from the body uuid", async () => {
    const response = await POST(
      chatRequest({
        Cookie: `uuid=${createSignedUUIDCookie(COOKIE_UUID)}`,
      })
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "UUID does not match the signed session",
    });
  });

  test("echoes an allowed origin with credentials and omits a foreign origin", async () => {
    const allowed = await OPTIONS(
      new NextRequest("https://vivek.example.com/api/chat/v1", {
        method: "OPTIONS",
        headers: {
          origin: "https://www.example.com",
          "access-control-request-method": "POST",
        },
      })
    );

    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://www.example.com");
    expect(allowed.headers.get("access-control-allow-credentials")).toBe("true");
    expect(allowed.headers.get("access-control-allow-headers")).toMatch(/X-Visitor-Token/i);

    const foreign = await OPTIONS(
      new NextRequest("https://vivek.example.com/api/chat/v1", {
        method: "OPTIONS",
        headers: {
          origin: "https://evil.example",
          "access-control-request-method": "POST",
        },
      })
    );

    expect(foreign.headers.get("access-control-allow-origin")).toBeNull();
    expect(foreign.headers.get("access-control-allow-credentials")).toBeNull();
  });
});
