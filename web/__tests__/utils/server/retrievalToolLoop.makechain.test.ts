/** @jest-environment node */

const STATUS_LINE = "Fetching more of the Brindaban account and other AY story passages.";
const FINAL_ANSWER = `# Stories
Here are three stories from Autobiography of a Yogi, including the tiger and the mustard seed.`;
const FORTY_WORD_REAL_ANSWER = `# Home practice
Sit for ten minutes each morning with a straight spine and a quiet breath. Read one short line from the lesson, then sit again. Keep the practice simple so you can now repeat it at home each day with ease.`;
const LEFTOVER_SEARCHING_AGAIN =
  "The first pass mostly returned listings. Searching again for actual Gita teaching passages and a usable story.";
const LEFTOVER_PROMISE_AND_STOP =
  "The available sources are still thin on exact Master/Swamiji Gita quotations and a short narrative story; I will finish a complete 90-minute outline from what can be verified, label paraphrases clearly, and keep technique practice high-level only.";
const SHORT_STRUCTURED_OUTLINE = `# 90-minute class
- Opening welcome and one verse
- Three teaching points from the lesson
- Closing meditation`;
const HEADED_REAL_ANSWER = `# Daily attunement
From Ananda materials, daily attunement is less a long checklist than choosing a few living practices.`;
const RUN3_PREFIX =
  "I'll pull stronger Bhagavad Gita teaching material, quotes, and a short story so the 90-minute outline is well grounded.";
const RUN3_LEFTOVER =
  "Still light on usable quotes and a story—searching again for Gita allegory, right action, and a short Master/Swamiji anecdote.";
const RUN6_LEFTOVER = "Still thin on usable Gita quotes and a story—searching more specifically.";
const RUN3_RAW = `${RUN3_PREFIX}${RUN3_LEFTOVER}`;
const RUN6_RAW = `${RUN3_PREFIX}${RUN6_LEFTOVER}`;
const LOOKING_PREFIX =
  "I'll pull a few stronger Bhagavad Gita teaching passages and a short story so the 90-minute outline can include verified quotes.";
const LOOKING_LEFTOVER =
  "Looking for a short verified story and clearer Gita quotes from Master or Swamiji.";
const LOOKING_RAW = `${LOOKING_PREFIX}${LOOKING_LEFTOVER}`;

let mockFollowUpContent = FINAL_ANSWER;
let mockFollowUpContentQueue: string[] = [];
let mockFollowUpChunks: string[] | null = null;
let mockFollowUpChunkDelayMs = 0;
let mockFollowUpStreamDone = false;
let mockFirstPassInvoke: jest.Mock;
let mockFollowUpToolCallArgs: string | null = null;
let mockFollowUpToolCallText = "Fetching a complete list source.";
let mockFollowUpInvocations = 0;

function mockNextFollowUpContent(): string {
  if (mockFollowUpContentQueue.length > 0) {
    return mockFollowUpContentQueue.shift() as string;
  }
  return mockFollowUpContent;
}

function mockChatOpenAIStream(content: string) {
  const chunks = mockFollowUpChunks && mockFollowUpChunks.length > 0 ? mockFollowUpChunks : [content];
  let index = 0;
  mockFollowUpStreamDone = false;
  return {
    [Symbol.asyncIterator]() {
      return this;
    },
    async next() {
      if (index < chunks.length) {
        if (index > 0 && mockFollowUpChunkDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, mockFollowUpChunkDelayMs));
        }
        const value = { content: chunks[index] };
        index += 1;
        return { value, done: false };
      }
      mockFollowUpStreamDone = true;
      return { done: true, value: undefined };
    },
  };
}

jest.mock("@langchain/openai", () => ({
  ChatOpenAI: jest.fn().mockImplementation(() => ({
    invoke: jest.fn().mockResolvedValue({ content: "[]" }),
    stream: jest.fn().mockImplementation(() => mockChatOpenAIStream(mockNextFollowUpContent())),
    bind: jest.fn().mockReturnThis(),
  })),
}));

function mockFollowUpToolCallStream(argsJson: string) {
  let sent = false;
  return {
    [Symbol.asyncIterator]() {
      return this;
    },
    async next() {
      if (!sent) {
        sent = true;
        return {
          value: {
            content: mockFollowUpToolCallText,
            tool_call_chunks: [
              {
                id: "call_search_more_followup",
                name: "search_more_sources",
                args: argsJson,
                index: 0,
              },
            ],
          },
          done: false,
        };
      }
      return { done: true, value: undefined };
    },
  };
}

