/** @jest-environment node */

import fs from "fs";
import path from "path";
import { consumeHedgedStream } from "@/utils/server/firstTokenHedge";
import {
  FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT,
  FOLLOW_UP_STREAM_PREFIX_WORD_COUNT,
  FollowUpStreamGate,
  containsConfirmedToolShapedText,
  countFollowUpWords,
  namesFromToolDefinitions,
} from "@/utils/server/followUpStreamGate";
import { TOOL_DEFINITIONS } from "@/utils/server/tools";
import { TECHNIQUE_REFUSAL_MARKER, TECHNIQUE_REFUSAL_SITE_ID } from "@/utils/server/techniqueRefusal";

const STATUS_LINE = "Fetching more of the Brindaban account and other AY story passages.";
const FINAL_ANSWER = `# Stories
Here are three stories from a practice journal, including the quiet sit and the morning walk.`;

function teachingWords(count: number): string {
  const unit = [
    "Daily",
    "practice",
    "is",
    "a",
    "quiet",
    "path",
    "that",
    "taught",
    "students",
    "to",
    "sit",
    "with",
    "a",
    "calm",
    "breath",
    "because",
    "the",
    "lesson",
    "means",
    "steady",
    "effort",
  ];
  const words: string[] = [];
  while (words.length < count) {
    words.push(...unit);
  }
  return words.slice(0, count).join(" ");
}

function headedAnswer(wordCount: number): string {
  const heading = "# Practice";
  const headingWords = countFollowUpWords(heading);
  return `${heading}\n${teachingWords(Math.max(0, wordCount - headingWords))}`;
}

const CLEAN_LONG_ANSWER = headedAnswer(90);
const LEADING_NARRATION_ANSWER = `I'll pull stronger teaching passages and a short story. ${headedAnswer(90)}`;
const SHORT_UNDER_80 = headedAnswer(40);
const THIN_UNDER_60 = teachingWords(50);
const NARRATION_ONLY = "I'll pull stronger sources for this question.";
const ATTRIBUTION_ANSWER = `${headedAnswer(90)}\n— "The Quiet Path" with a guest host, 1/12/2011\n`;
const HARMLESS_FENCE_ANSWER = `${headedAnswer(90)}\n\`\`\`\nconsole.log(1);\n\`\`\`\n`;
const LATE_TOOL_ANSWER = `${headedAnswer(90)}\nsearch_more_sources({ query: "more practice notes", k: 8 })`;
const REFUSAL_ANSWER = `${headedAnswer(90)}\n${TECHNIQUE_REFUSAL_MARKER}`;
const LEAK_FENCED_JSON = `\`\`\`json
{"name": "search_more_sources", "parameters": {"query": "practice notes", "k": 8}}
\`\`\``;
const LEAK_TOOL_CALL = '<tool_call>\nsearch_more_sources({ query: "practice notes", k: 8 })\n</tool_call>';
const LEAK_SEARCH_TAG = '<search_more_sources query="practice notes" k="8"></search_more_sources>';
const LEAK_FUNCTION_CALL = '<function_call name="search_more_sources"></function_call>';
const LEAK_PARAMETER = '<parameter name="query">practice notes</parameter>';
const LEAK_TS_CALL = 'search_more_sources({ query: "practice notes", k: 8 })';
const LEAK_ADJACENT = 'get_adjacent_chunks({ source_id: "abc", before: 1, after: 1 })';
const LEAK_JSON_NAME = '{"name": "search_more_sources", "parameters": {"query": "practice notes", "k": 8}}';

type Fixture = {
  name: string;
  text: string;
  lateTool?: boolean;
  lateFence?: boolean;
  empty?: boolean;
  errorAfterGate?: boolean;
  siteId?: string;
};

const FIXTURES: Fixture[] = [
  { name: "clean long answer", text: CLEAN_LONG_ANSWER },
  { name: "leading narration", text: LEADING_NARRATION_ANSWER },
  { name: "short answer under 80 words", text: SHORT_UNDER_80 },
  { name: "thin answer under 60 words", text: THIN_UNDER_60 },
  { name: "narration-only reply", text: NARRATION_ONLY },
  { name: "leak fenced json", text: LEAK_FENCED_JSON },
  { name: "leak tool_call tag", text: LEAK_TOOL_CALL },
  { name: "leak search_more_sources tag", text: LEAK_SEARCH_TAG },
  { name: "leak function_call tag", text: LEAK_FUNCTION_CALL },
  { name: "leak parameter tag", text: LEAK_PARAMETER },
  { name: "leak typescript call", text: LEAK_TS_CALL },
  { name: "leak adjacent call", text: LEAK_ADJACENT },
  { name: "leak json name", text: LEAK_JSON_NAME },
  { name: "attribution line with quoted work name", text: ATTRIBUTION_ANSWER },
  { name: "technique-refusal marker", text: REFUSAL_ANSWER, siteId: TECHNIQUE_REFUSAL_SITE_ID },
  { name: "harmless code fence", text: HARMLESS_FENCE_ANSWER, lateFence: true },
  { name: "empty stream", text: "", empty: true },
  { name: "stream error after the gate", text: CLEAN_LONG_ANSWER, errorAfterGate: true },
  { name: "late tool text after 80 words", text: LATE_TOOL_ANSWER, lateTool: true },
];

let mockFollowUpContent = FINAL_ANSWER;
let mockFollowUpChunks: string[] | null = null;
let mockFollowUpChunkDelayMs = 0;
let mockFollowUpStreamDone = false;
let mockFollowUpThrowAfterIndex = -1;
let mockFollowUpAbortAfterIndex = -1;
let mockFollowUpFailOnInvocation = 0;
let mockFirstPassInvoke: jest.Mock;
let mockFollowUpToolCallArgs: string | null = null;
let mockFollowUpToolCallText = "Fetching a complete list source.";
let mockFollowUpInvocations = 0;
let mockFollowUpStreamStarted = false;
let mockFollowUpInvokeAfterStream = 0;
let mockFollowUpToolCallAfterChunks = false;
type FollowUpStreamPlan = { content: string; chunks?: string[] };
let mockFollowUpStreamPlan: FollowUpStreamPlan[] = [];
let mockLastStreamContent = "";

function mockTakeFollowUpStreamPlan(): { content: string; chunks: string[] | undefined } {
  if (mockFollowUpStreamPlan.length > 0) {
    const plan = mockFollowUpStreamPlan.shift() as FollowUpStreamPlan;
    return { content: plan.content, chunks: plan.chunks };
  }
  return { content: mockFollowUpContent, chunks: mockFollowUpChunks ?? undefined };
}

function mockChatOpenAIStream(content: string, chunksOverride?: string[]) {
  const chunks =
    chunksOverride && chunksOverride.length > 0
      ? chunksOverride
      : mockFollowUpChunks && mockFollowUpChunks.length > 0
        ? mockFollowUpChunks
        : [content];
  let index = 0;
  let sentFollowUpToolCall = false;
  mockFollowUpStreamDone = false;
  return {
    [Symbol.asyncIterator]() {
      return this;
    },
    async next() {
      const failThisStream =
        mockFollowUpFailOnInvocation === 0 || mockFollowUpInvocations === mockFollowUpFailOnInvocation;
      if (failThisStream && mockFollowUpThrowAfterIndex >= 0 && index === mockFollowUpThrowAfterIndex) {
        throw new Error("synthetic follow-up stream error");
      }
      if (failThisStream && mockFollowUpAbortAfterIndex >= 0 && index === mockFollowUpAbortAfterIndex) {
        const abortError = new Error("aborted");
        abortError.name = "AbortError";
        throw abortError;
      }
      if (index < chunks.length) {
        if (index > 0 && mockFollowUpChunkDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, mockFollowUpChunkDelayMs));
        }
        const value = { content: chunks[index] };
        index += 1;
        return { value, done: false };
      }
      if (mockFollowUpToolCallAfterChunks && !sentFollowUpToolCall) {
        sentFollowUpToolCall = true;
        return {
          value: {
            content: "",
            tool_call_chunks: [
              {
                id: "call_search_more_after_release",
                name: "search_more_sources",
                args: '{"query":"more practice notes","k":8}',
                index: 0,
              },
            ],
          },
          done: false,
        };
      }
      mockFollowUpStreamDone = true;
      return { done: true, value: undefined };
    },
  };
}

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

jest.mock("@langchain/openai", () => ({
  ChatOpenAI: jest.fn().mockImplementation(() => ({
    invoke: jest.fn().mockResolvedValue({ content: "[]" }),
    stream: jest.fn().mockImplementation(() => mockChatOpenAIStream(mockFollowUpContent)),
    bind: jest.fn().mockReturnThis(),
  })),
}));

