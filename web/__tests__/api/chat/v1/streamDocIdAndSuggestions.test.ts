/** @jest-environment node */

process.env.SECRET_KEY = process.env.SECRET_KEY || "test-secret-key-for-jest";
process.env.SECURE_TOKEN = process.env.SECURE_TOKEN || "test-jwt-secret-key";

jest.mock("firebase-admin", () => {
  const FieldValue = {
    serverTimestamp: jest.fn().mockReturnValue("mock-timestamp"),
  };
  const firestore = () => ({
    collection: jest.fn(() => ({
      add: jest.fn().mockResolvedValue({ id: "test-id-mocked-inline" }),
      doc: jest.fn(() => ({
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
      doc: jest.fn(() => ({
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
    siteId: "test-site",
    allowedFrontEndDomains: ["example.com", "www.example.com"],
    requireLogin: false,
    collectionConfig: {
      master_swami: "Master and Swami",
      whole_library: "All authors",
    },
    includedLibraries: ["test-library"],
    libraryMappings: {},
    queriesPerUserPerDay: 200,
    enabledMediaTypes: ["text"],
    modelName: "gpt-4",
    enableApplySuggestions: true,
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

jest.mock("@/utils/server/genericRateLimiter", () => ({
  genericRateLimiter: jest.fn().mockResolvedValue(true),
}));

jest.mock("@/utils/server/firestoreUtils", () => ({
  getAnswersCollectionName: jest.fn().mockReturnValue("answers"),
  getUsersCollectionName: jest.fn().mockReturnValue("test_users"),
}));

const mockFirestoreAdd = jest.fn();

jest.mock("@/utils/server/firestoreRetryUtils", () => ({
  firestoreAdd: (...args: unknown[]) => mockFirestoreAdd(...args),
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
  isDevelopment: jest.fn().mockReturnValue(true),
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
      return handler(req, context, { client: "web" });
    };
  },
}));

jest.mock("@/utils/server/makechain", () => ({
  makeChain: jest.fn(),
  setupAndExecuteLanguageModelChain: jest.fn(),
}));

import jwt from "jsonwebtoken";
import { NextRequest } from "next/server";
import * as makeChainModule from "@/utils/server/makechain";
import { POST } from "@/app/api/chat/v1/route";

const BODY_UUID = "423e4567-e89b-42d3-a456-426614174000";
const SAVED_DOC_ID = "saved-answer-doc-1";
const SUGGESTION = { id: "s1", text: "Go deeper?", type: "deeper" };

function generateTestToken(client = "web") {
  const secretKey = process.env.SECURE_TOKEN || "test-jwt-secret-key";
  return jwt.sign({ client, iat: Math.floor(Date.now() / 1000) }, secretKey, {
    expiresIn: "15m",
    algorithm: "HS256",
    issuer: "mega-rag-chatbot",
    audience: "mega-rag-chatbot-users",
  });
}

function buildStreamingRequest(body: Record<string, unknown>): NextRequest {
  const req = new NextRequest("https://example.com/api/chat/v1", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://www.example.com",
      Authorization: `Bearer ${generateTestToken()}`,
    },
  });
  Object.defineProperty(req, "json", { value: async () => body });
  return req;
}

function parseSseBuffer(buffer: string): { objects: Array<Record<string, unknown>>; rest: string } {
  const objects: Array<Record<string, unknown>> = [];
  const lines = buffer.split("\n");
  const rest = buffer.endsWith("\n") ? "" : (lines.pop() ?? "");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) {
      continue;
    }
    try {
      objects.push(JSON.parse(trimmed.slice("data:".length).trim()));
    } catch {
      // Ignore non-JSON keepalive/comment frames.
    }
  }
  return { objects, rest };
}

async function collectSseObjects(response: Response): Promise<Array<Record<string, unknown>>> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let streamDone = false;
  while (!streamDone) {
    const { done, value } = await reader.read();
    streamDone = done;
    if (value) {
      buffer += decoder.decode(value, { stream: true });
    }
  }
  return parseSseBuffer(buffer + "\n").objects;
}

function mockChainSendingDone(): void {
  (makeChainModule.setupAndExecuteLanguageModelChain as jest.Mock).mockImplementationOnce(
    async (
      _retriever: unknown,
      _question: unknown,
      _history: unknown,
      sendData: (data: Record<string, unknown>) => void
    ) => {
      sendData({
        sourceDocs: [{ pageContent: "Mock source", metadata: { source: "source-1" } }],
      });
      sendData({ token: "Last token" });
      sendData({ done: true });
      return {
        fullResponse: "Last token",
        finalDocs: [],
        restatedQuestion: "What is mindfulness in practice?",
        suggestionsPromise: Promise.resolve([]),
        model: "gpt-4",
        temperature: 0.3,
        isLocationQuery: false,
      };
    }
  );
}

function streamingBody(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    question: "What is mindfulness?",
    collection: "master_swami",
    history: [],
    temporarySession: false,
    mediaTypes: { text: true },
    sourceCount: 3,
    uuid: BODY_UUID,
    ...extra,
  };
}

function createSsePump(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const decoder = new TextDecoder();
  let buffer = "";
  let pendingRead: ReturnType<typeof reader.read> | null = null;
  const objects: Array<Record<string, unknown>> = [];

  async function consumeChunk(chunk: ReadableStreamReadResult<Uint8Array>): Promise<boolean> {
    if (chunk.done) {
      return true;
    }
    if (chunk.value) {
      buffer += decoder.decode(chunk.value, { stream: true });
      const parsed = parseSseBuffer(buffer);
      objects.push(...parsed.objects);
      buffer = parsed.rest;
    }
    return false;
  }

  return {
    objects,
    async until(predicate: (events: Array<Record<string, unknown>>) => boolean, timeoutMs: number) {
      const deadline = performance.now() + timeoutMs;
      while (performance.now() < deadline && !predicate(objects)) {
        pendingRead = pendingRead ?? reader.read();
        const waitMs = Math.min(25, Math.max(0, deadline - performance.now()));
        const raced = await Promise.race([
          pendingRead.then((chunk) => ({ kind: "read" as const, chunk })),
          new Promise<{ kind: "timeout" }>((resolve) => {
            setTimeout(() => resolve({ kind: "timeout" }), waitMs);
          }),
        ]);
        if (raced.kind === "timeout") {
          continue;
        }
        pendingRead = null;
        if (await consumeChunk(raced.chunk)) {
          break;
        }
      }
    },
    async rest() {
      while (true) {
        pendingRead = pendingRead ?? reader.read();
        const chunk = await pendingRead;
        pendingRead = null;
        if (await consumeChunk(chunk)) {
          break;
        }
      }
    },
  };
}

describe("client stream save events", () => {
  test("sends doc id and suggestions after done and before the stream closes", async () => {
    mockFirestoreAdd.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve({ id: SAVED_DOC_ID }), 20);
        })
    );

    (makeChainModule.setupAndExecuteLanguageModelChain as jest.Mock).mockImplementationOnce(
      async (
        _retriever: unknown,
        _question: unknown,
        _history: unknown,
        sendData: (data: Record<string, unknown>) => void
      ) => {
        sendData({
          sourceDocs: [{ pageContent: "Mock source", metadata: { source: "source-1" } }],
        });
        sendData({ token: "Last token" });
        sendData({ done: true });
        return {
          fullResponse: "Last token",
          finalDocs: [],
          restatedQuestion: "What is mindfulness in practice?",
          suggestionsPromise: new Promise((resolve) => {
            setTimeout(() => resolve([SUGGESTION]), 40);
          }),
          model: "gpt-4",
          temperature: 0.3,
          isLocationQuery: false,
        };
      }
    );

    const response = await POST(
      buildStreamingRequest({
        question: "What is mindfulness?",
        collection: "master_swami",
        history: [],
        temporarySession: false,
        mediaTypes: { text: true },
        sourceCount: 3,
        uuid: BODY_UUID,
      })
    );
    expect(response.status).toBe(200);

    const events = await collectSseObjects(response);
    const tokenIndex = events.findIndex((event) => event.token === "Last token");
    const doneIndex = events.findIndex((event) => event.done === true);
    const docIdIndex = events.findIndex((event) => event.docId === SAVED_DOC_ID);
    const suggestionsIndex = events.findIndex(
      (event) => Array.isArray(event.suggestions) && event.suggestions[0]?.id === SUGGESTION.id
    );
    const sourceIndex = events.findIndex((event) => Array.isArray(event.sourceDocs));

    expect(sourceIndex).toBeGreaterThanOrEqual(0);
    expect(tokenIndex).toBeGreaterThan(sourceIndex);
    expect(doneIndex).toBeGreaterThan(tokenIndex);
    expect(docIdIndex).toBeGreaterThan(doneIndex);
    expect(suggestionsIndex).toBeGreaterThan(docIdIndex);
  });

  test("flag-on twin: sends doc id and suggestions after done and before the stream closes", async () => {
    mockFirestoreAdd.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve({ id: SAVED_DOC_ID }), 20);
        })
    );

    (makeChainModule.setupAndExecuteLanguageModelChain as jest.Mock).mockImplementationOnce(
      async (
        _retriever: unknown,
        _question: unknown,
        _history: unknown,
        sendData: (data: Record<string, unknown>) => void
      ) => {
        sendData({
          sourceDocs: [{ pageContent: "Mock source", metadata: { source: "source-1" } }],
        });
        sendData({ token: "Last token" });
        sendData({ done: true });
        return {
          fullResponse: "Last token",
          finalDocs: [],
          restatedQuestion: "What is mindfulness in practice?",
          suggestionsPromise: new Promise((resolve) => {
            setTimeout(() => resolve([SUGGESTION]), 40);
          }),
          model: "gpt-4",
          temperature: 0.3,
          isLocationQuery: false,
        };
      }
    );

    const response = await POST(
      buildStreamingRequest({
        question: "What is mindfulness?",
        collection: "master_swami",
        history: [],
        temporarySession: false,
        mediaTypes: { text: true },
        sourceCount: 3,
        uuid: BODY_UUID,
        streamFollowUp: true,
      })
    );
    expect(response.status).toBe(200);

    const events = await collectSseObjects(response);
    const tokenIndex = events.findIndex((event) => event.token === "Last token");
    const doneIndex = events.findIndex((event) => event.done === true);
    const docIdIndex = events.findIndex((event) => event.docId === SAVED_DOC_ID);
    const suggestionsIndex = events.findIndex(
      (event) => Array.isArray(event.suggestions) && event.suggestions[0]?.id === SUGGESTION.id
    );
    const replaceAfterToken = events.some(
      (event, index) => index > tokenIndex && (event.replace === true || (event.status && event.token))
    );
    expect(tokenIndex).toBeGreaterThanOrEqual(0);
    expect(doneIndex).toBeGreaterThan(tokenIndex);
    expect(docIdIndex).toBeGreaterThan(doneIndex);
    expect(suggestionsIndex).toBeGreaterThan(docIdIndex);
    expect(replaceAfterToken).toBe(false);
    for (const event of events) {
      if (typeof event.token === "string") {
        expect(event.token).not.toMatch(/search_more_sources|get_adjacent_chunks|<tool_call/);
      }
    }
  });

  test("sends saveFailed and no docId when the document save returns null", async () => {
    mockFirestoreAdd.mockRejectedValueOnce(new Error("write failed"));
    mockChainSendingDone();

    const response = await POST(buildStreamingRequest(streamingBody()));
    expect(response.status).toBe(200);

    const events = await collectSseObjects(response);
    const doneIndex = events.findIndex((event) => event.done === true);
    const saveFailedIndex = events.findIndex((event) => event.saveFailed === true);
    const docIdIndex = events.findIndex((event) => typeof event.docId === "string");

    expect(doneIndex).toBeGreaterThanOrEqual(0);
    expect(saveFailedIndex).toBeGreaterThan(doneIndex);
    expect(docIdIndex).toBe(-1);
  });

  test("sends docId only after the save resolves", async () => {
    let resolveSave: (value: { id: string }) => void = () => {};
    mockFirestoreAdd.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        })
    );
    mockChainSendingDone();

    const response = await POST(buildStreamingRequest(streamingBody()));
    expect(response.status).toBe(200);
    const pump = createSsePump(response.body!.getReader());

    await pump.until((events) => events.some((event) => event.done === true), 2000);
    expect(pump.objects.some((event) => event.done === true)).toBe(true);
    expect(pump.objects.some((event) => typeof event.docId === "string")).toBe(false);
    expect(pump.objects.some((event) => event.saveFailed === true)).toBe(false);

    resolveSave({ id: SAVED_DOC_ID });
    await pump.rest();
    expect(pump.objects.some((event) => event.docId === SAVED_DOC_ID)).toBe(true);
  });

  test("time to done precedes time to docId by the mocked save delay", async () => {
    const saveDelayMs = 40;
    let resolveSave: (value: { id: string }) => void = () => {};
    mockFirestoreAdd.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        })
    );
    mockChainSendingDone();

    const startedAt = performance.now();
    const response = await POST(buildStreamingRequest(streamingBody()));
    expect(response.status).toBe(200);
    const pump = createSsePump(response.body!.getReader());

    await pump.until((events) => events.some((event) => event.done === true), 2000);
    const timeToDoneMs = performance.now() - startedAt;
    expect(pump.objects.some((event) => typeof event.docId === "string")).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, saveDelayMs));
    resolveSave({ id: SAVED_DOC_ID });
    await pump.rest();
    const timeToDocIdMs = performance.now() - startedAt;

    expect(timeToDocIdMs).toBeGreaterThan(timeToDoneMs);
    expect(timeToDocIdMs - timeToDoneMs).toBeGreaterThanOrEqual(saveDelayMs - 15);
  });
});
