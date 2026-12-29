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
      where: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      doc: jest.fn((docId?: string) => ({
        id: docId || "saved-answer-doc-1",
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
        id: docId || "saved-answer-doc-1",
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
const mockFirestoreSet = jest.fn().mockResolvedValue(undefined);

jest.mock("@/utils/server/firestoreRetryUtils", () => ({
  firestoreAdd: (...args: unknown[]) => mockFirestoreAdd(...args),
  firestoreSet: (...args: unknown[]) => mockFirestoreSet(...args),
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
import { firestoreGet, firestoreQueryGet } from "@/utils/server/firestoreRetryUtils";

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

function parseSseChunk(buffer: string): { events: Array<Record<string, unknown>>; rest: string } {
  const lines = buffer.split("\n");
  const rest = lines.pop() ?? "";
  const events: Array<Record<string, unknown>> = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) {
      continue;
    }
    try {
      events.push(JSON.parse(trimmed.slice("data:".length).trim()));
    } catch {
      // Ignore non-JSON keepalive/comment frames.
    }
  }
  return { events, rest };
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
  const objects: Array<Record<string, unknown>> = [];
  for (const line of buffer.split("\n")) {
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
  return objects;
}

async function readSseUntil(
  response: Response,
  shouldStop: (events: Array<Record<string, unknown>>) => boolean
): Promise<{
  events: Array<Record<string, unknown>>;
  reader: ReadableStreamDefaultReader<Uint8Array>;
  buffer: string;
}> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events: Array<Record<string, unknown>> = [];
  while (!shouldStop(events)) {
    const { done, value } = await reader.read();
    if (value) {
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseSseChunk(buffer);
      buffer = parsed.rest;
      events.push(...parsed.events);
    }
    if (done) {
      break;
    }
  }
  return { events, reader, buffer };
}

async function drainSseEvents(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  leftover = ""
): Promise<Array<Record<string, unknown>>> {
  const decoder = new TextDecoder();
  let buffer = leftover;
  const events: Array<Record<string, unknown>> = [];
  let streamDone = false;
  while (!streamDone) {
    const { done, value } = await reader.read();
    streamDone = done;
    if (value) {
      buffer += decoder.decode(value, { stream: true });
    }
  }
  const parsed = parseSseChunk(buffer + "\n");
  events.push(...parsed.events);
  return events;
}

describe("client stream save events", () => {
  test("sends doc id and suggestions after done and before the stream closes", async () => {
    mockFirestoreSet.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve(undefined), 20);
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
    const savedIndex = events.findIndex((event) => event.saved === true);
    expect(savedIndex).toBeGreaterThan(suggestionsIndex);
  });

  test("flag-on twin: sends doc id and suggestions after done and before the stream closes", async () => {
    mockFirestoreSet.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve(undefined), 20);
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
    const savedIndex = events.findIndex((event) => event.saved === true);
    expect(savedIndex).toBeGreaterThan(suggestionsIndex);
    expect(replaceAfterToken).toBe(false);
    for (const event of events) {
      if (typeof event.token === "string") {
        expect(event.token).not.toMatch(/search_more_sources|get_adjacent_chunks|<tool_call/);
      }
    }
  });

  test("sends done and early docId before save, then saved, then closes", async () => {
    mockFirestoreSet.mockClear();
    let resolveSave: ((value: unknown) => void) | undefined;
    const saveStarted = new Promise<void>((resolveStarted) => {
      mockFirestoreSet.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStarted();
            resolveSave = resolve;
          })
      );
    });

    (makeChainModule.setupAndExecuteLanguageModelChain as jest.Mock).mockImplementationOnce(
      async (
        _retriever: unknown,
        _question: unknown,
        _history: unknown,
        sendData: (data: Record<string, unknown>) => void
      ) => {
        sendData({ token: "Last token" });
        sendData({ done: true });
        return {
          fullResponse: "Last token",
          finalDocs: [],
          restatedQuestion: "What is mindfulness in practice?",
          suggestionsPromise: Promise.resolve([SUGGESTION]),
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
    const { events, reader, buffer } = await readSseUntil(response, (seen) => {
      const hasDone = seen.some((event) => event.done === true);
      const hasEarlyDocId = seen.some((event) => event.docId === SAVED_DOC_ID && event.saved !== true);
      const hasSuggestions = seen.some((event) => Array.isArray(event.suggestions));
      return hasDone && hasEarlyDocId && hasSuggestions;
    });
    await saveStarted;

    expect(events.some((event) => event.saved === true)).toBe(false);
    expect(events.some((event) => event.saveFailed === true)).toBe(false);
    expect(resolveSave).toBeDefined();

    resolveSave!(undefined);
    const rest = await drainSseEvents(reader, buffer);
    const allEvents = [...events, ...rest];
    const doneIndex = allEvents.findIndex((event) => event.done === true);
    const savedIndex = allEvents.findIndex((event) => event.saved === true);
    expect(savedIndex).toBeGreaterThan(doneIndex);
    expect(mockFirestoreSet).toHaveBeenCalled();
    const savedPayload = mockFirestoreSet.mock.calls[0][1] as Record<string, unknown>;
    expect(mockFirestoreSet.mock.calls[0][0]).toEqual(expect.objectContaining({ id: SAVED_DOC_ID }));
    expect(savedPayload.question).toBe("What is mindfulness?");
    expect(savedPayload.answer).toBe("Last token");
    expect(typeof savedPayload.uuid).toBe("string");
    expect(savedPayload.uuid).toBeTruthy();
  });

  test("logs a failed background save with the same error detail", async () => {
    mockFirestoreSet.mockClear();
    const errors: unknown[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };

    mockFirestoreSet.mockRejectedValueOnce(new Error("write failed"));
    (makeChainModule.setupAndExecuteLanguageModelChain as jest.Mock).mockImplementationOnce(
      async (
        _retriever: unknown,
        _question: unknown,
        _history: unknown,
        sendData: (data: Record<string, unknown>) => void
      ) => {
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

    try {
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
      const events = await collectSseObjects(response);
      await new Promise((resolve) => setImmediate(resolve));
      expect(events.some((event) => event.docId === SAVED_DOC_ID && event.saved !== true)).toBe(true);
      expect(events.some((event) => event.saveFailed === true)).toBe(true);
      expect(events.some((event) => event.saved === true)).toBe(false);
      expect(errors.some((entry) => String((entry as unknown[])[0]).includes("Document save failed"))).toBe(true);
      expect(
        errors.some(
          (entry) =>
            (entry as unknown[])[1] instanceof Error && ((entry as unknown[])[1] as Error).message === "write failed"
        )
      ).toBe(true);
    } finally {
      console.error = originalError;
    }
  });

  test("does not write when the allocated document is a tombstone", async () => {
    mockFirestoreSet.mockClear();
    (firestoreGet as jest.Mock).mockResolvedValueOnce({
      exists: true,
      data: () => ({ deleted: true }),
    });
    (makeChainModule.setupAndExecuteLanguageModelChain as jest.Mock).mockImplementationOnce(
      async (
        _retriever: unknown,
        _question: unknown,
        _history: unknown,
        sendData: (data: Record<string, unknown>) => void
      ) => {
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
    const events = await collectSseObjects(response);
    expect(mockFirestoreSet).not.toHaveBeenCalled();
    expect(events.some((event) => event.saveFailed === true)).toBe(true);
    expect(events.some((event) => event.saved === true)).toBe(false);
  });

  test("copies the current conversation title onto a late save", async () => {
    mockFirestoreSet.mockClear();
    (firestoreGet as jest.Mock).mockResolvedValueOnce({
      exists: false,
      data: () => undefined,
    });
    (firestoreQueryGet as jest.Mock).mockResolvedValueOnce({
      empty: false,
      docs: [{ data: () => ({ title: "Current title", deleted: false }) }],
    });
    (makeChainModule.setupAndExecuteLanguageModelChain as jest.Mock).mockImplementationOnce(
      async (
        _retriever: unknown,
        _question: unknown,
        _history: unknown,
        sendData: (data: Record<string, unknown>) => void
      ) => {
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

    const response = await POST(
      buildStreamingRequest({
        question: "What is mindfulness?",
        collection: "master_swami",
        history: [],
        temporarySession: false,
        mediaTypes: { text: true },
        sourceCount: 3,
        uuid: BODY_UUID,
        convId: "conv-title-1",
      })
    );
    const events = await collectSseObjects(response);
    expect(events.some((event) => event.saved === true)).toBe(true);
    const savedPayload = mockFirestoreSet.mock.calls[0][1] as Record<string, unknown>;
    expect(savedPayload.title).toBe("Current title");
  });
});