jest.mock("@/utils/server/llmProvider", () => ({
  getChatModel: jest.fn().mockImplementation(() => ({
    invoke: jest.fn().mockImplementation(() => {
      if (mockFollowUpStreamStarted) {
        mockFollowUpInvokeAfterStream += 1;
      }
      return Promise.resolve({ content: mockLastStreamContent || mockFollowUpContent });
    }),
    stream: jest.fn().mockImplementation(() => {
      mockFollowUpStreamStarted = true;
      mockFollowUpInvocations += 1;
      if (mockFollowUpToolCallArgs && mockFollowUpInvocations === 1) {
        return mockFollowUpToolCallStream(mockFollowUpToolCallArgs);
      }
      const plan = mockTakeFollowUpStreamPlan();
      mockLastStreamContent = plan.content;
      return mockChatOpenAIStream(plan.content, plan.chunks);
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
  executeRetrievalTool,
  RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE,
  RETRIEVAL_TOOL_DEFINITIONS,
} from "@/utils/server/tools/retrievalTools";
import type { SiteConfig } from "@/types/siteConfig";
import type { StreamingResponseData } from "@/types/StreamingResponseData";

const initialDoc = new Document({
  pageContent: "A student sat in silence at dawn.",
  metadata: { title: "Practice notes", library: "Ananda Library" },
  id: "text||Ananda Library||pdf||Practice||Author||hash1||0",
});

const fetchedDoc = new Document({
  pageContent: "The next note describes a morning walk.",
  metadata: { title: "Practice notes", library: "Ananda Library" },
  id: "text||Ananda Library||pdf||Practice||Author||hash1||1",
});

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const WIDE_QUOTE = `["'\u201C\u201D\u2018\u2019]`;
const WIDE_TOOL_SHAPE = new RegExp(
  [
    "<[^\\s\\d]",
    "`{3,}",
    "~{3,}",
    `\\{\\s*${WIDE_QUOTE}`,
    `${WIDE_QUOTE}[A-Za-z_]\\w*${WIDE_QUOTE}\\s*:`,
    ...namesFromToolDefinitions([...RETRIEVAL_TOOL_DEFINITIONS, ...TOOL_DEFINITIONS]).map(escapeRegExp),
  ].join("|")
);

const HAWK_JSON_SPLIT = ['{"', "name", '":', ' "', "search", "_more", "_sources"];

function splitBySize(text: string, size: number): string[] {
  const parts: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    parts.push(text.slice(i, i + size));
  }
  return parts;
}

function planForcedTurn(followUp: string, forced: string, forcedChunks?: string[]): void {
  mockFollowUpStreamPlan = [
    { content: followUp },
    { content: forced, chunks: forcedChunks && forcedChunks.length > 0 ? forcedChunks : [forced] },
  ];
}

function statusAndTokenFrames(events: StreamingResponseData[]) {
  const statusFrames = events.filter((event) => event.status === "retrieving_more_sources");
  const firstStatus = events.findIndex((event) => event.status === "retrieving_more_sources");
  const afterStatus = firstStatus >= 0 ? events.slice(firstStatus + 1) : events;
  const tokenFrames = afterStatus.filter(
    (event) => typeof event.token === "string" && event.token.length > 0 && !event.status
  );
  const replaceFrames = events.filter((event) => event.replace === true);
  return { statusFrames, tokenFrames, replaceFrames };
}

function widgetJoinTokens(events: StreamingResponseData[]): string {
  let text = "";
  for (const event of events) {
    if (event.replace === true) {
      text = "";
    }
    if (event.token) {
      text += event.token;
    }
  }
  return text;
}

function assertNoWideToolShape(events: StreamingResponseData[]) {
  for (const event of events) {
    if (typeof event.token === "string") {
      expect(event.token).not.toMatch(WIDE_TOOL_SHAPE);
    }
  }
}

function normalizeEvents(events: StreamingResponseData[]) {
  return events.map((event) => {
    const copy: Record<string, unknown> = { ...event };
    if (event.timing) {
      copy.timing = { present: true };
    }
    if (event.sourceDocs) {
      copy.sourceDocs = event.sourceDocs.length;
    }
    return copy;
  });
}

function followUpVisible(events: StreamingResponseData[]): { text: string; prefixes: string[] } {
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
      expect(containsConfirmedToolShapedText(event.token)).toBe(false);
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
  const join = followUpVisible(events);
  expect(join.text).toBe(saved);
  let seen = "";
  for (const prefix of join.prefixes) {
    if (!seen) {
      seen = prefix;
      continue;
    }
    expect(prefix.startsWith(seen) || seen === "").toBe(true);
    seen = prefix;
  }
}

function assertNoVisibleProseRemoved(events: StreamingResponseData[]) {
  const join = followUpVisible(events);
  let seen = "";
  for (const prefix of join.prefixes) {
    if (!seen) {
      seen = prefix;
      continue;
    }
    expect(prefix.startsWith(seen) || seen === "").toBe(true);
    seen = prefix;
  }
}

function runGate(chunks: string[]): { emitted: string; leakStopped: boolean; usedFullHoldEnd: boolean } {
  const gate = new FollowUpStreamGate();
  let emitted = "";
  for (const chunk of chunks) {
    emitted += gate.push(chunk);
  }
  const end = gate.finish();
  emitted += end.emit;
  return { emitted, leakStopped: gate.stoppedForLeak(), usedFullHoldEnd: end.usedFullHoldEnd };
}

async function runLoop(
  options?: {
    streamFollowUp?: boolean;
    siteId?: string;
    onEvent?: (data: StreamingResponseData) => void;
  }
) {
  const events: StreamingResponseData[] = [];
  const sendData = (data: StreamingResponseData) => {
    events.push(data);
    options?.onEvent?.(data);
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
  const siteConfig = {
    siteId: options?.siteId || "default",
    name: "Test",
    modelName: "grok-4.5",
    temperature: 0.3,
    enableRetrievalTools: true,
    enableGeoAwareness: false,
    includedLibraries: ["Ananda Library"],
    collectionConfig: { whole_library: "Whole library" },
  } as SiteConfig;

  const result = await setupAndExecuteLanguageModelChain(
    retriever as never,
    "How do I keep a steady home practice?",
    [],
    sendData,
    4,
    undefined,
    siteConfig,
    Date.now(),
    true,
    undefined,
    {},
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

function stubFirstPassTextOnly(content: string, chunks?: string[]) {
  mockFirstPassInvoke = jest.fn().mockImplementation(async (_input, invokeOptions) => {
    const onToken = invokeOptions?.callbacks?.[0]?.handleLLMNewToken;
    if (typeof onToken === "function") {
      const parts = chunks && chunks.length > 0 ? chunks : [content];
      for (const part of parts) {
        onToken(part);
      }
    }
    return {
      answer: {
        content,
      },
      sourceDocuments: [initialDoc],
      question: "How do I keep a steady home practice?",
    };
  });
}

function stubFirstPass() {
  const argsJson = '{"query":"home practice notes","k":8}';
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
            args: argsJson,
            index: 0,
          },
        ],
      },
      sourceDocuments: [initialDoc],
      question: "How do I keep a steady home practice?",
    };
  });
}

function stubFirstPassCompleteList() {
  const argsJson = '{"query":"home practice notes","k":8,"complete_list":true}';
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
            args: argsJson,
            index: 0,
          },
        ],
      },
      sourceDocuments: [initialDoc],
      question: "How do I keep a steady home practice?",
    };
  });
}

