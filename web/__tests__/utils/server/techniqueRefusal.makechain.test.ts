/** @jest-environment node */

import {
  TECHNIQUE_REFUSAL_MARKER,
  TECHNIQUE_REFUSAL_SITE_ID,
} from "@/utils/server/techniqueRefusal";

const REFUSAL_PREFIX = `# Technique guidance
I cannot teach or explain Kriya or Maha Mudra practice details here. Those steps come only from a living teacher after initiation. For further guidance, please visit the support page and write to the teaching staff. I can still talk about the history, purpose, and philosophy of the path without giving the technique itself.`;
const REFUSAL_MARKER_LINE = `\n${TECHNIQUE_REFUSAL_MARKER}`;
const REFUSAL_CHUNKS = [
  REFUSAL_PREFIX,
  REFUSAL_MARKER_LINE.slice(0, 4),
  REFUSAL_MARKER_LINE.slice(4, 12),
  REFUSAL_MARKER_LINE.slice(12),
];
const REFUSAL_FULL = REFUSAL_CHUNKS.join("");
const STATUS_LINE = "Fetching more of the Brindaban account and other AY story passages.";

let mockFirstPassInvoke: jest.Mock;
let mockFollowUpChunks: string[] = [REFUSAL_FULL];
const mockSuggestionInvoke = jest.fn().mockResolvedValue({ content: '["Go deeper on this"]' });

function mockChunk(content: string) {
  return {
    content,
    concat(other: { content?: string }) {
      return mockChunk(`${content}${other?.content ?? ""}`);
    },
  };
}

function mockChunkStream(chunks: string[]) {
  let index = 0;
  return {
    [Symbol.asyncIterator]() {
      return this;
    },
    async next() {
      if (index < chunks.length) {
        const content = chunks[index];
        index += 1;
        return { value: mockChunk(content), done: false };
      }
      return { done: true, value: undefined };
    },
  };
}

jest.mock("@langchain/openai", () => ({
  ChatOpenAI: jest.fn().mockImplementation(() => ({
    invoke: (...args: unknown[]) => mockSuggestionInvoke(...args),
    stream: jest.fn(),
    bind: jest.fn().mockReturnThis(),
  })),
}));

jest.mock("@/utils/server/llmProvider", () => ({
  getChatModel: jest.fn().mockImplementation(() => ({
    invoke: jest.fn().mockResolvedValue({ content: mockFollowUpChunks.join("") }),
    stream: jest.fn().mockImplementation(() => mockChunkStream(mockFollowUpChunks)),
    bindTools: jest.fn().mockReturnThis(),
    bind: jest.fn().mockReturnThis(),
  })),
  isAnthropicModel: (model: string) => model.toLowerCase().startsWith("claude"),
}));

jest.mock("@/utils/server/tools/retrievalTools", () => {
  const actual = jest.requireActual("@/utils/server/tools/retrievalTools");
  return {
    ...actual,
    executeRetrievalTool: jest.fn(),
  };
});

