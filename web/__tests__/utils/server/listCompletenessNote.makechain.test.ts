/** @jest-environment node */

import fs from "fs";
import path from "path";

const LIST_QUESTION = "List all of Yogananda's books.";
const NORMAL_QUESTION = "How do I keep a steady home practice?";
const ANSWER = `# Books
Here are several titles from the library, including a memoir, a commentary, and a short practice guide.`;
const CATALOG_URL = "https://catalog.example.com/books/";
const NOTE_TEXT = "This list may not be complete. See the full catalog: [Books]({catalogUrl}).";
const RENDERED_NOTE = `This list may not be complete. See the full catalog: [Books](${CATALOG_URL}).`;
const STATUS_LINE = "Fetching more of the Brindaban account and other AY story passages.";

let mockFirstPassInvoke: jest.Mock;
let mockFollowUpChunks: string[] = [ANSWER];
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
import { setupAndExecuteLanguageModelChain } from "@/utils/server/makechain";
import { executeRetrievalTool } from "@/utils/server/tools/retrievalTools";
import type { ListCompletenessNoteConfig, SiteConfig } from "@/types/siteConfig";
import type { StreamingResponseData } from "@/types/StreamingResponseData";

const initialDoc = new Document({
  pageContent: "A memoir and several commentaries sit in the library catalog.",
  metadata: { title: "Library catalog", library: "Test Library" },
  id: "text||Test Library||pdf||Catalog||hash1||0",
});

const fetchedDoc = new Document({
  pageContent: "Another title from the same author is in the catalog.",
  metadata: { title: "Library catalog", library: "Test Library" },
  id: "text||Test Library||pdf||Catalog||hash1||1",
});

function collectedAnswer(events: StreamingResponseData[]): string {
  let text = "";
  for (const event of events) {
    if (event.status === "retrieving_more_sources") {
      text = "";
    }
    if (event.replace === true) {
      text = event.token ?? "";
    } else if (event.token) {
      text += event.token;
    }
  }
  return text;
}

function testSiteConfig(options: {
  enableRetrievalTools?: boolean;
  listCompletenessNote?: ListCompletenessNoteConfig;
}): SiteConfig {
  return {
    siteId: "test-site",
    name: "Test",
    modelName: "grok-4.5",
    temperature: 0.3,
    enableRetrievalTools: options.enableRetrievalTools === true,
    enableGeoAwareness: false,
    includedLibraries: ["Test Library"],
    collectionConfig: { whole_library: "Whole library" },
    listCompletenessNote: options.listCompletenessNote,
  } as SiteConfig;
}

const ENABLED_NOTE: ListCompletenessNoteConfig = {
  enabled: true,
  catalogUrl: CATALOG_URL,
  noteText: NOTE_TEXT,
};

async function runChain(options: {
  question: string;
  enableRetrievalTools?: boolean;
  listCompletenessNote?: ListCompletenessNoteConfig;
  streamFollowUp?: boolean;
}) {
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
    options.question,
    [],
    sendData,
    4,
    undefined,
    testSiteConfig({
      enableRetrievalTools: options.enableRetrievalTools,
      listCompletenessNote: options.listCompletenessNote,
    }),
    Date.now(),
    true,
    undefined,
    {},
    "grok-4.5",
    undefined,
    "whole_library",
    undefined,
    200,
    "list-note-stream-test",
    options.streamFollowUp === true ? { streamFollowUp: true } : undefined
  );

  return { result, events };
}