jest.mock("@/utils/server/llmProvider", () => ({
  getChatModel: jest.fn().mockImplementation(() => ({
    invoke: jest.fn().mockImplementation(() => Promise.resolve({ content: mockNextFollowUpContent() })),
    stream: jest.fn().mockImplementation(() => {
      mockFollowUpInvocations += 1;
      if (mockFollowUpToolCallArgs && mockFollowUpInvocations === 1) {
        return mockFollowUpToolCallStream(mockFollowUpToolCallArgs);
      }
      return mockChatOpenAIStream(mockNextFollowUpContent());
    }),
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
import { setupAndExecuteLanguageModelChain } from "@/utils/server/makechain";
import {
  COMPLETE_LIST_ADDED_RETRIEVAL_SOURCES,
  executeRetrievalTool,
  MAX_ADDED_RETRIEVAL_SOURCES,
  RETRIEVAL_FETCH_FAILED_USER_MESSAGE,
  RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE,
  RETRIEVAL_INCOMPLETE_USER_MESSAGE,
} from "@/utils/server/tools/retrievalTools";
import { MAX_RETRIEVAL_TOOL_CALL_LOGS, type RetrievalToolCallLog } from "@/utils/server/retrievalToolCallLog";
import type { SiteConfig } from "@/types/siteConfig";
import type { StreamingResponseData } from "@/types/StreamingResponseData";

const initialDoc = new Document({
  pageContent: "Yogananda met a tiger in Brindaban.",
  metadata: { title: "Autobiography of a Yogi", library: "Ananda Library" },
  id: "text||Ananda Library||pdf||Autobiography||Yogananda||hash1||0",
});

const fetchedDoc = new Document({
  pageContent: "The mustard seed story follows the Brindaban account.",
  metadata: { title: "Autobiography of a Yogi", library: "Ananda Library" },
  id: "text||Ananda Library||pdf||Autobiography||Yogananda||hash1||1",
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

function streamEventsWithSnippet(events: StreamingResponseData[], snippet: string): StreamingResponseData[] {
  return events.filter((event) => typeof event.token === "string" && event.token.includes(snippet));
}

async function runLoop(
  question = "Give me some stories from Autobiography of a Yogi",
  options?: {
    omitPineconeIndex?: boolean;
    onEvent?: (data: StreamingResponseData) => void;
    streamFollowUp?: boolean;
    siteId?: string;
    timingMetrics?: Record<string, unknown>;
    listCompletenessNote?: SiteConfig["listCompletenessNote"];
    request?: { signal?: AbortSignal };
  }
) {
  const events: StreamingResponseData[] = [];
  const sendData = (data: StreamingResponseData) => {
    events.push(data);
    options?.onEvent?.(data);
  };
  const retriever = {
    vectorStore: {
      ...(options?.omitPineconeIndex
        ? {}
        : {
            pineconeIndex: {
              listPaginated: jest.fn().mockResolvedValue({ vectors: [] }),
              fetch: jest.fn().mockResolvedValue({ records: {} }),
            },
          }),
      similaritySearch: jest.fn().mockResolvedValue([initialDoc]),
      similaritySearchWithScore: jest.fn().mockResolvedValue([[initialDoc, 0.9]]),
    },
  };
  const siteConfig = {
    siteId: options?.siteId || "default",
    name: "Test",
    modelName: "grok-4.5",
    temperature: 0.3,
    enableRetrievalTools: true,
    enableGeoAwareness: false,
    includedLibraries: ["Ananda Library"],
    collectionConfig: { whole_library: "Whole library" },
    ...(options?.listCompletenessNote ? { listCompletenessNote: options.listCompletenessNote } : {}),
  } as SiteConfig;

  const result = await setupAndExecuteLanguageModelChain(
    retriever as never,
    question,
    [],
    sendData,
    4,
    undefined,
    siteConfig,
    Date.now(),
    true,
    options?.request as never,
    options?.timingMetrics ?? {},
    "grok-4.5",
    undefined,
    "whole_library",
    undefined,
    200,
    "loop-test",
    options?.streamFollowUp === true ? { streamFollowUp: true } : undefined
  );

  return { result, events };
}

describe("makechain retrieval tool loop", () => {
  const previousSiteId = process.env.SITE_ID;

  function stubFirstPassTextOnly(content: string, question: string) {
    mockFirstPassInvoke = jest.fn().mockImplementation(async (_input, options) => {
      const onToken = options?.callbacks?.[0]?.handleLLMNewToken;
      if (typeof onToken === "function") {
        onToken(content);
      }
      return {
        answer: {
          content,
        },
        sourceDocuments: [initialDoc],
        question,
      };
    });
  }

  function stubFirstPassWithContent(content: string, argsJson: string, question: string) {
    mockFirstPassInvoke = jest.fn().mockImplementation(async (_input, options) => {
      const onToken = options?.callbacks?.[0]?.handleLLMNewToken;
      if (typeof onToken === "function") {
        onToken(content);
      }
      return {
        answer: {
          content,
          tool_call_chunks: [
            {
              id: "call_search_more",
              name: "search_more_sources",
              args: argsJson,
              index: 0,
            },
          ],
        },
        sourceDocuments: [initialDoc],
        question,
      };
    });
  }

  function stubFirstPass(argsJson: string, question: string) {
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
              args: argsJson,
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
    process.env.SITE_ID = "default";
    mockFollowUpContent = FINAL_ANSWER;
    mockFollowUpContentQueue = [];
    mockFollowUpChunks = null;
    mockFollowUpChunkDelayMs = 0;
    mockFollowUpStreamDone = false;
    mockFollowUpToolCallArgs = null;
    mockFollowUpToolCallText = "Fetching a complete list source.";
    mockFollowUpInvocations = 0;
    stubFirstPass(
      '{"query":"Autobiography of a Yogi stories","k":8}',
      "Give me some stories from Autobiography of a Yogi"
    );
    (executeRetrievalTool as jest.Mock).mockReset();
  });

  afterEach(() => {
    process.env.SITE_ID = previousSiteId;
  });

  it("streams a status line plus tool_call_chunks, fetches, then saves the final answer", async () => {
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    const { result, events } = await runLoop();

    expect(mockFirstPassInvoke).toHaveBeenCalled();
    expect(executeRetrievalTool).toHaveBeenCalledWith(
      "search_more_sources",
      { query: "Autobiography of a Yogi stories", k: 8 },
      expect.any(Object)
    );
    expect(events.some((event) => event.status === "retrieving_more_sources")).toBe(true);
    expect(collectedAnswer(events)).toBe(FINAL_ANSWER);
    expect(result.fullResponse).toBe(FINAL_ANSWER);
    expect(result.fullResponse).not.toBe(STATUS_LINE);
    expect(result.finalDocs.map((doc) => doc.id)).toContain(fetchedDoc.id);
  });

  it("never returns a post-retrieval status line as the final answer", async () => {
    mockFollowUpContent = "Looking up the teachings on this topic.";
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    const { result, events } = await runLoop();
    const streamed = collectedAnswer(events);

    expect(streamed).not.toBe("Looking up the teachings on this topic.");
    expect(result.fullResponse).not.toBe("Looking up the teachings on this topic.");
    expect(streamed).not.toMatch(/^(Looking up|Fetching|Gathering|Pulling|Searching)\b/i);
    expect(result.fullResponse).not.toMatch(/^(Looking up|Fetching|Gathering|Pulling|Searching)\b/i);
    expect(result.fullResponse.length).toBeGreaterThan(0);
  });

  it("never returns an I-still-need / tighter-search progress line as the final answer", async () => {
    const progressLine =
      "I still need clearer Gita quotes and a short story from Master or Swamiji; pulling nearby passages and a tighter search....";
    mockFollowUpContent = progressLine;
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    const { result, events } = await runLoop();
    const streamed = collectedAnswer(events);

    expect(streamed).not.toBe(progressLine);
    expect(result.fullResponse).not.toBe(progressLine);
    expect(streamed).not.toMatch(/tighter search/i);
    expect(result.fullResponse).not.toMatch(/tighter search/i);
    expect(result.fullResponse.length).toBeGreaterThan(0);
  });

  it("sends a plain failure note when the fetch fails, never the status line", async () => {
    mockFollowUpContent = STATUS_LINE;
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: false,
      error: "Pinecone query failed",
      documents: [],
      content: { error: "Pinecone query failed" },
    });

    const { result, events } = await runLoop();

    expect(executeRetrievalTool).toHaveBeenCalled();
    expect(collectedAnswer(events)).toBe(RETRIEVAL_FETCH_FAILED_USER_MESSAGE);
    expect(result.fullResponse).toBe(RETRIEVAL_FETCH_FAILED_USER_MESSAGE);
    expect(result.fullResponse).not.toBe(STATUS_LINE);
    expect(collectedAnswer(events)).not.toContain("Fetching more");
  });

  it("opens one extra retrieval round and the larger budget when complete_list is true", async () => {
    const secondDoc = new Document({
      pageContent: "A table of contents lists every chapter.",
      metadata: { title: "Autobiography of a Yogi", library: "Ananda Library" },
      id: "text||Ananda Library||pdf||Autobiography||Yogananda||hash1||2",
    });
    stubFirstPass(
      '{"query":"Autobiography of a Yogi table of contents","k":8,"complete_list":true}',
      "List all the chapters of Autobiography of a Yogi"
    );
    mockFollowUpToolCallArgs = '{"query":"AY chapter index","k":8,"complete_list":true}';
    (executeRetrievalTool as jest.Mock)
      .mockResolvedValueOnce({
        ok: true,
        documents: [fetchedDoc],
        content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
      })
      .mockResolvedValueOnce({
        ok: true,
        documents: [secondDoc],
        content: { documents: [{ content: secondDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
      });

    const { result } = await runLoop("List all the chapters of Autobiography of a Yogi");

    expect(executeRetrievalTool).toHaveBeenCalledTimes(2);
    expect(executeRetrievalTool).toHaveBeenNthCalledWith(
      1,
      "search_more_sources",
      expect.objectContaining({ complete_list: true }),
      expect.objectContaining({ remainingSourceBudget: COMPLETE_LIST_ADDED_RETRIEVAL_SOURCES })
    );
    expect(result.fullResponse).toBe(FINAL_ANSWER);
    expect(result.finalDocs.map((doc) => doc.id)).toEqual(
      expect.arrayContaining([fetchedDoc.id, secondDoc.id])
    );
  });

  it("does not exceed the retrieval round cap when complete_list stays true", async () => {
    stubFirstPass(
      '{"query":"all chakras","k":8,"complete_list":true}',
      "List all the chakras"
    );
    mockFollowUpToolCallArgs = '{"query":"chakra list overview","k":8,"complete_list":true}';
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    await runLoop("List all the chakras");

    expect(executeRetrievalTool).toHaveBeenCalledTimes(2);
  });

  it("strips no-space fetch narration from the follow-up stream and saves the real answer", async () => {
    const realAnswer = HEADED_REAL_ANSWER;
    mockFollowUpContent = `Fetching the remaining aspect visualizations from that article.${realAnswer}`;
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    const { result, events } = await runLoop();

    expect(collectedAnswer(events)).toBe(realAnswer);
    expect(result.fullResponse).toBe(realAnswer);
    expect(result.fullResponse).not.toContain("Fetching the remaining");
    expect(collectedAnswer(events)).not.toMatch(/article\.From/);
  });

  it("strips no-space fetch narration from a first-pass answer with no tool calls", async () => {
    const realAnswer = HEADED_REAL_ANSWER;
    const glued = `Fetching the remaining aspect visualizations from that article.${realAnswer}`;
    stubFirstPassTextOnly(glued, "What is daily attunement?");

    const { result, events } = await runLoop("What is daily attunement?");

    expect(executeRetrievalTool).not.toHaveBeenCalled();
    expect(collectedAnswer(events)).toBe(realAnswer);
    expect(result.fullResponse).toBe(realAnswer);
    expect(result.fullResponse).not.toContain("Fetching the remaining");
  });

  it.each([
    ["Hello! How can I help?", "a greeting"],
    ["The library opens at nine.", "a one-line fact"],
    ["I don't have a source for that.", "a missing-source note"],
    ["The closest center is in Berkeley.", "a short location answer"],
  ])("keeps first-pass %s without a forced retry", async (answer) => {
    stubFirstPassTextOnly(answer, "Hello");

    const { result, events } = await runLoop("Hello");

    expect(executeRetrievalTool).not.toHaveBeenCalled();
    expect(mockFollowUpInvocations).toBe(0);
    expect(result.fullResponse).toBe(answer);
    expect(collectedAnswer(events)).toBe(answer);
    expect(collectedAnswer(events)).not.toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
    expect(events.some((event) => event.status === "retrieving_more_sources")).toBe(false);
  });

  it("replaces a streamed answer when an attribution title has quotation marks", async () => {
    const streamed = [
      "# Quotes",
      '"Happiness is a state of consciousness."',
      '— "The Good Life" with Jesse Dylan, 1/12/2011',
    ].join("\n");
    const cleaned = [
      "# Quotes",
      '"Happiness is a state of consciousness."',
      "— The Good Life with Jesse Dylan, 1/12/2011",
    ].join("\n");
    stubFirstPassTextOnly(streamed, "Quote the happiness lesson.");

    const { result, events } = await runLoop("Quote the happiness lesson.");

    expect(executeRetrievalTool).not.toHaveBeenCalled();
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "retrieving_more_sources", token: cleaned }),
      ])
    );
    expect(result.fullResponse).toBe(cleaned);
    expect(collectedAnswer(events)).toBe(cleaned);
    expect(collectedAnswer(events)).toContain('"Happiness is a state of consciousness."');
    expect(collectedAnswer(events)).not.toContain('— "The Good Life"');
  });

  it("does not replace a short first-pass answer when no retrieval round ran", async () => {
    const shortAnswer = "Checking the toolbar for the feedback icon.";
    stubFirstPassTextOnly(shortAnswer, "Where is the feedback control?");

    const { result, events } = await runLoop("Where is the feedback control?");

    expect(executeRetrievalTool).not.toHaveBeenCalled();
    expect(result.fullResponse).toBe(shortAnswer);
    expect(collectedAnswer(events)).toBe(shortAnswer);
    expect(collectedAnswer(events)).not.toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
  });

  it("does not claim fetching additional sources when no retrieval round ran", async () => {
    mockFollowUpContent = "Checking the library for this question.";
    stubFirstPassTextOnly("Checking the library for this question.", "Where is the feedback control?");

    const { result, events } = await runLoop("Where is the feedback control?");

    expect(executeRetrievalTool).not.toHaveBeenCalled();
    expect(mockFollowUpInvocations).toBeGreaterThanOrEqual(1);
    expect(result.fullResponse).not.toMatch(/after fetching additional sources/i);
    expect(collectedAnswer(events)).not.toMatch(/after fetching additional sources/i);
    expect(result.fullResponse).not.toContain("Checking the library for this question.");
    expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_USER_MESSAGE);
  });

  it("claims fetching additional sources after a retrieval round with an incomplete leftover", async () => {
    stubFirstPassWithContent(
      LOOKING_RAW,
      '{"query":"class outline quotes","k":8}',
      "Write a 90-minute class outline"
    );
    mockFollowUpContent = LOOKING_LEFTOVER;
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    const { result, events } = await runLoop("Write a 90-minute class outline");

    expect(executeRetrievalTool).toHaveBeenCalled();
    expect(result.fullResponse).toMatch(/after fetching additional sources/i);
    expect(collectedAnswer(events)).toMatch(/after fetching additional sources/i);
  });

  it("retries a first-pass I'll-pull leftover with no tool call and does not claim a fetch", async () => {
    const prefix = "I'll pull a few verified Gita passages.";
    const leftover = "Still looking for a short story.";
    const raw = `${prefix}${leftover}`;
    mockFollowUpContent = leftover;
    stubFirstPassTextOnly(raw, "Write a 90-minute class outline");

    const { result, events } = await runLoop("Write a 90-minute class outline");

    expect(executeRetrievalTool).not.toHaveBeenCalled();
    expect(mockFollowUpInvocations).toBeGreaterThanOrEqual(1);
    expect(result.fullResponse).not.toContain("Still looking for a short story");
    expect(collectedAnswer(events)).not.toContain("Still looking for a short story");
    expect(result.fullResponse).not.toMatch(/after fetching additional sources/i);
    expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_USER_MESSAGE);
  });

  it("retries a leftover Searching-again listing with no tool call and hides the narration", async () => {
    const leaked = `I'll pull additional Ananda Library material on the Bhagavad Gita for newcomers—quotes from Master and Swamiji plus a short story—so the 90-minute outline is well grounded.${LEFTOVER_SEARCHING_AGAIN}`;
    mockFollowUpContent = LEFTOVER_SEARCHING_AGAIN;
    stubFirstPassTextOnly(leaked, "Write a 90-minute class outline");

    const { result, events } = await runLoop("Write a 90-minute class outline");

    expect(executeRetrievalTool).not.toHaveBeenCalled();
    expect(mockFollowUpInvocations).toBeGreaterThanOrEqual(1);
    expect(result.fullResponse).not.toContain("Searching again");
    expect(collectedAnswer(events)).not.toContain("Searching again");
    expect(result.fullResponse).not.toMatch(/after fetching additional sources/i);
    expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_USER_MESSAGE);
  });

  it("retries a leftover promise-and-stop line with no tool call and hides the narration", async () => {
    const leaked = `I'll pull additional Ananda Library material on the Bhagavad Gita for newcomers—quotes from Master and Swamiji plus a short story—so the 90-minute outline is well grounded.${LEFTOVER_PROMISE_AND_STOP}`;
    mockFollowUpContent = LEFTOVER_PROMISE_AND_STOP;
    stubFirstPassTextOnly(leaked, "Write a 90-minute class outline");

    const { result, events } = await runLoop("Write a 90-minute class outline");

    expect(executeRetrievalTool).not.toHaveBeenCalled();
    expect(mockFollowUpInvocations).toBeGreaterThanOrEqual(1);
    expect(result.fullResponse).not.toContain("I will finish a complete");
    expect(collectedAnswer(events)).not.toContain("I will finish a complete");
    expect(result.fullResponse).not.toMatch(/after fetching additional sources/i);
    expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_USER_MESSAGE);
  });

  it("keeps a structured outline when the second forced retry has headings", async () => {
    const leaked = `I'll pull additional Ananda Library material on the Bhagavad Gita for newcomers—quotes from Master and Swamiji plus a short story—so the 90-minute outline is well grounded.${LEFTOVER_PROMISE_AND_STOP}`;
    mockFollowUpContentQueue = [LEFTOVER_PROMISE_AND_STOP, SHORT_STRUCTURED_OUTLINE];
    stubFirstPassTextOnly(leaked, "Write a 90-minute class outline");

    const { result, events } = await runLoop("Write a 90-minute class outline");

    expect(executeRetrievalTool).not.toHaveBeenCalled();
    expect(mockFollowUpInvocations).toBe(2);
    expect(result.fullResponse).toBe(SHORT_STRUCTURED_OUTLINE);
    expect(collectedAnswer(events)).toBe(SHORT_STRUCTURED_OUTLINE);
    expect(result.fullResponse).not.toContain("I will finish a complete");
    expect(result.fullResponse).not.toMatch(/after fetching additional sources/i);
  });

  it("retries a stripped-then-thin run 3 leftover with no tool call and hides the narration", async () => {
    mockFollowUpContent = RUN3_LEFTOVER;
    stubFirstPassTextOnly(RUN3_RAW, "Write a 90-minute class outline");

    const { result, events } = await runLoop("Write a 90-minute class outline");

    expect(executeRetrievalTool).not.toHaveBeenCalled();
    expect(mockFollowUpInvocations).toBeGreaterThanOrEqual(1);
    expect(result.fullResponse).not.toContain("Still light on usable quotes");
    expect(collectedAnswer(events)).not.toContain("Still light on usable quotes");
    expect(result.fullResponse).not.toMatch(/after fetching additional sources/i);
    expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_USER_MESSAGE);
  });

  it("retries a stripped-then-thin run 6 leftover with no tool call and hides the narration", async () => {
    mockFollowUpContent = RUN6_LEFTOVER;
    stubFirstPassTextOnly(RUN6_RAW, "Write a 90-minute class outline");

    const { result, events } = await runLoop("Write a 90-minute class outline");

    expect(executeRetrievalTool).not.toHaveBeenCalled();
    expect(mockFollowUpInvocations).toBeGreaterThanOrEqual(1);
    expect(result.fullResponse).not.toContain("Still thin on usable Gita");
    expect(collectedAnswer(events)).not.toContain("Still thin on usable Gita");
    expect(result.fullResponse).not.toMatch(/after fetching additional sources/i);
    expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_USER_MESSAGE);
  });

  it("replaces a Looking-for leftover after a tool-loop reset (Branch A)", async () => {
    stubFirstPassWithContent(
      LOOKING_RAW,
      '{"query":"class outline quotes","k":8}',
      "Write a 90-minute class outline"
    );
    mockFollowUpContent = LOOKING_LEFTOVER;
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    const { result, events } = await runLoop("Write a 90-minute class outline");

    expect(executeRetrievalTool).toHaveBeenCalled();
    expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
    expect(collectedAnswer(events)).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
    expect(collectedAnswer(events)).not.toContain("Looking for a short verified story");
  });

  it("retries a Looking-for leftover on a first-pass with no tool calls (Branch B)", async () => {
    mockFollowUpContent = LOOKING_LEFTOVER;
    stubFirstPassTextOnly(LOOKING_RAW, "Write a 90-minute class outline");

    const { result, events } = await runLoop("Write a 90-minute class outline");

    expect(executeRetrievalTool).not.toHaveBeenCalled();
    expect(mockFollowUpInvocations).toBeGreaterThanOrEqual(1);
    expect(result.fullResponse).not.toContain("Looking for a short verified story");
    expect(collectedAnswer(events)).not.toContain("Looking for a short verified story");
    expect(result.fullResponse).not.toMatch(/after fetching additional sources/i);
    expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_USER_MESSAGE);
  });

  it("does not claim a source fetch when retrieval tool context is missing", async () => {
    mockFollowUpContent = LOOKING_LEFTOVER;
    stubFirstPassWithContent(
      LOOKING_RAW,
      '{"query":"class outline quotes","k":8}',
      "Write a 90-minute class outline"
    );

    const { result, events } = await runLoop("Write a 90-minute class outline", {
      omitPineconeIndex: true,
    });

    expect(executeRetrievalTool).not.toHaveBeenCalled();
    expect(mockFollowUpInvocations).toBeGreaterThanOrEqual(1);
    expect(result.fullResponse).not.toContain("Looking for a short verified story");
    expect(collectedAnswer(events)).not.toContain("Looking for a short verified story");
    expect(result.fullResponse).not.toMatch(/after fetching additional sources/i);
    expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_USER_MESSAGE);
  });

  it("does not retry a full first-pass answer that ends with would you like me to continue", async () => {
    const unit = ["Sit", "still", "and", "watch", "the", "next", "breath."];
    const words: string[] = [];
    while (words.length < 90) {
      words.push(...unit);
    }
    const answer = `${words.slice(0, 90).join(" ")} Would you like me to continue?`;
    stubFirstPassTextOnly(answer, "Hello");
    const { result, events } = await runLoop("Hello");
    expect(executeRetrievalTool).not.toHaveBeenCalled();
    expect(mockFollowUpInvocations).toBe(0);
    expect(result.fullResponse).toBe(answer);
    expect(collectedAnswer(events)).toBe(answer);
    expect(result.fullResponse).not.toBe(RETRIEVAL_INCOMPLETE_USER_MESSAGE);
    expect(result.fullResponse).not.toMatch(/after fetching additional sources/i);
  });

  it("keeps short first-pass answers that ask the user or teach without a retry fallback", async () => {
    const answers = [
      "I still need a little more detail from you. Which quote do you mean?",
      "I still need to know which quote you mean. Can you share it?",
      "Expanding your love for the teachings each day.",
    ];
    for (const answer of answers) {
      mockFollowUpInvocations = 0;
      stubFirstPassTextOnly(answer, "Hello");
      const { result, events } = await runLoop("Hello");
      expect(executeRetrievalTool).not.toHaveBeenCalled();
      expect(mockFollowUpInvocations).toBe(0);
      expect(result.fullResponse).toBe(answer);
      expect(collectedAnswer(events)).toBe(answer);
      expect(result.fullResponse).not.toMatch(/after fetching additional sources/i);
    }
  });

  it("forces an answer-only retry when a tool-loop follow-up strips to a thin leftover", async () => {
    mockFollowUpContent = RUN3_RAW;
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    const { result, events } = await runLoop();

    expect(executeRetrievalTool).toHaveBeenCalled();
    expect(mockFollowUpInvocations).toBeGreaterThanOrEqual(2);
    expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
    expect(collectedAnswer(events)).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
  });

  it("keeps a 40-word real answer on the normal retrieval path", async () => {
    mockFollowUpContent = FORTY_WORD_REAL_ANSWER;
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    const { result, events } = await runLoop();

    expect(mockFollowUpInvocations).toBe(1);
    expect(collectedAnswer(events)).toBe(FORTY_WORD_REAL_ANSWER);
    expect(result.fullResponse).toBe(FORTY_WORD_REAL_ANSWER);
  });

  it("keeps one-expansion behavior when complete_list is absent", async () => {
    mockFollowUpToolCallArgs = '{"query":"more AY stories","k":8}';
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    await runLoop();

    expect(executeRetrievalTool).toHaveBeenCalledTimes(1);
    expect(executeRetrievalTool).toHaveBeenCalledWith(
      "search_more_sources",
      { query: "Autobiography of a Yogi stories", k: 8 },
      expect.objectContaining({ remainingSourceBudget: MAX_ADDED_RETRIEVAL_SOURCES })
    );
  });

  it("answers from existing sources when the first pass is a TypeScript tool call", async () => {
    const leakedCall = `search_more_sources({
  query: "discipleship vows",
  k: 8
})`;
    const extraDocs = [1, 2, 3].map(
      (index) =>
        new Document({
          pageContent: `Library source ${index} already retrieved for the vows question.`,
          metadata: { title: "Discipleship notes", library: "Ananda Library" },
          id: `text||Ananda Library||pdf||Discipleship||Author||hash1||${index}`,
        })
    );
    mockFirstPassInvoke = jest.fn().mockImplementation(async (_input, options) => {
      const onToken = options?.callbacks?.[0]?.handleLLMNewToken;
      if (typeof onToken === "function") {
        onToken(leakedCall);
      }
      return {
        answer: { content: leakedCall },
        sourceDocuments: [initialDoc, ...extraDocs],
        question: "What are the discipleship vows?",
      };
    });

    const { result, events } = await runLoop("What are the discipleship vows?");

    expect(executeRetrievalTool).not.toHaveBeenCalled();
    expect(events.some((event) => event.status === "retrieving_more_sources")).toBe(true);
    expect(collectedAnswer(events)).toBe(FINAL_ANSWER);
    expect(result.fullResponse).toBe(FINAL_ANSWER);
    expect(collectedAnswer(events)).not.toContain("search_more_sources");
  });

  it("answers from existing sources when the first pass is raw tool-argument JSON", async () => {
    const leakedJson = '{"query": "Was hat Meister ueber Singen gesagt?", "k": 8}';
    mockFirstPassInvoke = jest.fn().mockImplementation(async (_input, options) => {
      const onToken = options?.callbacks?.[0]?.handleLLMNewToken;
      if (typeof onToken === "function") {
        onToken(leakedJson);
      }
      return {
        answer: { content: leakedJson },
        sourceDocuments: [initialDoc],
        question: "Was hat Meister ueber Singen gesagt?",
      };
    });

    const { result, events } = await runLoop("Was hat Meister ueber Singen gesagt?");

    expect(executeRetrievalTool).not.toHaveBeenCalled();
    expect(collectedAnswer(events)).toBe(FINAL_ANSWER);
    expect(result.fullResponse).toBe(FINAL_ANSWER);
    expect(collectedAnswer(events)).not.toContain('"query"');
  });

  it("holds a delayed follow-up answer until the retrieval stream ends", async () => {
    const words = FORTY_WORD_REAL_ANSWER.split(/(\s+)/).filter((part) => part.length > 0);
    mockFollowUpChunks = words;
    mockFollowUpChunkDelayMs = 8;
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    let sawRetrievalStatus = false;
    let firstAnswerTokenWhileStreamOpen = false;
    const { result, events } = await runLoop(undefined, {
      onEvent: (event) => {
        if (event.status === "retrieving_more_sources") {
          sawRetrievalStatus = true;
          return;
        }
        if (sawRetrievalStatus && event.token && !firstAnswerTokenWhileStreamOpen) {
          firstAnswerTokenWhileStreamOpen = mockFollowUpStreamDone === false;
        }
      },
    });

    expect(firstAnswerTokenWhileStreamOpen).toBe(false);
    expect(collectedAnswer(events)).toBe(FORTY_WORD_REAL_ANSWER);
    expect(result.fullResponse).toBe(FORTY_WORD_REAL_ANSWER);
  });

  it("replaces a leaked recovery tool call with the fallback note", async () => {
    mockFollowUpContent = 'search_more_sources({ query: "discipleship vows", k: 8 })';
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    const { result, events } = await runLoop();
    const tokensAfterLastStatus = collectedAnswer(events);

    expect(tokensAfterLastStatus).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
    expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
    expect(tokensAfterLastStatus).not.toContain("search_more_sources");
    expect(streamEventsWithSnippet(events, "search_more_sources")).toHaveLength(0);
  });

  it("holds a fenced JSON retrieval payload until the incomplete check", async () => {
    mockFollowUpContent = `\`\`\`json
{"name": "search_more_sources", "parameters": {"query": "Was hat Meister gesagt?", "k": 8}}
\`\`\``;
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    const { result, events } = await runLoop();

    expect(streamEventsWithSnippet(events, "search_more_sources")).toHaveLength(0);
    expect(streamEventsWithSnippet(events, "```")).toHaveLength(0);
    expect(collectedAnswer(events)).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
    expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
  });

  it("holds a tool_call tag until the incomplete check", async () => {
    mockFollowUpContent = '<tool_call>\nsearch_more_sources({ query: "Was hat Meister gesagt?", k: 8 })\n</tool_call>';
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    const { result, events } = await runLoop();

    expect(streamEventsWithSnippet(events, "<tool_call>")).toHaveLength(0);
    expect(streamEventsWithSnippet(events, "search_more_sources")).toHaveLength(0);
    expect(collectedAnswer(events)).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
    expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
  });

  it("holds a search_more_sources tag until the incomplete check", async () => {
    mockFollowUpContent = '<search_more_sources query="Was hat Meister gesagt?" k="8"></search_more_sources>';
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    const { result, events } = await runLoop();

    expect(streamEventsWithSnippet(events, "<search_more_sources")).toHaveLength(0);
    expect(streamEventsWithSnippet(events, "search_more_sources")).toHaveLength(0);
    expect(collectedAnswer(events)).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
    expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
  });

  it("holds narration followed by a tool call until the incomplete check", async () => {
    mockFollowUpContent =
      'I need more sources before I can finish this answer.\nsearch_more_sources({ query: "Was hat Meister gesagt?", k: 8 })';
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    const { result, events } = await runLoop();

    expect(streamEventsWithSnippet(events, "search_more_sources")).toHaveLength(0);
    expect(collectedAnswer(events)).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
    expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
  });

  it("holds a late retrieval tool call after more than 80 characters until the incomplete check", async () => {
    mockFollowUpChunks = [
      FORTY_WORD_REAL_ANSWER,
      '\nsearch_more_sources({ query: "Was hat Meister gesagt?", k: 8 })',
    ];
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    const { result, events } = await runLoop();

    expect(FORTY_WORD_REAL_ANSWER.length).toBeGreaterThan(80);
    expect(streamEventsWithSnippet(events, "search_more_sources")).toHaveLength(0);
    expect(collectedAnswer(events)).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
    expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
  });

  it("sends no text when a follow-up reply has text and a new retrieval call", async () => {
    const mixedText = "Here is a draft outline from the sources.";
    mockFollowUpToolCallText = mixedText;
    mockFollowUpToolCallArgs = '{"query":"Was hat Meister gesagt?","k":8}';
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    const { result, events } = await runLoop();

    expect(streamEventsWithSnippet(events, mixedText)).toHaveLength(0);
    expect(streamEventsWithSnippet(events, "search_more_sources")).toHaveLength(0);
    expect(collectedAnswer(events)).toBe(FINAL_ANSWER);
    expect(result.fullResponse).toBe(FINAL_ANSWER);
    expect(executeRetrievalTool).toHaveBeenCalledTimes(1);
  });

  function followUpJoin(events: StreamingResponseData[]): { text: string; prefixes: string[] } {
    let text = "";
    let followUpStarted = false;
    const prefixes: string[] = [];
    for (const event of events) {
      if (event.status === "retrieving_more_sources") {
        followUpStarted = true;
        text = event.token ?? "";
        continue;
      }
      if (!followUpStarted) {
        continue;
      }
      if (event.replace === true) {
        text = event.token ?? "";
      } else if (event.token) {
        text += event.token;
      }
      prefixes.push(text);
    }
    return { text, prefixes };
  }

  function assertZ1Z2(events: StreamingResponseData[], saved: string) {
    let followUpStarted = false;
    let followUpTokenSent = false;
    for (const event of events) {
      if (typeof event.token === "string") {
        expect(event.token).not.toMatch(/search_more_sources|get_adjacent_chunks|<tool_call|<function_call|<parameter/);
      }
      if (event.status === "retrieving_more_sources") {
        followUpStarted = true;
        expect(followUpTokenSent).toBe(false);
        continue;
      }
      if (!followUpStarted) {
        continue;
      }
      if (event.replace === true) {
        expect(followUpTokenSent).toBe(false);
      }
      if (event.status && event.token && followUpTokenSent) {
        throw new Error("status+token frame after the first follow-up token");
      }
      if (event.token) {
        followUpTokenSent = true;
      }
    }
    const join = followUpJoin(events);
    expect(join.text).toBe(saved);
    for (const prefix of join.prefixes) {
      expect(saved.startsWith(prefix) || prefix === "").toBe(true);
    }
  }

  describe("streamFollowUp flag-on twins of PR #348 holds", () => {
    it("flag-on: holds a delayed follow-up answer until the retrieval stream ends", async () => {
      const words = FORTY_WORD_REAL_ANSWER.split(/(\s+)/).filter((part) => part.length > 0);
      mockFollowUpChunks = words;
      mockFollowUpChunkDelayMs = 8;
      (executeRetrievalTool as jest.Mock).mockResolvedValue({
        ok: true,
        documents: [fetchedDoc],
        content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
      });

      let sawRetrievalStatus = false;
      let firstAnswerTokenWhileStreamOpen = false;
      const { result, events } = await runLoop(undefined, {
        streamFollowUp: true,
        onEvent: (event) => {
          if (event.status === "retrieving_more_sources") {
            sawRetrievalStatus = true;
            return;
          }
          if (sawRetrievalStatus && event.token && !firstAnswerTokenWhileStreamOpen) {
            firstAnswerTokenWhileStreamOpen = mockFollowUpStreamDone === false;
          }
        },
      });

      expect(firstAnswerTokenWhileStreamOpen).toBe(false);
      expect(collectedAnswer(events)).toBe(FORTY_WORD_REAL_ANSWER);
      expect(result.fullResponse).toBe(FORTY_WORD_REAL_ANSWER);
      assertZ1Z2(events, result.fullResponse);
    });

    it("flag-on: holds a fenced JSON retrieval payload until the incomplete check", async () => {
      mockFollowUpContent = `\`\`\`json
{"name": "search_more_sources", "parameters": {"query": "Was hat Meister gesagt?", "k": 8}}
\`\`\``;
      (executeRetrievalTool as jest.Mock).mockResolvedValue({
        ok: true,
        documents: [fetchedDoc],
        content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
      });

      const { result, events } = await runLoop(undefined, { streamFollowUp: true });

      expect(streamEventsWithSnippet(events, "search_more_sources")).toHaveLength(0);
      expect(streamEventsWithSnippet(events, "```")).toHaveLength(0);
      expect(collectedAnswer(events)).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
      expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
      assertZ1Z2(events, result.fullResponse);
    });

    it("flag-on: holds a tool_call tag until the incomplete check", async () => {
      mockFollowUpContent =
        '<tool_call>\nsearch_more_sources({ query: "Was hat Meister gesagt?", k: 8 })\n</tool_call>';
      (executeRetrievalTool as jest.Mock).mockResolvedValue({
        ok: true,
        documents: [fetchedDoc],
        content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
      });

      const { result, events } = await runLoop(undefined, { streamFollowUp: true });

      expect(streamEventsWithSnippet(events, "<tool_call>")).toHaveLength(0);
      expect(streamEventsWithSnippet(events, "search_more_sources")).toHaveLength(0);
      expect(collectedAnswer(events)).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
      expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
      assertZ1Z2(events, result.fullResponse);
    });

    it("flag-on: holds a search_more_sources tag until the incomplete check", async () => {
      mockFollowUpContent = '<search_more_sources query="Was hat Meister gesagt?" k="8"></search_more_sources>';
      (executeRetrievalTool as jest.Mock).mockResolvedValue({
        ok: true,
        documents: [fetchedDoc],
        content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
      });

      const { result, events } = await runLoop(undefined, { streamFollowUp: true });

      expect(streamEventsWithSnippet(events, "<search_more_sources")).toHaveLength(0);
      expect(streamEventsWithSnippet(events, "search_more_sources")).toHaveLength(0);
      expect(collectedAnswer(events)).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
      expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
      assertZ1Z2(events, result.fullResponse);
    });

    it("flag-on: holds narration followed by a tool call until the incomplete check", async () => {
      mockFollowUpContent =
        'I need more sources before I can finish this answer.\nsearch_more_sources({ query: "Was hat Meister gesagt?", k: 8 })';
      (executeRetrievalTool as jest.Mock).mockResolvedValue({
        ok: true,
        documents: [fetchedDoc],
        content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
      });

      const { result, events } = await runLoop(undefined, { streamFollowUp: true });

      expect(streamEventsWithSnippet(events, "search_more_sources")).toHaveLength(0);
      expect(collectedAnswer(events)).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
      expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
      assertZ1Z2(events, result.fullResponse);
    });

    it("flag-on: holds a late retrieval tool call after more than 80 characters until the incomplete check", async () => {
      mockFollowUpChunks = [
        FORTY_WORD_REAL_ANSWER,
        '\nsearch_more_sources({ query: "Was hat Meister gesagt?", k: 8 })',
      ];
      (executeRetrievalTool as jest.Mock).mockResolvedValue({
        ok: true,
        documents: [fetchedDoc],
        content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
      });

      const { result, events } = await runLoop(undefined, { streamFollowUp: true });

      expect(FORTY_WORD_REAL_ANSWER.length).toBeGreaterThan(80);
      expect(streamEventsWithSnippet(events, "search_more_sources")).toHaveLength(0);
      expect(collectedAnswer(events)).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
      expect(result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
      assertZ1Z2(events, result.fullResponse);
    });

    it("flag-on: sends no text when a follow-up reply has text and a new retrieval call", async () => {
      const mixedText = "Here is a draft outline from the sources.";
      mockFollowUpToolCallText = mixedText;
      mockFollowUpToolCallArgs = '{"query":"Was hat Meister gesagt?","k":8}';
      (executeRetrievalTool as jest.Mock).mockResolvedValue({
        ok: true,
        documents: [fetchedDoc],
        content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
      });

      const { result, events } = await runLoop(undefined, { streamFollowUp: true });

      expect(streamEventsWithSnippet(events, mixedText)).toHaveLength(0);
      expect(streamEventsWithSnippet(events, "search_more_sources")).toHaveLength(0);
      expect(collectedAnswer(events)).toBe(FINAL_ANSWER);
      expect(result.fullResponse).toBe(FINAL_ANSWER);
      expect(executeRetrievalTool).toHaveBeenCalledTimes(1);
      assertZ1Z2(events, result.fullResponse);
    });
  });

  describe("retrieval tool call performance logging", () => {
    it("writes empty retrievalToolCalls when the run has 0 tool calls", async () => {
      stubFirstPassTextOnly(HEADED_REAL_ANSWER, "What is daily attunement?");
      const timingMetrics: Record<string, unknown> = {};

      const { result } = await runLoop("What is daily attunement?", { timingMetrics });

      expect(executeRetrievalTool).not.toHaveBeenCalled();
      expect(result.fullResponse).toBe(HEADED_REAL_ANSWER);
      expect(timingMetrics.retrievalToolCalls).toEqual([]);
      expect(timingMetrics.firstRetrievalSourceIds).toEqual([initialDoc.id]);
      expect(timingMetrics.firstRetrievalSourceCount).toBe(1);
    });

    it("writes one retrieval tool call with queryLength, added ids, count, and duration", async () => {
      const toolQuery = "Autobiography of a Yogi stories";
      (executeRetrievalTool as jest.Mock).mockResolvedValue({
        ok: true,
        documents: [fetchedDoc],
        content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
      });
      const timingMetrics: Record<string, unknown> = {};

      const { result } = await runLoop(undefined, { timingMetrics });
      const calls = timingMetrics.retrievalToolCalls as RetrievalToolCallLog[];

      expect(result.fullResponse).toBe(FINAL_ANSWER);
      expect(calls).toHaveLength(1);
      expect(calls[0].toolName).toBe("search_more_sources");
      expect(calls[0].args).toEqual({ queryLength: toolQuery.length, k: 8 });
      expect(calls[0].args).not.toHaveProperty("query");
      expect(JSON.stringify(calls[0])).not.toContain(toolQuery);
      expect(calls[0].addedDocIds).toEqual([fetchedDoc.id]);
      expect(calls[0].addedSourceCount).toBe(1);
      expect(typeof calls[0].durationMs).toBe("number");
      expect(calls[0].durationMs).toBeGreaterThanOrEqual(0);
      expect(JSON.stringify(calls[0])).not.toContain(fetchedDoc.pageContent);
      expect(timingMetrics.firstRetrievalSourceIds).toEqual([initialDoc.id]);
      expect(timingMetrics.firstRetrievalSourceCount).toBe(1);
    });

    it("caps retrievalToolCalls when the run has more calls than the cap", async () => {
      mockFirstPassInvoke = jest.fn().mockImplementation(async (_input, options) => {
        const onToken = options?.callbacks?.[0]?.handleLLMNewToken;
        if (typeof onToken === "function") {
          onToken(STATUS_LINE);
        }
        return {
          answer: {
            content: STATUS_LINE,
            tool_call_chunks: Array.from({ length: MAX_RETRIEVAL_TOOL_CALL_LOGS + 2 }, (_, index) => ({
              id: `call_search_more_${index}`,
              name: "search_more_sources",
              args: `{"query":"q-${index}","k":4}`,
              index,
            })),
          },
          sourceDocuments: [initialDoc],
          question: "Give me some stories from Autobiography of a Yogi",
        };
      });
      (executeRetrievalTool as jest.Mock).mockImplementation(async (_name, args) => ({
        ok: true,
        documents: [
          new Document({
            pageContent: "extra passage",
            metadata: { title: "Test" },
            id: `chunk-added-${String(args.query)}`,
          }),
        ],
        content: { message: "Retrieved 1 additional source(s)." },
      }));
      const timingMetrics: Record<string, unknown> = {};

      const { result } = await runLoop(undefined, { timingMetrics });
      const calls = timingMetrics.retrievalToolCalls as RetrievalToolCallLog[];

      expect(executeRetrievalTool).toHaveBeenCalledTimes(MAX_RETRIEVAL_TOOL_CALL_LOGS + 2);
      expect(result.fullResponse).toBe(FINAL_ANSWER);
      expect(calls).toHaveLength(MAX_RETRIEVAL_TOOL_CALL_LOGS);
      expect(calls.map((call) => call.args.queryLength)).toEqual(
        Array.from({ length: MAX_RETRIEVAL_TOOL_CALL_LOGS }, (_, index) => `q-${index}`.length)
      );
      expect(JSON.stringify(calls)).not.toContain('"query":');
    });

    it("still returns the answer when retrieval tool call logging throws", async () => {
      (executeRetrievalTool as jest.Mock).mockResolvedValue({
        ok: true,
        documents: [fetchedDoc],
        content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
      });
      const timingMetrics: Record<string, unknown> = {};
      Object.defineProperty(timingMetrics, "retrievalToolCalls", {
        configurable: true,
        get() {
          throw new Error("log failed");
        },
        set() {
          throw new Error("log failed");
        },
      });

      const { result } = await runLoop(undefined, { timingMetrics });

      expect(executeRetrievalTool).toHaveBeenCalled();
      expect(result.fullResponse).toBe(FINAL_ANSWER);
      expect(console.warn).toHaveBeenCalled();
    });
  });

  describe("list completeness note", () => {
    const LIST_QUESTION = "List all of the author's books.";
    const THREE_ITEM_LIST = `- Autobiography of a Yogi
- The New Path
- The Essence of Self-Realization`;
    const NOTE_CONFIG = {
      enabled: true as const,
      catalogUrl: "https://catalog.example.com/books/",
      noteText: "This list can be incomplete. See the full catalog: [Books]({catalogUrl}).",
    };
    const RENDERED_NOTE =
      "This list can be incomplete. See the full catalog: [Books](https://catalog.example.com/books/).";

    it("appends the note once after a streamed 3-item list", async () => {
      stubFirstPassTextOnly(THREE_ITEM_LIST, LIST_QUESTION);
      mockFollowUpContent = THREE_ITEM_LIST;
      const { result, events } = await runLoop(LIST_QUESTION, {
        streamFollowUp: true,
        listCompletenessNote: NOTE_CONFIG,
      });
      expect(collectedAnswer(events)).toBe(`${THREE_ITEM_LIST}\n\n${RENDERED_NOTE}`);
      expect(result.fullResponse).toBe(`${THREE_ITEM_LIST}\n\n${RENDERED_NOTE}`);
      expect(result.fullResponse.split(RENDERED_NOTE)).toHaveLength(2);
    });

    it("does not add the note after a tool round when config is off", async () => {
      stubFirstPass('{"query":"author books","k":8}', LIST_QUESTION);
      mockFollowUpContent = THREE_ITEM_LIST;
      (executeRetrievalTool as jest.Mock).mockResolvedValue({
        ok: true,
        documents: [fetchedDoc],
        content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
      });
      const { result, events } = await runLoop(LIST_QUESTION, { streamFollowUp: true });
      expect(executeRetrievalTool).toHaveBeenCalled();
      expect(collectedAnswer(events)).toBe(THREE_ITEM_LIST);
      expect(result.fullResponse).toBe(THREE_ITEM_LIST);
      expect(result.fullResponse).not.toContain(RENDERED_NOTE);
    });
  });
});