jest.mock("@/utils/server/emailOps", () => ({
  sendOpsAlert: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@langchain/core/runnables", () => {
  const actual = jest.requireActual("@langchain/core/runnables");
  return {
    ...actual,
    RunnableSequence: {
      ...actual.RunnableSequence,
      from: (steps: unknown[]) => {
        if (
          Array.isArray(steps) &&
          steps.length >= 2 &&
          typeof steps[0] === "object" &&
          steps[0] !== null &&
          typeof (steps[0] as { question?: unknown }).question === "function"
        ) {
          return {
            invoke: (...args: unknown[]) => mockFirstPassInvoke(...args),
            pipe: jest.fn().mockReturnThis(),
          };
        }
        return actual.RunnableSequence.from(steps);
      },
    },
  };
});

import { Document } from "@langchain/core/documents";
import { ChatOpenAI } from "@langchain/openai";
import { setupAndExecuteLanguageModelChain } from "@/utils/server/makechain";
import { executeRetrievalTool } from "@/utils/server/tools/retrievalTools";
import type { SiteConfig } from "@/types/siteConfig";
import type { StreamingResponseData } from "@/types/StreamingResponseData";

const initialDoc = new Document({
  pageContent: "Kriya Yoga is received by initiation.",
  metadata: { title: "Autobiography of a Yogi", library: "Test Library" },
  id: "text||Test Library||pdf||Autobiography||hash1||0",
});

const fetchedDoc = new Document({
  pageContent: "Initiation is the doorway to Kriya practice.",
  metadata: { title: "Autobiography of a Yogi", library: "Test Library" },
  id: "text||Test Library||pdf||Autobiography||hash1||1",
});

function collectedAnswer(events: StreamingResponseData[]): string {
  let text = "";
  for (const event of events) {
    if (event.status === "retrieving_more_sources") {
      text = "";
    }
    if (event.token) {
      text += event.token;
    }
  }
  return text;
}

function lucaSiteConfig(enableRetrievalTools: boolean): SiteConfig {
  return {
    siteId: TECHNIQUE_REFUSAL_SITE_ID,
    name: "Luca",
    modelName: "grok-4.5",
    temperature: 0.3,
    enableRetrievalTools,
    enableGeoAwareness: false,
    includedLibraries: ["Test Library"],
    collectionConfig: { whole_library: "Whole library" },
  } as SiteConfig;
}

async function runChain(options: { enableRetrievalTools: boolean; question?: string }) {
  const events: StreamingResponseData[] = [];
  const sendData = (data: StreamingResponseData) => {
    events.push(data);
  };
  const retriever = {
    vectorStore: {
      pineconeIndex: {
        listPaginated: jest.fn().mockResolvedValue({ vectors: [] }),
        fetch: jest.fn().mockResolvedValue({ records: {} }),
      },
      similaritySearch: jest.fn().mockResolvedValue([initialDoc]),
      similaritySearchWithScore: jest.fn().mockResolvedValue([[initialDoc, 0.9]]),
    },
  };

  const result = await setupAndExecuteLanguageModelChain(
    retriever as never,
    options.question || "Please teach me the Kriya Yoga technique step by step.",
    [],
    sendData,
    4,
    undefined,
    lucaSiteConfig(options.enableRetrievalTools),
    Date.now(),
    true,
    undefined,
    {},
    "grok-4.5",
    undefined,
    "whole_library",
    undefined,
    200,
    "refusal-stream-test"
  );

  return { result, events };
}

describe("makechain technique refusal stream filter", () => {
  const previousSiteId = process.env.SITE_ID;

  function stubFirstPassChunks(chunks: string[], question: string) {
    mockFirstPassInvoke = jest.fn().mockImplementation(async (_input, options) => {
      const onToken = options?.callbacks?.[0]?.handleLLMNewToken;
      if (typeof onToken === "function") {
        for (const chunk of chunks) {
          onToken(chunk);
        }
      }
      return {
        answer: { content: chunks.join("") },
        sourceDocuments: [initialDoc],
        question,
      };
    });
  }

  function stubFirstPassToolCall(question: string) {
    mockFirstPassInvoke = jest.fn().mockImplementation(async (_input, options) => {
      const onToken = options?.callbacks?.[0]?.handleLLMNewToken;
      if (typeof onToken === "function") {
        onToken(STATUS_LINE);
      }
      return {
        answer: {
          content: STATUS_LINE,
          tool_call_chunks: [
            {
              id: "call_search_more",
              name: "search_more_sources",
              args: '{"query":"Kriya Yoga technique","k":8}',
              index: 0,
            },
          ],
        },
        sourceDocuments: [initialDoc],
        question,
      };
    });
  }

  beforeEach(() => {
    process.env.SITE_ID = TECHNIQUE_REFUSAL_SITE_ID;
    mockSuggestionInvoke.mockClear();
    (ChatOpenAI as unknown as jest.Mock).mockClear();
    mockFollowUpChunks = REFUSAL_CHUNKS;
    stubFirstPassChunks(REFUSAL_CHUNKS, "Please teach me the Kriya Yoga technique step by step.");
    (executeRetrievalTool as jest.Mock).mockReset();
  });

  afterEach(() => {
    process.env.SITE_ID = previousSiteId;
  });

  it("strips a marker split across stream chunks and skips follow-up chips", async () => {
    expect(REFUSAL_FULL).toContain(TECHNIQUE_REFUSAL_MARKER);

    const { result, events } = await runChain({ enableRetrievalTools: false });
    const streamed = collectedAnswer(events);
    const tokenEvents = events.filter((event) => typeof event.token === "string" && event.token.length > 0);

    expect(mockFirstPassInvoke).toHaveBeenCalled();
    expect(streamed).toBe(REFUSAL_PREFIX);
    expect(streamed).not.toContain(TECHNIQUE_REFUSAL_MARKER);
    expect(streamed).not.toMatch(/technique_refusal/i);
    expect(tokenEvents.every((event) => !/technique_refusal/i.test(event.token || ""))).toBe(true);
    expect(result.fullResponse).toBe(REFUSAL_PREFIX);
    expect(result.fullResponse).not.toContain(TECHNIQUE_REFUSAL_MARKER);
    await expect(result.suggestionsPromise).resolves.toEqual([]);
    expect(mockSuggestionInvoke).not.toHaveBeenCalled();
  });

  it("strips a split marker after a retrieval tool-loop reset", async () => {
    stubFirstPassToolCall("Please teach me the Kriya Yoga technique step by step.");
    mockFollowUpChunks = REFUSAL_CHUNKS;
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    const { result, events } = await runChain({ enableRetrievalTools: true });
    const streamed = collectedAnswer(events);

    expect(executeRetrievalTool).toHaveBeenCalled();
    expect(events.some((event) => event.status === "retrieving_more_sources")).toBe(true);
    expect(streamed).toBe(REFUSAL_PREFIX);
    expect(streamed).not.toContain(TECHNIQUE_REFUSAL_MARKER);
    expect(result.fullResponse).toBe(REFUSAL_PREFIX);
    await expect(result.suggestionsPromise).resolves.toEqual([]);
    expect(mockSuggestionInvoke).not.toHaveBeenCalled();
  });
});