describe("follow-up stream parity", () => {
  const previousSiteId = process.env.SITE_ID;

  beforeEach(() => {
    process.env.SITE_ID = "default";
    mockFollowUpContent = FINAL_ANSWER;
    mockFollowUpChunks = null;
    mockFollowUpChunkDelayMs = 0;
    mockFollowUpStreamDone = false;
    mockFollowUpThrowAfterIndex = -1;
    mockFollowUpAbortAfterIndex = -1;
    mockFollowUpFailOnInvocation = 0;
    mockFollowUpToolCallArgs = null;
    mockFollowUpToolCallText = "Fetching a complete list source.";
    mockFollowUpInvocations = 0;
    mockFollowUpStreamStarted = false;
    mockFollowUpInvokeAfterStream = 0;
    mockFollowUpToolCallAfterChunks = false;
    mockFollowUpStreamPlan = [];
    mockLastStreamContent = "";
    stubFirstPass();
    (executeRetrievalTool as jest.Mock).mockReset();
    (executeRetrievalTool as jest.Mock).mockResolvedValue({
      ok: true,
      documents: [fetchedDoc],
      content: { documents: [{ content: fetchedDoc.pageContent }], message: "Retrieved 1 additional source(s)." },
    });
  });

  afterEach(() => {
    process.env.SITE_ID = previousSiteId;
  });

  describe.each(FIXTURES)("fixture: $name", (fixture) => {
    async function runBoth() {
      mockFollowUpContent = fixture.empty ? "" : fixture.text;
      mockFollowUpChunks = fixture.empty ? [] : null;
      mockFollowUpThrowAfterIndex = -1;
      if (fixture.siteId) {
        process.env.SITE_ID = fixture.siteId;
      }
      const off = await runLoop({ streamFollowUp: false, siteId: fixture.siteId });
      mockFollowUpInvocations = 0;
      mockFollowUpContent = fixture.empty ? "" : fixture.text;
      mockFollowUpChunks = fixture.empty ? [] : null;
      if (fixture.errorAfterGate) {
        mockFollowUpChunks = [CLEAN_LONG_ANSWER, " more words after the gate"];
        mockFollowUpThrowAfterIndex = 1;
      }
      const on = await runLoop({ streamFollowUp: true, siteId: fixture.siteId });
      return { off, on };
    }

    test("flag-on saved text and zero-leak rules", async () => {
      if (fixture.errorAfterGate) {
        mockFollowUpChunks = [CLEAN_LONG_ANSWER, " more words after the gate"];
        mockFollowUpThrowAfterIndex = 1;
        mockFollowUpContent = CLEAN_LONG_ANSWER;
        const on = await runLoop({ streamFollowUp: true, siteId: fixture.siteId });
        assertZ1Z2(on.events, on.result.fullResponse);
        assertNoVisibleProseRemoved(on.events);
        expect(on.result.fullResponse.length).toBeGreaterThan(0);
        return;
      }
      const { off, on } = await runBoth();
      assertNoVisibleProseRemoved(on.events);
      if (fixture.lateTool || fixture.lateFence) {
        assertZ1Z2(on.events, on.result.fullResponse);
        assertNoWideToolShape(on.events);
        expect(on.result.fullResponse).toContain(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
        expect(on.result.fullResponse).not.toMatch(WIDE_TOOL_SHAPE);
        expect(on.result.fullResponse).not.toBe(off.result.fullResponse);
        return;
      }
      expect(on.result.fullResponse).toBe(off.result.fullResponse);
      assertZ1Z2(on.events, on.result.fullResponse);
    });
  });

  test("chunk-split property: same final text and Z1/Z2 for 2-chunk, 3-chunk, and seeded random splits", () => {
    const propertyFixtures = [
      CLEAN_LONG_ANSWER,
      LEADING_NARRATION_ANSWER,
      SHORT_UNDER_80,
      ATTRIBUTION_ANSWER,
      HARMLESS_FENCE_ANSWER,
      LATE_TOOL_ANSWER,
      LEAK_TS_CALL,
      `${headedAnswer(90)}\n[[TECH`,
    ];
    const seed = 42;
    function random(max: number, n: number): number {
      const x = Math.sin(seed + n) * 10000;
      return Math.floor((x - Math.floor(x)) * max);
    }

    for (const text of propertyFixtures) {
      const baseline = runGate([text]);
      for (let offset = 1; offset < text.length; offset += 1) {
        const split2 = runGate([text.slice(0, offset), text.slice(offset)]);
        expect(split2.emitted).toBe(baseline.emitted);
        expect(split2.leakStopped).toBe(baseline.leakStopped);
        expect(split2.usedFullHoldEnd).toBe(baseline.usedFullHoldEnd);
      }
      for (let i = 1; i < text.length - 1; i += Math.max(1, Math.floor(text.length / 12))) {
        for (let j = i + 1; j < text.length; j += Math.max(1, Math.floor(text.length / 12))) {
          const split3 = runGate([text.slice(0, i), text.slice(i, j), text.slice(j)]);
          expect(split3.emitted).toBe(baseline.emitted);
          expect(split3.leakStopped).toBe(baseline.leakStopped);
          expect(split3.usedFullHoldEnd).toBe(baseline.usedFullHoldEnd);
        }
      }
      for (let n = 0; n < 5; n += 1) {
        const a = 1 + random(text.length - 2, n);
        const b = a + 1 + random(text.length - a - 1, n + 17);
        const random3 = runGate([text.slice(0, a), text.slice(a, b), text.slice(b)]);
        expect(random3.emitted).toBe(baseline.emitted);
      }
    }
  });

  test("retrieving_more_sources is sent once per round and before the first follow-up token", async () => {
    mockFollowUpContent = CLEAN_LONG_ANSWER;
    mockFollowUpChunks = CLEAN_LONG_ANSWER.split(/(?=#)|(?<=\n)/).filter((part) => part.length > 0);
    const { events } = await runLoop({ streamFollowUp: true });
    const statusIndexes = events
      .map((event, index) => (event.status === "retrieving_more_sources" ? index : -1))
      .filter((index) => index >= 0);
    expect(statusIndexes).toHaveLength(1);
    const firstFollowUpToken = events.findIndex(
      (event, index) => index > statusIndexes[0] && typeof event.token === "string" && event.token.length > 0
    );
    expect(firstFollowUpToken).toBeGreaterThan(statusIndexes[0]);
  });

  test("bound-tools round holds in full", async () => {
    stubFirstPassCompleteList();
    mockFollowUpContent = CLEAN_LONG_ANSWER;
    mockFollowUpChunks = teachingWords(90).split(" ").map((word, index, all) => (index === all.length - 1 ? word : `${word} `));
    mockFollowUpChunkDelayMs = 2;
    let sawStatus = false;
    let tokenWhileOpen = false;
    const { result, events } = await runLoop({
      streamFollowUp: true,
      onEvent: (event) => {
        if (event.status === "retrieving_more_sources") {
          sawStatus = true;
          return;
        }
        if (sawStatus && event.token && !tokenWhileOpen) {
          tokenWhileOpen = mockFollowUpStreamDone === false;
        }
      },
    });
    expect(tokenWhileOpen).toBe(false);
    expect(result.fullResponse.length).toBeGreaterThan(0);
    assertZ1Z2(events, result.fullResponse);
  });

  test("empty stream falls back as today", async () => {
    mockFollowUpContent = "";
    mockFollowUpChunks = [];
    const off = await runLoop({ streamFollowUp: false });
    mockFollowUpInvocations = 0;
    mockFollowUpChunks = [];
    const on = await runLoop({ streamFollowUp: true });
    expect(on.result.fullResponse).toBe(off.result.fullResponse);
    expect(on.result.fullResponse).toBe(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
  });

  test("releases at exactly 80 words, not at 79", async () => {
    const words79 = headedAnswer(79);
    const words80 = headedAnswer(80);
    expect(countFollowUpWords(words79)).toBe(79);
    expect(countFollowUpWords(words80)).toBe(80);

    mockFollowUpContent = words79;
    mockFollowUpChunks = words79.split(/(\s+)/).filter((part) => part.length > 0);
    mockFollowUpChunkDelayMs = 1;
    let sawStatus79 = false;
    let tokenWhileOpen79 = false;
    await runLoop({
      streamFollowUp: true,
      onEvent: (event) => {
        if (event.status === "retrieving_more_sources") {
          sawStatus79 = true;
          return;
        }
        if (sawStatus79 && event.token && !tokenWhileOpen79) {
          tokenWhileOpen79 = mockFollowUpStreamDone === false;
        }
      },
    });
    expect(tokenWhileOpen79).toBe(false);

    mockFollowUpInvocations = 0;
    mockFollowUpStreamDone = false;
    mockFollowUpContent = `${words80} extra closing line.`;
    mockFollowUpChunks = [words80, " extra closing line."];
    mockFollowUpChunkDelayMs = 8;
    let sawStatus80 = false;
    let tokenWhileOpen80 = false;
    const on80 = await runLoop({
      streamFollowUp: true,
      onEvent: (event) => {
        if (event.status === "retrieving_more_sources") {
          sawStatus80 = true;
          return;
        }
        if (sawStatus80 && event.token && !tokenWhileOpen80) {
          tokenWhileOpen80 = mockFollowUpStreamDone === false;
        }
      },
    });
    expect(tokenWhileOpen80).toBe(true);
    expect(on80.result.fullResponse).toContain("# Practice");
  });

  test("does not send a tool name split across chunks after the gate", async () => {
    mockFollowUpChunks = [headedAnswer(80), "\nsearch_more", '_sources({ query: "x", k: 8 })'];
    const { result, events } = await runLoop({ streamFollowUp: true });
    assertZ1Z2(events, result.fullResponse);
    expect(result.fullResponse).not.toContain("search_more_sources");
    expect(followUpVisible(events).text).not.toContain("search_more_sources");
  });

  test("removes a technique-refusal marker split across chunks", async () => {
    process.env.SITE_ID = TECHNIQUE_REFUSAL_SITE_ID;
    const prefix = headedAnswer(90);
    const marker = `\n${TECHNIQUE_REFUSAL_MARKER}`;
    mockFollowUpChunks = [prefix, marker.slice(0, 6), marker.slice(6)];
    const { result, events } = await runLoop({
      streamFollowUp: true,
      siteId: TECHNIQUE_REFUSAL_SITE_ID,
    });
    expect(result.fullResponse).toBe(prefix);
    expect(result.fullResponse).not.toContain(TECHNIQUE_REFUSAL_MARKER);
    for (const event of events) {
      if (typeof event.token === "string") {
        expect(event.token).not.toContain(TECHNIQUE_REFUSAL_MARKER);
      }
    }
  });

  test("flag omitted holds like main; flag on holds a short follow-up and never sends replace after a token", async () => {
    const heldAnswer = SHORT_UNDER_80;
    expect(countFollowUpWords(heldAnswer)).toBeLessThan(FOLLOW_UP_STREAM_PREFIX_WORD_COUNT);
    mockFollowUpContent = heldAnswer;
    mockFollowUpChunks = heldAnswer.split(/(\s+)/).filter((part) => part.length > 0);
    mockFollowUpChunkDelayMs = 4;

    let sawStatusOmitted = false;
    let tokenWhileOpenOmitted = false;
    const omitted = await runLoop({
      onEvent: (event) => {
        if (event.status === "retrieving_more_sources") {
          sawStatusOmitted = true;
          return;
        }
        if (sawStatusOmitted && event.token && !tokenWhileOpenOmitted) {
          tokenWhileOpenOmitted = mockFollowUpStreamDone === false;
        }
      },
    });

    mockFollowUpInvocations = 0;
    mockFollowUpStreamDone = false;
    mockFollowUpChunks = heldAnswer.split(/(\s+)/).filter((part) => part.length > 0);
    const omittedAgain = await runLoop();

    expect(tokenWhileOpenOmitted).toBe(false);
    expect(normalizeEvents(omitted.events)).toEqual(normalizeEvents(omittedAgain.events));
    expect(omitted.result.fullResponse).toBe(omittedAgain.result.fullResponse);
    expect(omitted.result.fullResponse).toBe(heldAnswer);
    expect(omitted.events.some((event) => event.replace === true)).toBe(false);

    mockFollowUpInvocations = 0;
    mockFollowUpStreamDone = false;
    mockFollowUpChunks = heldAnswer.split(/(\s+)/).filter((part) => part.length > 0);
    let sawStatusOn = false;
    let tokenWhileOpenOn = false;
    const on = await runLoop({
      streamFollowUp: true,
      onEvent: (event) => {
        if (event.status === "retrieving_more_sources") {
          sawStatusOn = true;
          return;
        }
        if (sawStatusOn && event.token && !tokenWhileOpenOn) {
          tokenWhileOpenOn = mockFollowUpStreamDone === false;
        }
      },
    });

    expect(tokenWhileOpenOn).toBe(false);
    expect(on.result.fullResponse).toBe(omitted.result.fullResponse);
    assertZ1Z2(on.events, on.result.fullResponse);
    assertNoVisibleProseRemoved(on.events);
    let followUpTokenSent = false;
    for (const event of on.events) {
      if (event.status === "retrieving_more_sources") {
        followUpTokenSent = false;
        continue;
      }
      if (event.token) {
        followUpTokenSent = true;
      }
      if (followUpTokenSent && event.replace === true) {
        throw new Error("replace after a visible follow-up token");
      }
    }
  });

  test("hedge winner change releases nothing from the aborted call", async () => {
    function abortError(): Error {
      const error = new Error("aborted");
      error.name = "AbortError";
      return error;
    }
    async function* hangThenLeak(signal: AbortSignal): AsyncGenerator<string> {
      await new Promise<void>((_resolve, reject) => {
        const onAbort = () => reject(abortError());
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      });
      yield `search_more_sources({ query: "leak", k: 8 })`;
    }
    async function* hedgeWinner(signal: AbortSignal): AsyncGenerator<string> {
      if (signal.aborted) {
        throw abortError();
      }
      yield CLEAN_LONG_ANSWER;
    }
    const gate = new FollowUpStreamGate();
    let started = 0;
    await consumeHedgedStream({
      delayMs: 20,
      extractText: (chunk: string) => chunk,
      onChunk: (chunk: string) => {
        gate.push(chunk);
      },
      startStream: (signal) => {
        started += 1;
        if (started === 1) {
          return hangThenLeak(signal);
        }
        return hedgeWinner(signal);
      },
    });
    const end = gate.finish();
    const emitted = gate.emittedText() + end.emit;
    expect(started).toBe(2);
    expect(emitted).not.toContain("search_more_sources");
    expect(containsConfirmedToolShapedText(emitted)).toBe(false);
    expect(countFollowUpWords(CLEAN_LONG_ANSWER)).toBeGreaterThanOrEqual(FOLLOW_UP_STREAM_PREFIX_WORD_COUNT);
  });

  describe("Hawk a-h hold and recovery", () => {
    const lateLeaks: Array<{ name: string; chunks: string[] }> = [
      { name: "Hawk json split", chunks: [...HAWK_JSON_SPLIT, '", "parameters": {"query": "x", "k": 8}}'] },
      { name: "brace newline quote", chunks: ["{\n", '"name": "', "search_more_sources"] },
      { name: "function json", chunks: ['{"function": ', '"search_more_sources"}'] },
      { name: "invoke tag", chunks: ['<invoke name="', "search_more_sources>"] },
      { name: "bracket then brace", chunks: ["[", '{"name": "search_more_sources"}]'] },
      { name: "raw query json", chunks: ['{"query": "x", "k": 8}'] },
      { name: "late fence", chunks: ["\n```\nconsole.log(1);\n```\n"] },
    ];

    test.each(lateLeaks)("a-c/f: $name never sends tool-shaped text and appends the flag-off fallback", async ({
      chunks,
    }) => {
      mockFollowUpChunks = [CLEAN_LONG_ANSWER, ...chunks];
      const { result, events } = await runLoop({ streamFollowUp: true });
      assertNoWideToolShape(events);
      assertNoVisibleProseRemoved(events);
      expect(result.fullResponse).toContain(CLEAN_LONG_ANSWER);
      expect(result.fullResponse).toContain(`\n\n${RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE}`);
      expect(result.fullResponse).not.toMatch(WIDE_TOOL_SHAPE);
      expect(followUpVisible(events).text).toBe(result.fullResponse);
    });

    test("g: late fence with 1 to 4 character splits appends the flag-off fallback", async () => {
      const fence = "\n```\nconsole.log(1);\n```\n";
      for (const size of [1, 2, 3, 4]) {
        mockFollowUpInvocations = 0;
        mockFollowUpStreamStarted = false;
        mockFollowUpInvokeAfterStream = 0;
        mockFollowUpChunks = [CLEAN_LONG_ANSWER, ...splitBySize(fence, size)];
        const { result, events } = await runLoop({ streamFollowUp: true });
        assertNoWideToolShape(events);
        expect(result.fullResponse).toContain(CLEAN_LONG_ANSWER);
        expect(result.fullResponse).toContain(`\n\n${RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE}`);
        expect(result.fullResponse).not.toMatch(WIDE_TOOL_SHAPE);
        expect(followUpVisible(events).text).toBe(result.fullResponse);
      }
    });

    test("after release, 8,000+ held prose that passes end checks is appended", async () => {
      const extra = `\n${teachingWords(400)}`;
      mockFollowUpChunks = [CLEAN_LONG_ANSWER, `{${" ".repeat(FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT)}${extra}`];
      const { result, events } = await runLoop({ streamFollowUp: true });
      assertNoVisibleProseRemoved(events);
      expect(result.fullResponse).toContain(CLEAN_LONG_ANSWER);
      expect(result.fullResponse).toContain(extra.trim());
      expect(result.fullResponse).not.toContain(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
      expect(followUpVisible(events).text).toBe(result.fullResponse);
    });

    test("after release, 8,000+ held tool-shaped text appends the flag-off fallback", async () => {
      mockFollowUpChunks = [
        CLEAN_LONG_ANSWER,
        `{${" ".repeat(FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT)}"name": "search_more_sources"}`,
      ];
      const { result, events } = await runLoop({ streamFollowUp: true });
      assertNoWideToolShape(events);
      assertNoVisibleProseRemoved(events);
      expect(result.fullResponse).toContain(CLEAN_LONG_ANSWER);
      expect(result.fullResponse).toContain(`\n\n${RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE}`);
      expect(result.fullResponse).not.toContain("search_more_sources");
      expect(followUpVisible(events).text).toBe(result.fullResponse);
    });

    test("single push larger than 8,000 with a hold after the limit then a tool call hides the marker", async () => {
      const safe = `${teachingWords(200)}\n`;
      const pad = "x".repeat(Math.max(0, FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT + 50 - safe.length));
      mockFollowUpChunks = [CLEAN_LONG_ANSWER, `${safe}${pad}{"name": "search_more_sources"}`];
      mockFollowUpToolCallAfterChunks = true;
      const { result, events } = await runLoop({ streamFollowUp: true });
      const statusFrames = events.filter((event) => event.status === "retrieving_more_sources");
      expect(statusFrames).toHaveLength(1);
      assertNoWideToolShape(events);
      assertNoVisibleProseRemoved(events);
      expect(result.fullResponse).not.toContain("search_more_sources");
      expect(events.some((event) => event.replace === true)).toBe(false);
    });

    test("single push larger than 8,000 with a hold after the limit then a normal end hides the marker", async () => {
      const safe = `${teachingWords(200)}\n`;
      const pad = "x".repeat(Math.max(0, FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT + 50 - safe.length));
      mockFollowUpChunks = [CLEAN_LONG_ANSWER, `${safe}${pad}{"name": "search_more_sources"}`];
      const { result, events } = await runLoop({ streamFollowUp: true });
      assertNoWideToolShape(events);
      assertNoVisibleProseRemoved(events);
      expect(result.fullResponse).toContain(CLEAN_LONG_ANSWER);
      expect(result.fullResponse).not.toContain("search_more_sources");
      expect(result.fullResponse).toContain(`\n\n${RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE}`);
    });

    test("single push larger than 8,000 with no marker keeps the full text at a normal end", async () => {
      const extra = `${teachingWords(200)}\n${"y".repeat(FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT)}`;
      mockFollowUpChunks = [CLEAN_LONG_ANSWER, extra];
      const { result, events } = await runLoop({ streamFollowUp: true });
      assertNoVisibleProseRemoved(events);
      expect(result.fullResponse).toContain(CLEAN_LONG_ANSWER);
      expect(result.fullResponse).toContain(extra.slice(-20));
      expect(result.fullResponse).not.toContain(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
    });

    test("d: tool calls after release end the loop with no second status and no replace", async () => {
      mockFollowUpChunks = [CLEAN_LONG_ANSWER];
      mockFollowUpToolCallAfterChunks = true;
      const { result, events } = await runLoop({ streamFollowUp: true });
      const statusFrames = events.filter((event) => event.status === "retrieving_more_sources");
      expect(statusFrames).toHaveLength(1);
      expect(statusFrames[0].token).toBeUndefined();
      assertNoVisibleProseRemoved(events);
      let followUpTokenSent = false;
      for (const event of events) {
        if (event.status === "retrieving_more_sources") {
          followUpTokenSent = false;
          continue;
        }
        if (event.token) {
          followUpTokenSent = true;
        }
        if (followUpTokenSent && event.replace === true) {
          throw new Error("replace after a visible follow-up token");
        }
      }
      expect(result.fullResponse).toBe(CLEAN_LONG_ANSWER);
      expect(followUpVisible(events).text).toBe(result.fullResponse);
      expect(executeRetrievalTool).toHaveBeenCalledTimes(1);
    });

    test("e: post-release stream error does not call invoke again", async () => {
      mockFollowUpChunks = [CLEAN_LONG_ANSWER, " extra closing line."];
      mockFollowUpThrowAfterIndex = 1;
      const { result, events } = await runLoop({ streamFollowUp: true });
      expect(mockFollowUpInvokeAfterStream).toBe(0);
      expect(result.fullResponse).toContain("# Practice");
      assertNoVisibleProseRemoved(events);
      expect(followUpVisible(events).text).toBe(result.fullResponse);
    });

    const Z1_REMAINING_FORMS: Array<{ name: string; leak: string; natural: string[] }> = [
      {
        name: "pipe tag",
        leak: "<|tool_call_begin|>functions.",
        natural: ["<|", "tool_call_begin|>functions."],
      },
      {
        name: "tilde fence",
        leak: "~~~\nconsole.log(1);\n~~~",
        natural: ["~~", "~\nconsole.log(1);\n~~~"],
      },
      {
        name: "single-quote brace",
        leak: "{'name': '",
        natural: ["{'", "name': '"],
      },
      {
        name: "curly-quote brace",
        leak: "{“name”: “",
        natural: ["{“", "name”: “"],
      },
      {
        name: "json key tool_calls",
        leak: '"tool_calls": [{',
        natural: ['"tool_calls"', ": [{"],
      },
      {
        name: "geo tool name",
        leak: "get_user_location(",
        natural: ["get_user_loc", "ation("],
      },
    ];

    test.each(Z1_REMAINING_FORMS)(
      "remaining Z1 $name never sends tool-shaped text and appends the flag-off fallback",
      async ({ leak, natural }) => {
        mockFollowUpChunks = [CLEAN_LONG_ANSWER, ...natural];
        const naturalRun = await runLoop({ streamFollowUp: true });
        assertNoWideToolShape(naturalRun.events);
        expect(naturalRun.result.fullResponse).toContain(CLEAN_LONG_ANSWER);
        expect(naturalRun.result.fullResponse).toContain(`\n\n${RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE}`);
        expect(naturalRun.result.fullResponse).not.toMatch(WIDE_TOOL_SHAPE);
        for (const size of [1, 2, 3, 4]) {
          mockFollowUpInvocations = 0;
          mockFollowUpStreamStarted = false;
          mockFollowUpInvokeAfterStream = 0;
          mockFollowUpChunks = [CLEAN_LONG_ANSWER, ...splitBySize(leak, size)];
          const { result, events } = await runLoop({ streamFollowUp: true });
          assertNoWideToolShape(events);
          expect(result.fullResponse).toContain(CLEAN_LONG_ANSWER);
          expect(result.fullResponse).toContain(`\n\n${RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE}`);
          expect(result.fullResponse).not.toMatch(WIDE_TOOL_SHAPE);
          expect(followUpVisible(events).text).toBe(result.fullResponse);
        }
      }
    );

    test("prose quoted keys and angle links stream in full", async () => {
      const keep = ' He said "yes": then left. The word "karma": a law. a<b and <https://example.com>';
      mockFollowUpChunks = [CLEAN_LONG_ANSWER, keep];
      const { result, events } = await runLoop({ streamFollowUp: true });
      expect(result.fullResponse).toContain('He said "yes": then left.');
      expect(result.fullResponse).toContain('The word "karma": a law.');
      expect(result.fullResponse).toContain("a<b");
      expect(result.fullResponse).toContain("<https://example.com>");
      expect(result.fullResponse).not.toContain(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
      assertNoVisibleProseRemoved(events);
    });

    test("does not hold compare, digit tag, markdown link, citation, or task list", async () => {
      const keep = " x < y. <3. See [Practice](https://example.com) and [1].\n- [ ] sit\n";
      mockFollowUpChunks = [CLEAN_LONG_ANSWER, keep];
      const { result, events } = await runLoop({ streamFollowUp: true });
      expect(result.fullResponse).toContain("x < y");
      expect(result.fullResponse).toContain("<3");
      expect(result.fullResponse).toContain("[Practice](https://example.com)");
      expect(result.fullResponse).toContain("[1]");
      expect(result.fullResponse).toContain("- [ ] sit");
      expect(result.fullResponse).not.toContain(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
      assertNoVisibleProseRemoved(events);
    });

    test("WRITE_FLAG_OFF_FIXTURE", async () => {
      if (process.env.WRITE_FLAG_OFF_FIXTURE !== "1") {
        return;
      }
      mockFollowUpContent = SHORT_UNDER_80;
      mockFollowUpChunks = null;
      const off = await runLoop();
      const fixturePath = path.resolve(__dirname, "fixtures/followUpFlagOffMain.json");
      fs.mkdirSync(path.dirname(fixturePath), { recursive: true });
      fs.writeFileSync(
        fixturePath,
        `${JSON.stringify(
          { events: normalizeEvents(off.events), fullResponse: off.result.fullResponse },
          null,
          2
        )}\n`
      );
    });

    test("flag-off events match the recorded main hold fixture", async () => {
      const fixturePath = path.resolve(__dirname, "fixtures/followUpFlagOffMain.json");
      const recorded = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as {
        events: ReturnType<typeof normalizeEvents>;
        fullResponse: string;
      };
      mockFollowUpContent = SHORT_UNDER_80;
      mockFollowUpChunks = null;
      const off = await runLoop();
      expect(normalizeEvents(off.events)).toEqual(recorded.events);
      expect(off.result.fullResponse).toBe(recorded.fullResponse);
    });
  });

  describe("forced answer-only stream gate", () => {
    const TRAP_THIRD_ANSWER = "# Trap\nThis trap answer must not appear if a second forced turn is skipped.";
    const LATE_TOOL = '\nsearch_more_sources({ query: "more practice notes", k: 8 })';

    function assertForcedZeroLeak(events: StreamingResponseData[], saved: string) {
      assertZ1Z2(events, saved);
      assertNoWideToolShape(events);
      expect(followUpVisible(events).text).toBe(saved);
      const { statusFrames, replaceFrames } = statusAndTokenFrames(events);
      expect(statusFrames).toHaveLength(1);
      expect(replaceFrames).toHaveLength(0);
    }

    test.each([1, 3, 20])(
      "A: clean forced answer streams at chunk size %s with 2+ tokens, 1 status, no replace",
      async (size) => {
        planForcedTurn(THIN_UNDER_60, CLEAN_LONG_ANSWER, splitBySize(CLEAN_LONG_ANSWER, size));
        const { result, events } = await runLoop({ streamFollowUp: true });
        const { statusFrames, tokenFrames, replaceFrames } = statusAndTokenFrames(events);
        expect(tokenFrames.length).toBeGreaterThanOrEqual(2);
        expect(statusFrames).toHaveLength(1);
        expect(replaceFrames).toHaveLength(0);
        expect(result.fullResponse).toBe(CLEAN_LONG_ANSWER);
        expect(followUpVisible(events).text).toBe(CLEAN_LONG_ANSWER);
        assertForcedZeroLeak(events, result.fullResponse);
        expect(mockFollowUpInvocations).toBe(2);
      }
    );

    test("B: tool-shaped text after release appends the fallback note with no new status", async () => {
      const leaked = `${CLEAN_LONG_ANSWER}${LATE_TOOL}`;
      planForcedTurn(THIN_UNDER_60, leaked, [CLEAN_LONG_ANSWER, LATE_TOOL]);
      const { result, events } = await runLoop({ streamFollowUp: true });
      const { statusFrames, replaceFrames } = statusAndTokenFrames(events);
      expect(statusFrames).toHaveLength(1);
      expect(replaceFrames).toHaveLength(0);
      expect(result.fullResponse).toContain(CLEAN_LONG_ANSWER);
      expect(result.fullResponse).toContain(`\n\n${RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE}`);
      expect(result.fullResponse).not.toContain("search_more_sources");
      expect(followUpVisible(events).text).toBe(result.fullResponse);
      expect(followUpVisible(events).text).not.toContain("search_more_sources");
      assertNoWideToolShape(events);
      assertNoVisibleProseRemoved(events);
    });

    test("C: an answer under 80 words stays a one-shot send", async () => {
      expect(countFollowUpWords(SHORT_UNDER_80)).toBeLessThan(FOLLOW_UP_STREAM_PREFIX_WORD_COUNT);
      planForcedTurn(THIN_UNDER_60, SHORT_UNDER_80, splitBySize(SHORT_UNDER_80, 3));
      const { result, events } = await runLoop({ streamFollowUp: true });
      const { statusFrames, tokenFrames, replaceFrames } = statusAndTokenFrames(events);
      expect(statusFrames).toHaveLength(1);
      expect(tokenFrames).toHaveLength(1);
      expect(tokenFrames[0].token).toBe(SHORT_UNDER_80);
      expect(replaceFrames).toHaveLength(0);
      expect(result.fullResponse).toBe(SHORT_UNDER_80);
      expect(followUpVisible(events).text).toBe(SHORT_UNDER_80);
    });

    test("D: released text skips the thin first retry", async () => {
      mockFollowUpStreamPlan = [
        { content: THIN_UNDER_60 },
        { content: CLEAN_LONG_ANSWER, chunks: splitBySize(CLEAN_LONG_ANSWER, 20) },
        { content: TRAP_THIRD_ANSWER },
      ];
      const { result, events } = await runLoop({ streamFollowUp: true });
      expect(mockFollowUpInvocations).toBe(2);
      expect(result.fullResponse).toBe(CLEAN_LONG_ANSWER);
      expect(result.fullResponse).not.toContain("Trap");
      expect(followUpVisible(events).text).toBe(CLEAN_LONG_ANSWER);
      assertForcedZeroLeak(events, result.fullResponse);
    });

    test("E: flag off frames and saved answer stay byte-equal to the current hold", async () => {
      const cases: Array<{
        name: string;
        forced: string;
        chunks?: string[];
        narration?: boolean;
      }> = [
        { name: "clean long", forced: CLEAN_LONG_ANSWER, chunks: splitBySize(CLEAN_LONG_ANSWER, 20) },
        { name: "short under 80", forced: SHORT_UNDER_80 },
        { name: "late tool", forced: `${CLEAN_LONG_ANSWER}${LATE_TOOL}`, chunks: [CLEAN_LONG_ANSWER, LATE_TOOL] },
        { name: "narration", forced: CLEAN_LONG_ANSWER, narration: true },
      ];
      const recordedPath = path.resolve(__dirname, "fixtures/forcedAnswerFlagOff.json");
      const captured: Array<{
        name: string;
        events: ReturnType<typeof normalizeEvents>;
        fullResponse: string;
      }> = [];
      for (const fixture of cases) {
        mockFollowUpInvocations = 0;
        mockFollowUpStreamStarted = false;
        stubFirstPass();
        if (fixture.narration) {
          stubFirstPassTextOnly(NARRATION_ONLY);
          mockFollowUpStreamPlan = [{ content: fixture.forced, chunks: fixture.chunks }];
        } else {
          mockFollowUpStreamPlan = [
            { content: THIN_UNDER_60 },
            { content: fixture.forced, chunks: fixture.chunks },
          ];
        }
        const off = await runLoop({ streamFollowUp: false });
        captured.push({
          name: fixture.name,
          events: normalizeEvents(off.events),
          fullResponse: off.result.fullResponse,
        });
      }
      if (process.env.WRITE_FORCED_FLAG_OFF_FIXTURE === "1") {
        fs.mkdirSync(path.dirname(recordedPath), { recursive: true });
        fs.writeFileSync(recordedPath, `${JSON.stringify(captured, null, 2)}\n`);
        return;
      }
      const recorded = JSON.parse(fs.readFileSync(recordedPath, "utf8")) as typeof captured;
      expect(captured).toEqual(recorded);
    });

    test("F: the narration path sends the status once", async () => {
      stubFirstPassTextOnly(NARRATION_ONLY);
      mockFollowUpStreamPlan = [
        { content: CLEAN_LONG_ANSWER, chunks: splitBySize(CLEAN_LONG_ANSWER, 20) },
      ];
      const { result, events } = await runLoop({ streamFollowUp: true });
      const { statusFrames, tokenFrames, replaceFrames } = statusAndTokenFrames(events);
      expect(statusFrames).toHaveLength(1);
      expect(tokenFrames.length).toBeGreaterThanOrEqual(2);
      expect(replaceFrames).toHaveLength(0);
      expect(result.fullResponse).toBe(CLEAN_LONG_ANSWER);
      expect(followUpVisible(events).text).toBe(CLEAN_LONG_ANSWER);
      expect(executeRetrievalTool).not.toHaveBeenCalled();
    });

    test("G: an answer over 8,000 characters finishes in under 1 s", async () => {
      const extra = `\n${teachingWords(1600)}`;
      const longAnswer = `${CLEAN_LONG_ANSWER}${extra}`;
      expect(longAnswer.length).toBeGreaterThan(8000);
      planForcedTurn(THIN_UNDER_60, longAnswer, splitBySize(longAnswer, 20));
      const started = process.hrtime.bigint();
      const { result, events } = await runLoop({ streamFollowUp: true });
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      expect(ms).toBeLessThan(1000);
      expect(result.fullResponse).toContain(CLEAN_LONG_ANSWER);
      expect(result.fullResponse.length).toBeGreaterThan(8000);
      expect(followUpVisible(events).text).toBe(result.fullResponse);
      const { statusFrames, replaceFrames } = statusAndTokenFrames(events);
      expect(statusFrames).toHaveLength(1);
      expect(replaceFrames).toHaveLength(0);
    });

    test.each([
      {
        name: "quoted karma and docs link",
        quoted: '"karma":',
        link: "<https://example.com/docs>",
        prose: "Sit with a calm breath and keep the lesson steady.",
      },
      {
        name: "quoted effort and notes link",
        quoted: '"effort":',
        link: "<https://example.com/notes>",
        prose: "Students walk the quiet path each morning before study.",
      },
      {
        name: "quoted breath and guide link",
        quoted: '"breath":',
        link: "<https://example.com/guide>",
        prose: "The daily practice taught a simple and honest pace.",
      },
    ])("H: synthetic $name streams quoted colon and angle link", async ({ quoted, link, prose }) => {
      const answer = `${headedAnswer(90)}\nThe word ${quoted} a daily habit. See ${link} for notes. ${prose}`;
      planForcedTurn(THIN_UNDER_60, answer, splitBySize(answer, 3));
      const { result, events } = await runLoop({ streamFollowUp: true });
      expect(result.fullResponse).toContain(quoted);
      expect(result.fullResponse).toContain(link);
      expect(result.fullResponse).toContain(prose);
      expect(followUpVisible(events).text).toBe(result.fullResponse);
      expect(containsConfirmedToolShapedText(result.fullResponse)).toBe(false);
      const { statusFrames, replaceFrames } = statusAndTokenFrames(events);
      expect(statusFrames).toHaveLength(1);
      expect(replaceFrames).toHaveLength(0);
      expect(result.fullResponse).not.toContain(RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE);
      assertZ1Z2(events, result.fullResponse);
    });

    test("replaceVisibleAnswer never runs after visible text on every flag-on path", async () => {
      const source = fs.readFileSync(path.resolve(__dirname, "../../../src/utils/server/makechain.ts"), "utf8");
      const fnStart = source.indexOf("const replaceVisibleAnswer =");
      expect(fnStart).toBeGreaterThan(-1);
      const fnEnd = source.indexOf("\n      };", fnStart);
      const fnBody = source.slice(fnStart, fnEnd);
      expect(fnBody).toContain("streamFollowUp && followUpVisibleReleased");
      expect(fnBody).toContain("replaceVisibleAnswer must not run after answer text is visible");
      expect(source).toContain("const skipFollowUpReplace = streamFollowUp && followUpVisibleReleased");
      expect(source).toContain("if (streamFollowUp && followUpVisibleReleased)");

      const paths: Array<{ name: string; setup: () => void }> = [
        {
          name: "forced clean stream",
          setup: () => planForcedTurn(THIN_UNDER_60, CLEAN_LONG_ANSWER, splitBySize(CLEAN_LONG_ANSWER, 20)),
        },
        {
          name: "forced late leak",
          setup: () =>
            planForcedTurn(THIN_UNDER_60, `${CLEAN_LONG_ANSWER}${LATE_TOOL}`, [CLEAN_LONG_ANSWER, LATE_TOOL]),
        },
        {
          name: "forced one-shot",
          setup: () => planForcedTurn(THIN_UNDER_60, SHORT_UNDER_80),
        },
        {
          name: "narration stream",
          setup: () => {
            stubFirstPassTextOnly(NARRATION_ONLY);
            mockFollowUpStreamPlan = [{ content: CLEAN_LONG_ANSWER, chunks: splitBySize(CLEAN_LONG_ANSWER, 20) }];
          },
        },
        {
          name: "main follow-up stream",
          setup: () => {
            mockFollowUpContent = CLEAN_LONG_ANSWER;
            mockFollowUpChunks = splitBySize(CLEAN_LONG_ANSWER, 20);
          },
        },
        {
          name: "forced error after release",
          setup: () => {
            planForcedTurn(THIN_UNDER_60, CLEAN_LONG_ANSWER, [CLEAN_LONG_ANSWER, " extra closing line."]);
            mockFollowUpThrowAfterIndex = 1;
            mockFollowUpFailOnInvocation = 2;
          },
        },
        {
          name: "forced abort after release",
          setup: () => {
            planForcedTurn(THIN_UNDER_60, CLEAN_LONG_ANSWER, [CLEAN_LONG_ANSWER, " extra closing line."]);
            mockFollowUpAbortAfterIndex = 1;
            mockFollowUpFailOnInvocation = 2;
          },
        },
        {
          name: "forced empty stream",
          setup: () => planForcedTurn(THIN_UNDER_60, "", []),
        },
        {
          name: "forced thin stream",
          setup: () => planForcedTurn(THIN_UNDER_60, THIN_UNDER_60),
        },
        {
          name: "normal first-pass turn",
          setup: () => {
            stubFirstPassTextOnly(CLEAN_LONG_ANSWER, splitBySize(CLEAN_LONG_ANSWER, 20));
            mockFollowUpStreamPlan = [];
          },
        },
      ];

      for (const pathCase of paths) {
        mockFollowUpInvocations = 0;
        mockFollowUpStreamStarted = false;
        mockFollowUpInvokeAfterStream = 0;
        mockFollowUpThrowAfterIndex = -1;
        mockFollowUpAbortAfterIndex = -1;
        mockFollowUpFailOnInvocation = 0;
        mockFollowUpStreamPlan = [];
        mockFollowUpChunks = null;
        stubFirstPass();
        pathCase.setup();
        const { result, events } = await runLoop({ streamFollowUp: true });
        const widgetAfterStatus = (() => {
          const firstStatus = events.findIndex((event) => event.status === "retrieving_more_sources");
          return widgetJoinTokens(firstStatus >= 0 ? events.slice(firstStatus) : events);
        })();
        expect(widgetAfterStatus).toBe(result.fullResponse);
        expect(events.some((event) => event.replace === true)).toBe(false);
        let visible = false;
        for (const event of events) {
          if (event.status === "retrieving_more_sources") {
            visible = false;
            continue;
          }
          if (event.token) {
            visible = true;
          }
          if (visible && event.replace === true) {
            throw new Error(`${pathCase.name}: replace after visible answer text`);
          }
        }
      }
    });

    async function runFirstPassCleanupParity(answer: string, size: number) {
      stubFirstPassTextOnly(answer, splitBySize(answer, size));
      mockFollowUpStreamPlan = [];
      const off = await runLoop({ streamFollowUp: false });
      mockFollowUpInvocations = 0;
      mockFollowUpStreamStarted = false;
      mockFollowUpInvokeAfterStream = 0;
      stubFirstPassTextOnly(answer, splitBySize(answer, size));
      mockFollowUpStreamPlan = [];
      const on = await runLoop({ streamFollowUp: true });
      expect(on.result.fullResponse).toBe(off.result.fullResponse);
      expect(widgetJoinTokens(on.events)).toBe(off.result.fullResponse);
      expect(on.events.some((event) => event.replace === true)).toBe(false);
      expect(executeRetrievalTool).not.toHaveBeenCalled();
      return { off, on };
    }

    test.each([1, 3, 20])(
      "gap a: flag-on first-pass attribution cleanup matches flag off at chunk size %s",
      async (size) => {
        const { on } = await runFirstPassCleanupParity(ATTRIBUTION_ANSWER, size);
        expect(on.result.fullResponse).toContain("— The Quiet Path with a guest host, 1/12/2011");
        expect(on.result.fullResponse).not.toContain('— "The Quiet Path"');
      }
    );

    test.each([1, 3, 20])(
      "gap a: flag-on first-pass narration cleanup matches flag off at chunk size %s",
      async (size) => {
        const { on } = await runFirstPassCleanupParity(LEADING_NARRATION_ANSWER, size);
        expect(on.result.fullResponse).not.toMatch(/^I'll pull/i);
        expect(on.result.fullResponse).toContain("# Practice");
      }
    );

    test("gap b: retry guard skips a thin first retry after visible text", async () => {
      const source = fs.readFileSync(path.resolve(__dirname, "../../../src/utils/server/makechain.ts"), "utf8");
      expect(source).toContain("if (streamFollowUp && followUpVisibleReleased) {\n            return;");
      mockFollowUpStreamPlan = [
        { content: THIN_UNDER_60 },
        { content: CLEAN_LONG_ANSWER, chunks: splitBySize(CLEAN_LONG_ANSWER, 20) },
        { content: TRAP_THIRD_ANSWER },
      ];
      const { result, events } = await runLoop({ streamFollowUp: true });
      expect(mockFollowUpInvocations).toBe(2);
      expect(result.fullResponse).toBe(CLEAN_LONG_ANSWER);
      expect(result.fullResponse).not.toContain("Trap");
      expect(events.some((event) => event.replace === true)).toBe(false);
      expect(widgetJoinTokens(events)).toBe(result.fullResponse);
    });

    test("gap e: forced stream error after release keeps sent text", async () => {
      planForcedTurn(THIN_UNDER_60, CLEAN_LONG_ANSWER, [CLEAN_LONG_ANSWER, " extra closing line."]);
      mockFollowUpThrowAfterIndex = 1;
      mockFollowUpFailOnInvocation = 2;
      const { result, events } = await runLoop({ streamFollowUp: true });
      expect(mockFollowUpInvokeAfterStream).toBe(0);
      expect(result.fullResponse).toBe(CLEAN_LONG_ANSWER);
      expect(widgetJoinTokens(events)).toBe(result.fullResponse);
      expect(containsConfirmedToolShapedText(result.fullResponse)).toBe(false);
      const { statusFrames, replaceFrames } = statusAndTokenFrames(events);
      expect(statusFrames).toHaveLength(1);
      expect(replaceFrames).toHaveLength(0);
      assertNoVisibleProseRemoved(events);
      assertNoWideToolShape(events);
    });

    const CHINESE_FULL_STOP =
      "静坐是每日修行的安静道路学生以平稳的呼吸坐着并且保持诚实的步伐每天早晨都这样练习这是一条安静而坚定的道路需要诚实的努力和稳定的呼吸。";
    const HINDI_DANDA =
      "दैनिक अभ्यास एक शांत मार्ग है जो छात्रों को शांत श्वास के साथ बैठना सिखाता है और यह पाठ स्थिर प्रयास का अर्थ है यह मार्ग सुबह की सैर से पहले चलता है।";
    const NO_PERIOD_PROSE = teachingWords(40);
    const LONG_DASH_PARAGRAPH = `— ${teachingWords(80)}`;

    test.each([1, 3, 20])("item b: Chinese with only 。 streams before end at chunk size %s", async (size) => {
      expect(CHINESE_FULL_STOP.includes("。")).toBe(true);
      expect(CHINESE_FULL_STOP.includes(".")).toBe(false);
      const { off, on } = await runFirstPassCleanupParity(CHINESE_FULL_STOP, size);
      expect(on.result.fullResponse).toBe(off.result.fullResponse);
      expect(widgetJoinTokens(on.events)).toBe(on.result.fullResponse);
      const { tokenFrames, replaceFrames } = statusAndTokenFrames(on.events);
      expect(replaceFrames).toHaveLength(0);
      expect(tokenFrames.length).toBeGreaterThan(1);
    });

    test.each([1, 3, 20])("item b: Hindi with only । streams before end at chunk size %s", async (size) => {
      expect(HINDI_DANDA.includes("।")).toBe(true);
      expect(HINDI_DANDA.includes(".")).toBe(false);
      const { off, on } = await runFirstPassCleanupParity(HINDI_DANDA, size);
      expect(on.result.fullResponse).toBe(off.result.fullResponse);
      expect(widgetJoinTokens(on.events)).toBe(on.result.fullResponse);
      const { tokenFrames, replaceFrames } = statusAndTokenFrames(on.events);
      expect(replaceFrames).toHaveLength(0);
      expect(tokenFrames.length).toBeGreaterThan(1);
    });

    test.each([1, 3, 20])("item b: text with no period streams before end at chunk size %s", async (size) => {
      expect(NO_PERIOD_PROSE.includes(".")).toBe(false);
      const { off, on } = await runFirstPassCleanupParity(NO_PERIOD_PROSE, size);
      expect(on.result.fullResponse).toBe(off.result.fullResponse);
      expect(widgetJoinTokens(on.events)).toBe(on.result.fullResponse);
      const { tokenFrames, replaceFrames } = statusAndTokenFrames(on.events);
      expect(replaceFrames).toHaveLength(0);
      expect(tokenFrames.length).toBeGreaterThan(1);
    });

    test.each([1, 3, 20])("item b: long dash paragraph with no line break streams before end at chunk size %s", async (size) => {
      expect(LONG_DASH_PARAGRAPH.includes("\n")).toBe(false);
      const { off, on } = await runFirstPassCleanupParity(LONG_DASH_PARAGRAPH, size);
      expect(on.result.fullResponse).toBe(off.result.fullResponse);
      expect(widgetJoinTokens(on.events)).toBe(on.result.fullResponse);
      const { tokenFrames, replaceFrames } = statusAndTokenFrames(on.events);
      expect(replaceFrames).toHaveLength(0);
      expect(tokenFrames.length).toBeGreaterThan(1);
    });

    test.each(
      ["> ", "- ", "* ", "1. ", "\t", "  "].flatMap((prefix) => [1, 3].map((size) => [prefix, size] as const))
    )("item a: prefixed dash line %j at chunk size %s keeps later text", async (prefix, size) => {
      const text = `${headedAnswer(40)}\n${prefix}— "The Quiet Path", A. Teacher\nNext paragraph here.`;
      const { off, on } = await runFirstPassCleanupParity(text, size);
      expect(on.result.fullResponse).toBe(off.result.fullResponse);
      expect(on.result.fullResponse).toContain(`${prefix}— The Quiet Path, A. Teacher`);
      expect(on.result.fullResponse).not.toContain(`${prefix}— "The Quiet Path"`);
      expect(on.result.fullResponse).toContain("Next paragraph here.");
      expect(widgetJoinTokens(on.events)).toBe(on.result.fullResponse);
    });

    test.each([1, 3, 0])("item b: two narration sentences match flag off at chunk size %s", async (size) => {
      const text = `I'll pull stronger teaching passages. Let me fetch more sources about this. ${headedAnswer(40)}`;
      const chunk = size === 0 ? text.length : size;
      const { off, on } = await runFirstPassCleanupParity(text, chunk);
      expect(on.result.fullResponse).toBe(off.result.fullResponse);
      expect(on.result.fullResponse).not.toMatch(/^I'll pull/i);
      expect(on.result.fullResponse).not.toMatch(/^Let me fetch/i);
      expect(on.result.fullResponse).toContain("# Practice");
    });

    test("item c: attribution line then more text at chunk sizes 1 and 3", async () => {
      const text = `${headedAnswer(40)}\n— "The Quiet Path" with a guest host, 1/12/2011\nMore teaching follows.\n`;
      for (const size of [1, 3]) {
        const { on } = await runFirstPassCleanupParity(text, size);
        expect(on.result.fullResponse).toContain("— The Quiet Path with a guest host, 1/12/2011");
        expect(on.result.fullResponse).not.toContain('— "The Quiet Path"');
        expect(on.result.fullResponse).toContain("More teaching follows.");
        expect(widgetJoinTokens(on.events)).toBe(on.result.fullResponse);
      }
    });

    test("first-pass error while text is in the hold shows nothing and does not save", async () => {
      stubFirstPassTextOnly("I'll pull stronger sources");
      mockFirstPassInvoke = jest.fn().mockImplementation(async (_input, invokeOptions) => {
        const onToken = invokeOptions?.callbacks?.[0]?.handleLLMNewToken;
        if (typeof onToken === "function") {
          onToken("I'll pull stronger sources");
        }
        throw new Error("synthetic first-pass stream error");
      });
      const events: StreamingResponseData[] = [];
      await expect(
        runLoop({
          streamFollowUp: true,
          onEvent: (event) => {
            events.push(event);
          },
        })
      ).rejects.toThrow("synthetic first-pass stream error");
      expect(widgetJoinTokens(events)).toBe("");
      expect(events.some((event) => event.replace === true)).toBe(false);
    });

    test("first-pass abort while text is in the hold shows nothing and does not save", async () => {
      const abortError = new Error("aborted");
      abortError.name = "AbortError";
      mockFirstPassInvoke = jest.fn().mockImplementation(async (_input, invokeOptions) => {
        const onToken = invokeOptions?.callbacks?.[0]?.handleLLMNewToken;
        if (typeof onToken === "function") {
          onToken("I'll pull stronger sources");
        }
        throw abortError;
      });
      const events: StreamingResponseData[] = [];
      await expect(
        runLoop({
          streamFollowUp: true,
          onEvent: (event) => {
            events.push(event);
          },
        })
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(widgetJoinTokens(events)).toBe("");
      expect(events.some((event) => event.replace === true)).toBe(false);
    });

    test("gap e: forced stream abort after release keeps sent text", async () => {
      planForcedTurn(THIN_UNDER_60, CLEAN_LONG_ANSWER, [CLEAN_LONG_ANSWER, " extra closing line."]);
      mockFollowUpAbortAfterIndex = 1;
      mockFollowUpFailOnInvocation = 2;
      const { result, events } = await runLoop({ streamFollowUp: true });
      expect(mockFollowUpInvokeAfterStream).toBe(0);
      expect(result.fullResponse).toBe(CLEAN_LONG_ANSWER);
      expect(widgetJoinTokens(events)).toBe(result.fullResponse);
      expect(containsConfirmedToolShapedText(result.fullResponse)).toBe(false);
      const { statusFrames, replaceFrames } = statusAndTokenFrames(events);
      expect(statusFrames).toHaveLength(1);
      expect(replaceFrames).toHaveLength(0);
      assertNoVisibleProseRemoved(events);
      assertNoWideToolShape(events);
    });
  });
});