describe("makechain list completeness note", () => {
  const previousSiteId = process.env.SITE_ID;

  function stubFirstPassChunks(chunks: string[], question: string) {
    mockFirstPassInvoke = jest.fn().mockImplementation(async (_input, invokeOptions) => {
      const onToken = invokeOptions?.callbacks?.[0]?.handleLLMNewToken;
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
    mockFirstPassInvoke = jest.fn().mockImplementation(async (_input, invokeOptions) => {
      const onToken = invokeOptions?.callbacks?.[0]?.handleLLMNewToken;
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
              args: '{"query":"author books catalog","k":8}',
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
    process.env.SITE_ID = "test-site";
    mockSuggestionInvoke.mockClear();
    mockFollowUpChunks = [ANSWER];
    stubFirstPassChunks([ANSWER], LIST_QUESTION);
    (executeRetrievalTool as jest.Mock).mockReset();
  });

  afterEach(() => {
    process.env.SITE_ID = previousSiteId;
  });

  it("appends the note to the stream and the saved answer once when streamFollowUp is true", async () => {
    const { result, events } = await runChain({
      question: LIST_QUESTION,
      listCompletenessNote: ENABLED_NOTE,
      streamFollowUp: true,
    });
    const streamed = collectedAnswer(events);
    const expected = `${ANSWER}\n\n${RENDERED_NOTE}`;

    expect(streamed).toBe(expected);
    expect(result.fullResponse).toBe(expected);
    expect(result.fullResponse.split(RENDERED_NOTE)).toHaveLength(2);
    expect(events.filter((event) => event.done === true)).toHaveLength(1);
  });

  it("does not add the note when config is off", async () => {
    const { result, events } = await runChain({
      question: LIST_QUESTION,
      streamFollowUp: true,
    });
    expect(collectedAnswer(events)).toBe(ANSWER);
    expect(result.fullResponse).toBe(ANSWER);
    expect(result.fullResponse).not.toContain(RENDERED_NOTE);
  });

  it("does not add the note when the answer already has the catalog URL", async () => {
    const answerWithUrl = `${ANSWER}\nSee ${CATALOG_URL}`;
    stubFirstPassChunks([answerWithUrl], LIST_QUESTION);
    const { result, events } = await runChain({
      question: LIST_QUESTION,
      listCompletenessNote: ENABLED_NOTE,
      streamFollowUp: true,
    });
    expect(collectedAnswer(events)).toBe(answerWithUrl);
    expect(result.fullResponse).toBe(answerWithUrl);
    expect(result.fullResponse.split(CATALOG_URL)).toHaveLength(2);
  });

  it("does not add the note for a normal question", async () => {
    stubFirstPassChunks([ANSWER], NORMAL_QUESTION);
    const { result, events } = await runChain({
      question: NORMAL_QUESTION,
      listCompletenessNote: ENABLED_NOTE,
      streamFollowUp: true,
    });
    expect(collectedAnswer(events)).toBe(ANSWER);
    expect(result.fullResponse).toBe(ANSWER);
  });

  it("leaves tool-round answers unchanged on a site with the note off", async () => {
    stubFirstPassToolCall(LIST_QUESTION);
    mockFollowUpChunks = [ANSWER];
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    const { result, events } = await runChain({
      question: LIST_QUESTION,
      enableRetrievalTools: true,
      streamFollowUp: true,
    });

    expect(executeRetrievalTool).toHaveBeenCalled();
    expect(events.some((event) => event.status === "retrieving_more_sources")).toBe(true);
    expect(collectedAnswer(events)).toBe(ANSWER);
    expect(result.fullResponse).toBe(ANSWER);
    expect(result.fullResponse).not.toContain(RENDERED_NOTE);
  });

  it("appends the note after a tool round when the note is on", async () => {
    stubFirstPassToolCall(LIST_QUESTION);
    mockFollowUpChunks = [ANSWER];
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });

    const { result, events } = await runChain({
      question: LIST_QUESTION,
      enableRetrievalTools: true,
      listCompletenessNote: ENABLED_NOTE,
      streamFollowUp: true,
    });
    const expected = `${ANSWER}\n\n${RENDERED_NOTE}`;

    expect(executeRetrievalTool).toHaveBeenCalled();
    expect(collectedAnswer(events)).toBe(expected);
    expect(result.fullResponse).toBe(expected);
  });

  it("wires the helper into makechain after the model text is complete", () => {
    const source = fs.readFileSync(path.resolve(__dirname, "../../../src/utils/server/makechain.ts"), "utf8");
    expect(source).toContain("resolveListCompletenessNoteParagraph");
    expect(source).toContain("emitVisibleAnswerToken(listNote)");
    expect(source.indexOf("const listNote = resolveListCompletenessNoteParagraph")).toBeLessThan(
      source.indexOf("sendData({ done: true, timing: finalTiming })")
    );
  });
});
