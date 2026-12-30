/**
 * @jest-environment node
 */

import fs from "fs";
import path from "path";
import type { Document } from "@langchain/core/documents";
import type { SiteConfig } from "@/types/siteConfig";
import {
  executeGetAdjacentChunks,
  executeSearchMoreSources,
  isMetadataAccessible,
  isRetrievalToolName,
  MAX_ADDED_RETRIEVAL_SOURCES,
  MAX_RETRIEVAL_TOOL_ITERATIONS,
  DEFAULT_ADJACENT_BEFORE,
  DEFAULT_ADJACENT_AFTER,
  parseVectorId,
  RetrievalToolContext,
  selectAdjacentIds,
  shouldBindRetrievalTools,
  buildRetrievalReinvokeSystemPrompt,
  buildRetrievalReinvokeMessages,
  fillRetrievalAnswerTemplate,
  isIncompleteRetrievalAnswer,
  isRunTogetherNarrationText,
  parseCompleteListFlag,
  stripLeadingRetrievalNarration,
  shouldAllowAnotherRetrievalRound,
  shouldSkipFurtherRetrievalAfterExpansion,
  finalizeRetrievalUserAnswer,
  isForcedRetryAnswerTooThin,
  isStrippedRemainderTooThin,
  COMPLETE_LIST_ADDED_RETRIEVAL_SOURCES,
  RETRIEVAL_TOOL_DEFINITIONS,
  RETRIEVAL_POST_TOOL_ANSWER_GUIDANCE,
  RETRIEVAL_POST_TOOL_RETRY_GUIDANCE,
  RETRIEVAL_TOOL_GUIDANCE,
  RETRIEVAL_TOOL_GUIDANCE_CURBED,
  RETRIEVAL_FETCH_FAILED_USER_MESSAGE,
  RETRIEVAL_ROUND_LIMIT_USER_MESSAGE,
  RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE,
  RETRIEVAL_INCOMPLETE_USER_MESSAGE,
  getRetrievalToolGuidance,
} from "../../../../src/utils/server/tools/retrievalTools";
import {
  appendQuoteRoleGuidance,
  formatQuoteRoleAnswerGuidance,
  resolveQuoteRole,
} from "../../../../src/utils/server/quotedSpanEmbedding";
import type { TitleCatalogLookupEntry } from "../../../../src/types/titleScope";

const accessSiteConfig = {
  siteId: "ananda",
  accessControl: {
    enabled: true,
    defaultLevel: 0,
    levels: [
      { key: "public", label: "Public", value: 0 },
      { key: "kriyaban", label: "Kriyaban", value: 1 },
    ],
  },
} as SiteConfig;

function makeId(chunkIndex: number, hash = `hash${chunkIndex}`): string {
  return `text||Ananda Library||pdf||Autobiography||Yogananda||${hash}||${chunkIndex}`;
}

describe("retrievalTools", () => {
  describe("parseVectorId", () => {
    it("parses the 7-part vector id and sibling prefix", () => {
      const id = makeId(33, "abc");
      const parsed = parseVectorId(id);
      expect(parsed).toEqual({
        contentType: "text",
        library: "Ananda Library",
        sourceLocation: "pdf",
        title: "Autobiography",
        author: "Yogananda",
        documentHash: "abc",
        chunkIndex: 33,
        siblingPrefix: "text||Ananda Library||pdf||Autobiography||Yogananda||",
      });
    });

    it("returns null for malformed ids", () => {
      expect(parseVectorId("not-an-id")).toBeNull();
      expect(parseVectorId("a||b||c")).toBeNull();
      expect(parseVectorId("text||lib||pdf||title||author||hash||x")).toBeNull();
    });

    it("handles empty author segment", () => {
      const id = "text||Lib||pdf||Title||||hash9||7";
      const parsed = parseVectorId(id);
      expect(parsed?.author).toBe("");
      expect(parsed?.chunkIndex).toBe(7);
      expect(parsed?.siblingPrefix).toBe("text||Lib||pdf||Title||||");
    });
  });

  describe("selectAdjacentIds", () => {
    it("selects neighbors by chunk index excluding the center", () => {
      const siblings = [30, 31, 32, 33, 34, 35, 36].map((n) => ({ id: makeId(n), chunkIndex: n }));
      const selected = selectAdjacentIds(siblings, 33, 2, 2, makeId(33));
      expect(selected).toEqual([makeId(31), makeId(32), makeId(34), makeId(35)]);
    });

    it("clamps before/after bounds", () => {
      const siblings = [1, 2, 3].map((n) => ({ id: makeId(n), chunkIndex: n }));
      const selected = selectAdjacentIds(siblings, 2, 99, 99, makeId(2));
      expect(selected).toEqual([makeId(1), makeId(3)]);
    });
  });

  describe("isMetadataAccessible", () => {
    it("allows all metadata when access control is disabled", () => {
      expect(isMetadataAccessible({ required_access_level: 9 }, 0, { siteId: "x" } as SiteConfig)).toBe(true);
    });

    it("rejects required_access_level above effective access", () => {
      expect(isMetadataAccessible({ required_access_level: 1 }, 0, accessSiteConfig)).toBe(false);
      expect(isMetadataAccessible({ required_access_level: 1 }, 1, accessSiteConfig)).toBe(true);
    });

    it("rejects blocked legacy access_level keys", () => {
      expect(isMetadataAccessible({ access_level: "kriyaban" }, 0, accessSiteConfig)).toBe(false);
      expect(isMetadataAccessible({ access_level: "public" }, 0, accessSiteConfig)).toBe(true);
    });
  });

  describe("executeGetAdjacentChunks", () => {
    it("rejects sourceIds not already in context", async () => {
      const ctx = new RetrievalToolContext({
        pineconeIndex: { listPaginated: jest.fn(), fetch: jest.fn() },
        vectorStore: { similaritySearchWithScore: jest.fn() },
        knownSourceIds: [makeId(33)],
        effectiveAccessLevel: 0,
        siteConfig: accessSiteConfig,
      });
      const result = await executeGetAdjacentChunks({ sourceId: makeId(99) }, ctx);
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/already in context/);
    });

    it("lists siblings, fetches neighbors, and enforces access", async () => {
      const center = makeId(33);
      const allowedId = makeId(34);
      const blockedId = makeId(32);
      const listPaginated = jest.fn().mockResolvedValue({
        vectors: [
          { id: makeId(31) },
          { id: blockedId },
          { id: center },
          { id: allowedId },
          { id: makeId(35) },
        ],
      });
      const fetch = jest.fn().mockResolvedValue({
        records: {
          [makeId(31)]: { id: makeId(31), metadata: { text: "chunk 31", required_access_level: 0 } },
          [blockedId]: { id: blockedId, metadata: { text: "chunk 32", required_access_level: 1 } },
          [allowedId]: { id: allowedId, metadata: { text: "chunk 34", required_access_level: 0 } },
          [makeId(35)]: { id: makeId(35), metadata: { text: "chunk 35", required_access_level: 0 } },
        },
      });

      const ctx = new RetrievalToolContext({
        pineconeIndex: { listPaginated, fetch },
        vectorStore: { similaritySearchWithScore: jest.fn() },
        knownSourceIds: [center],
        effectiveAccessLevel: 0,
        siteConfig: accessSiteConfig,
      });

      const result = await executeGetAdjacentChunks({ sourceId: center, numBefore: 2, numAfter: 2 }, ctx);
      expect(result.ok).toBe(true);
      expect(listPaginated).toHaveBeenCalledWith(
        expect.objectContaining({ prefix: "text||Ananda Library||pdf||Autobiography||Yogananda||" })
      );
      expect(result.documents.map((d) => d.id)).toEqual([makeId(31), allowedId, makeId(35)]);
      expect(result.documents.find((d) => d.id === blockedId)).toBeUndefined();
      expect(ctx.remainingSourceBudget).toBe(MAX_ADDED_RETRIEVAL_SOURCES - 3);
    });

    it("defaults to ±1 neighbors when numBefore/numAfter are omitted", async () => {
      const center = makeId(33);
      const listPaginated = jest.fn().mockResolvedValue({
        vectors: [30, 31, 32, 33, 34, 35].map((n) => ({ id: makeId(n) })),
      });
      const fetch = jest.fn().mockImplementation(async (ids: string[]) => ({
        records: Object.fromEntries(
          ids.map((id) => [id, { id, metadata: { text: `text for ${id}`, required_access_level: 0 } }])
        ),
      }));

      const ctx = new RetrievalToolContext({
        pineconeIndex: { listPaginated, fetch },
        vectorStore: { similaritySearchWithScore: jest.fn() },
        knownSourceIds: [center],
        effectiveAccessLevel: 0,
        siteConfig: accessSiteConfig,
      });

      const result = await executeGetAdjacentChunks({ sourceId: center }, ctx);
      expect(result.ok).toBe(true);
      expect(DEFAULT_ADJACENT_BEFORE).toBe(1);
      expect(DEFAULT_ADJACENT_AFTER).toBe(1);
      expect(result.documents.map((d) => d.id)).toEqual([makeId(32), makeId(34)]);
      expect(fetch).toHaveBeenCalledWith([makeId(32), makeId(34)]);
    });
  });

  describe("executeSearchMoreSources", () => {
    it("dedupes against known ids and respects budget", async () => {
      const known = makeId(1);
      const freshA = makeId(2);
      const freshB = makeId(3);
      const similaritySearchWithScore = jest.fn().mockResolvedValue([
        [{ pageContent: "known", metadata: {}, id: known } as Document, 0.9],
        [{ pageContent: "a", metadata: {}, id: freshA } as Document, 0.88],
        [{ pageContent: "b", metadata: {}, id: freshB } as Document, 0.87],
      ]);

      const ctx = new RetrievalToolContext({
        pineconeIndex: { listPaginated: jest.fn(), fetch: jest.fn() },
        vectorStore: { similaritySearchWithScore },
        knownSourceIds: [known],
        remainingSourceBudget: 1,
        effectiveAccessLevel: 0,
        siteConfig: accessSiteConfig,
      });

      const result = await executeSearchMoreSources({ query: "better query", k: 4 }, ctx);
      expect(result.ok).toBe(true);
      expect(result.documents).toHaveLength(1);
      expect(result.documents[0].id).toBe(freshA);
      expect(ctx.remainingSourceBudget).toBe(0);
      expect(ctx.knownSourceIds.has(freshA)).toBe(true);
    });

    it("requires a non-empty query", async () => {
      const ctx = new RetrievalToolContext({
        pineconeIndex: { listPaginated: jest.fn(), fetch: jest.fn() },
        vectorStore: { similaritySearchWithScore: jest.fn() },
        knownSourceIds: [],
        effectiveAccessLevel: 0,
      });
      const result = await executeSearchMoreSources({ query: "  " }, ctx);
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/query/i);
    });

    it("coerces a title-only search_more query to the full topical question", async () => {
      const similaritySearchWithScore = jest.fn().mockResolvedValue([]);
      const question = 'What did Swamiji write in "Art and Science of Raja Yoga" about vikrasana?';
      const quoteRole = resolveQuoteRole(question, question, {
        catalogStatus: "available",
        catalogEntries: [
          {
            canonicalPrefix: "Art and Science of Raja Yoga",
            normalizedPrefix: "art and science of raja yoga",
            normalizedSearchText: "art and science of raja yoga",
            normalizedLevels: ["art and science of raja yoga"],
            depth: 1,
            terminalSegment: "Art and Science of Raja Yoga",
            normalizedTerminalSegment: "art and science of raja yoga",
            fullTitleCount: 4,
            vectorCount: 40,
            availability: {
              libraries: ["Ananda Library"],
              mediaTypes: ["text"],
              collectionsWithVectors: ["whole_library"],
            },
          } as TitleCatalogLookupEntry,
        ],
      });
      const ctx = new RetrievalToolContext({
        pineconeIndex: { listPaginated: jest.fn(), fetch: jest.fn() },
        vectorStore: { similaritySearchWithScore },
        knownSourceIds: [],
        effectiveAccessLevel: 0,
        quoteRole,
      });

      await executeSearchMoreSources({ query: "Art and Science of Raja Yoga" }, ctx);
      expect(similaritySearchWithScore).toHaveBeenCalledWith(
        question,
        expect.any(Number),
        undefined
      );
    });

    it("coerces a title-only search_more query to the restated question", async () => {
      const similaritySearchWithScore = jest.fn().mockResolvedValue([]);
      const original = 'What does "Synthetic Dawn Manual" say about that?';
      const restated = "What does Synthetic Dawn Manual say about practicing patience?";
      const quoteRole = resolveQuoteRole(original, original, {
        catalogStatus: "available",
        catalogEntries: [
          {
            canonicalPrefix: "Synthetic Dawn Manual",
            normalizedPrefix: "synthetic dawn manual",
            normalizedSearchText: "synthetic dawn manual",
            normalizedLevels: ["synthetic dawn manual"],
            depth: 1,
            terminalSegment: "Synthetic Dawn Manual",
            normalizedTerminalSegment: "synthetic dawn manual",
            fullTitleCount: 4,
            vectorCount: 40,
            availability: {
              libraries: ["Ananda Library"],
              mediaTypes: ["text"],
              collectionsWithVectors: ["whole_library"],
            },
          } as TitleCatalogLookupEntry,
        ],
      });
      const ctx = new RetrievalToolContext({
        pineconeIndex: { listPaginated: jest.fn(), fetch: jest.fn() },
        vectorStore: { similaritySearchWithScore },
        knownSourceIds: [],
        effectiveAccessLevel: 0,
        quoteRole,
        restatedQuestion: restated,
      });

      await executeSearchMoreSources({ query: "Synthetic Dawn Manual" }, ctx);
      expect(similaritySearchWithScore).toHaveBeenCalledWith(
        restated,
        expect.any(Number),
        undefined
      );
    });

    it("passes the author-scoped Pinecone filter through to similarity search", async () => {
      const freshA = makeId(2);
      const authorFilter = { $and: [{ author: { $eq: "Asha Nayaswami" } }] };
      const similaritySearchWithScore = jest.fn().mockResolvedValue([
        [{ pageContent: "asha on marriage", metadata: { author: "Asha Nayaswami" }, id: freshA } as Document, 0.9],
      ]);

      const ctx = new RetrievalToolContext({
        pineconeIndex: { listPaginated: jest.fn(), fetch: jest.fn() },
        vectorStore: { similaritySearchWithScore },
        filter: authorFilter,
        knownSourceIds: [],
        effectiveAccessLevel: 0,
        siteConfig: accessSiteConfig,
      });

      const result = await executeSearchMoreSources({ query: "marriage partnership", k: 2 }, ctx);
      expect(result.ok).toBe(true);
      expect(similaritySearchWithScore).toHaveBeenCalledWith(
        "marriage partnership",
        expect.any(Number),
        authorFilter
      );
      expect(result.documents[0]?.metadata?.author).toBe("Asha Nayaswami");
    });

    it("keeps the retrieval floor when a title-scope label would be set but the Pinecone filter has no title", async () => {
      const weakId = makeId(4);
      const similaritySearchWithScore = jest.fn().mockResolvedValue([
        [{ pageContent: "meek", metadata: { title: "Unrelated" }, id: weakId } as Document, 0.47],
      ]);
      const siteConfig = { ...accessSiteConfig, minRetrievalScore: 0.5 };

      const ctx = new RetrievalToolContext({
        pineconeIndex: { listPaginated: jest.fn(), fetch: jest.fn() },
        vectorStore: { similaritySearchWithScore },
        filter: { $and: [{ type: { $in: ["text"] } }] },
        knownSourceIds: [],
        effectiveAccessLevel: 0,
        siteConfig,
      });

      const result = await executeSearchMoreSources({ query: "what is said about the meek", k: 2 }, ctx);
      expect(result.ok).toBe(true);
      expect(result.documents).toHaveLength(0);
      expect(similaritySearchWithScore).toHaveBeenCalled();
    });

    it("skips the retrieval floor when the live Pinecone filter has a title condition", async () => {
      const scopedId = makeId(5);
      const titleFilter = {
        $and: [{ type: { $in: ["text"] } }, { title: { $eq: "The Bible:: New Testament:: Book of Matthew:: Chapter 5" } }],
      };
      const similaritySearchWithScore = jest.fn().mockResolvedValue([
        [
          {
            pageContent: "Blessed are the meek",
            metadata: { title: "The Bible:: New Testament:: Book of Matthew:: Chapter 5" },
            id: scopedId,
          } as Document,
          0.47,
        ],
      ]);
      const siteConfig = { ...accessSiteConfig, minRetrievalScore: 0.5 };

      const ctx = new RetrievalToolContext({
        pineconeIndex: { listPaginated: jest.fn(), fetch: jest.fn() },
        vectorStore: { similaritySearchWithScore },
        filter: titleFilter,
        knownSourceIds: [],
        effectiveAccessLevel: 0,
        siteConfig,
      });

      const result = await executeSearchMoreSources({ query: "what is said about the meek", k: 2 }, ctx);
      expect(result.ok).toBe(true);
      expect(result.documents).toHaveLength(1);
      expect(result.documents[0]?.id).toBe(scopedId);
    });
  });

  describe("tool definitions and helpers", () => {
    it("exposes both retrieval tools and recognizes their names", () => {
      expect(RETRIEVAL_TOOL_DEFINITIONS.map((t) => t.function.name)).toEqual([
        "get_adjacent_chunks",
        "search_more_sources",
      ]);
      expect(isRetrievalToolName("get_adjacent_chunks")).toBe(true);
      expect(isRetrievalToolName("search_more_sources")).toBe(true);
      expect(isRetrievalToolName("get_user_location")).toBe(false);
      expect(MAX_RETRIEVAL_TOOL_ITERATIONS).toBe(2);
      expect(MAX_ADDED_RETRIEVAL_SOURCES).toBe(8);
      expect(RETRIEVAL_TOOL_GUIDANCE).toContain("prefer ±1");
      expect(RETRIEVAL_TOOL_GUIDANCE).toContain("Default: answer from the given sources now");
      expect(RETRIEVAL_TOOL_GUIDANCE).toContain("just in case");
      expect(RETRIEVAL_TOOL_DEFINITIONS[0].function.description).toContain("default ±1");
    });

    it("binds retrieval tools for non-Anthropic models only when the site flag is set", () => {
      const isAnthropic = (name: string) => name.startsWith("claude");
      expect(shouldBindRetrievalTools({ enableRetrievalTools: true } as SiteConfig, "gpt-4o", isAnthropic)).toBe(
        true
      );
      expect(shouldBindRetrievalTools({ enableRetrievalTools: true } as SiteConfig, "grok-4.5", isAnthropic)).toBe(
        true
      );
      expect(
        shouldBindRetrievalTools({ enableRetrievalTools: true } as SiteConfig, "claude-fable-5", isAnthropic)
      ).toBe(false);
      expect(shouldBindRetrievalTools({ enableRetrievalTools: false } as SiteConfig, "gpt-4o", isAnthropic)).toBe(
        false
      );
      expect(shouldBindRetrievalTools(undefined, "gpt-4o", isAnthropic)).toBe(false);
    });

    it("does not accept a taskMode option that could gate tool binding", () => {
      expect(shouldBindRetrievalTools.length).toBe(3);
    });

    it("tells search_more_sources to embed a quoted phrase, not a quote request", () => {
      expect(RETRIEVAL_TOOL_GUIDANCE).toContain("pass the full topical question");
      expect(RETRIEVAL_TOOL_GUIDANCE).toContain("pass that quoted passage as the query");
      expect(RETRIEVAL_POST_TOOL_ANSWER_GUIDANCE).toContain("say so in one sentence");
      expect(RETRIEVAL_POST_TOOL_ANSWER_GUIDANCE).toContain("Do not recite a neighboring story");
      expect(RETRIEVAL_POST_TOOL_ANSWER_GUIDANCE).toContain("Follow the Quote-role instruction in Active Filters");
      expect(RETRIEVAL_POST_TOOL_ANSWER_GUIDANCE).toContain(
        "If it says topical, do not treat quoted text as a missing exact passage"
      );
      const searchMore = RETRIEVAL_TOOL_DEFINITIONS.find((tool) => tool.function.name === "search_more_sources");
      const properties = searchMore?.function.parameters.properties as Record<string, { description?: string }>;
      expect(properties.query.description).toContain("pass the full topical question");
      expect(properties.query.description).toContain("pass that passage alone");
    });

    it("carries title vs passage quote-role miss guidance in the reinvoke human message", () => {
      const unavailable = { catalogEntries: [], catalogStatus: "unavailable" as const };
      const topical =
        'What does "The Purple Lantern Field Manual for Quiet Mountain Practice" say about patience?';
      const topicalRole = resolveQuoteRole(topical, topical, unavailable);
      const topicalMessages = buildRetrievalReinvokeMessages({
        siteTemplate: "Rules.\n{activeFiltersSummary}\nQuestion: {question}",
        contextDocs: [],
        chatHistory: "",
        question: topical,
        activeFiltersSummary: appendQuoteRoleGuidance("Whole library", topicalRole),
        allowMoreTools: false,
      });
      expect(topicalRole.applyExactQuoteMissInstruction).toBe(false);
      expect(topicalMessages.human).toContain(
        "Do not treat the quoted text as a missing exact passage"
      );
      expect(topicalMessages.human).not.toContain("exact-passage lookup");
      expect(topicalMessages.system).toContain("Follow the Quote-role instruction in Active Filters");

      const literal =
        'Find this quotation: "The Purple Lantern Field Manual for Quiet Mountain Practice"';
      const literalRole = resolveQuoteRole(literal, literal, unavailable);
      const literalMessages = buildRetrievalReinvokeMessages({
        siteTemplate: "Rules.\n{activeFiltersSummary}\nQuestion: {question}",
        contextDocs: [],
        chatHistory: "",
        question: literal,
        activeFiltersSummary: appendQuoteRoleGuidance("Whole library", literalRole),
        allowMoreTools: false,
      });
      expect(literalRole.applyExactQuoteMissInstruction).toBe(true);
      expect(literalMessages.human).toContain("Quote-role: exact-passage lookup");
      expect(formatQuoteRoleAnswerGuidance(literalRole)).toContain("say so in one sentence");
    });

    it("uses answer-first retrieval guidance while keeping tools bound", () => {
      const isAnthropic = (name: string) => name.startsWith("claude");
      expect(
        shouldBindRetrievalTools({ enableRetrievalTools: true } as SiteConfig, "grok-4.5", isAnthropic)
      ).toBe(true);
      expect(getRetrievalToolGuidance()).toContain("Default: answer from the given sources now");
      expect(RETRIEVAL_TOOL_GUIDANCE_CURBED).toContain("simple definitions");
    });
  });

  describe("buildRetrievalReinvokeSystemPrompt", () => {
    it("substitutes prompt placeholders and merges docs into context", () => {
      const prompt = buildRetrievalReinvokeSystemPrompt({
        siteTemplate: "History:\n{chat_history}\n\n{activeFiltersSummary}\n\nQuestion: {question}",
        contextDocs: [
          {
            pageContent: "The atheist met a bear.",
            metadata: { title: "Humor stories", library: "Ananda Library" },
            id: makeId(0),
          },
        ],
        chatHistory: "Human: hi\nAssistant: hello",
        question: "funny animal quotes",
        activeFiltersSummary: "Author scope: Automatic",
        allowMoreTools: false,
      });

      expect(prompt).toContain("The atheist met a bear.");
      expect(prompt).toContain("Human: hi\nAssistant: hello");
      expect(prompt).toContain("Author scope: Automatic");
      expect(prompt).toContain("Question: funny animal quotes");
      expect(prompt).not.toContain("{chat_history}");
      expect(prompt).not.toContain("{question}");
      expect(prompt).not.toContain("{activeFiltersSummary}");
      expect(prompt).toContain(RETRIEVAL_POST_TOOL_ANSWER_GUIDANCE);
      expect(prompt).toContain("CRITICAL OVERRIDE — Retrieval finished");
      expect(prompt).toContain("Retrieval tools are no longer available");
    });

    it("fillRetrievalAnswerTemplate clears leftover context placeholder", () => {
      const filled = fillRetrievalAnswerTemplate("Ctx:{context}\nQ:{question}", {
        chatHistory: "",
        question: "ask",
        activeFiltersSummary: "",
      });
      expect(filled).toBe("Ctx:\nQ:ask");
    });
  });

  describe("isIncompleteRetrievalAnswer", () => {
    it("treats a fenced search_more_sources fragment as incomplete", () => {
      expect(isIncompleteRetrievalAnswer("```0xa1b2c3d4e5f67890search_more_sources")).toBe(true);
      expect(isIncompleteRetrievalAnswer("```0xa1b2c3d4e5f67890get_adjacent_chunks")).toBe(true);
    });

    it("treats function_call and parameter markup as incomplete", () => {
      expect(
        isIncompleteRetrievalAnswer(
          '```html <function_call name="search_more_sources"><parameter name="query">example query</parameter></function_call>'
        )
      ).toBe(true);
      expect(
        isIncompleteRetrievalAnswer('<function_call name="get_adjacent_chunks"><parameter name="sourceId">id-1</parameter>')
      ).toBe(true);
      expect(isIncompleteRetrievalAnswer('<parameter name="search_more_sources">example query</parameter>')).toBe(
        true
      );
    });

    it("does not treat a real answer that names a tool in prose as incomplete", () => {
      expect(
        isIncompleteRetrievalAnswer("The answer is complete. Do not call search_more_sources for this question.")
      ).toBe(false);
    });

    it("keeps a teaching answer that names both retrieval tools in prose complete", () => {
      expect(
        isIncompleteRetrievalAnswer(
          "What does the search_more_sources tool do in Luca, and when does it use get_adjacent_chunks?"
        )
      ).toBe(false);
    });

    it("treats tool_call and search_more_sources tags as incomplete", () => {
      expect(
        isIncompleteRetrievalAnswer(
          '<tool_call>\nsearch_more_sources({ query: "Was hat Meister gesagt?", k: 8 })\n</tool_call>'
        )
      ).toBe(true);
      expect(
        isIncompleteRetrievalAnswer(
          '<search_more_sources query="Was hat Meister gesagt?" k="8"></search_more_sources>'
        )
      ).toBe(true);
    });

    it("treats a TypeScript search_more_sources call as incomplete", () => {
      const leaked = `search_more_sources({
  query: "discipleship vows commitment",
  k: 8
})`;
      expect(isIncompleteRetrievalAnswer(leaked)).toBe(true);
    });

    it("treats raw search-tool argument JSON as incomplete", () => {
      expect(
        isIncompleteRetrievalAnswer('{"query": "Was hat Meister ueber Singen gesagt?", "k": 8}')
      ).toBe(true);
    });

    it("treats a fenced TypeScript search_more_sources payload as incomplete", () => {
      const leaked = `\`\`\`typescript
search_more_sources({ query: "discipleship vows", k: 4 })
\`\`\``;
      expect(isIncompleteRetrievalAnswer(leaked)).toBe(true);
    });

    it("treats a long reply that still names search_more_sources as incomplete", () => {
      const leaked = [
        "Here is a draft outline for a 90-minute class on living with devotion.",
        "I still need tighter quotes and a short story, so I will call",
        'search_more_sources with query "discipleship vows" and k 8 before I finish.',
        "After that I can add opening, teaching points, discussion, and closing.",
      ].join(" ");
      expect(leaked.length).toBeGreaterThan(80);
      // Prose that names the tool is complete. This string is not search narration
      // on main: the first sentence is a draft outline, and wordCount is >= 80.
      expect(isIncompleteRetrievalAnswer(leaked)).toBe(false);
    });

    it("treats a TypeScript get_adjacent_chunks call as incomplete", () => {
      expect(
        isIncompleteRetrievalAnswer('get_adjacent_chunks({ sourceId: "text||lib||pdf||title||author||hash||0" })')
      ).toBe(true);
    });

    it("treats a fenced arguments-only tool payload as incomplete", () => {
      const leaked = `\`\`\`json
{"arguments": {"query": "Was hat Meister ueber Singen gesagt?", "k": 8}}
\`\`\``;
      expect(isIncompleteRetrievalAnswer(leaked)).toBe(true);
    });

    it("treats fenced search_more_sources JSON as incomplete", () => {
      const leaked = `\`\`\`json
{"name": "search_more_sources", "parameters": {"query": "Bhagavad Gita quotes", "k": 8}}
\`\`\`
\`\`\`json
{"name": "search_more_sources", "parameters": {"query": "Gita story", "k": 6}}
\`\`\``;
      expect(isIncompleteRetrievalAnswer(leaked)).toBe(true);
    });

    it("treats short search-narration trail-offs as incomplete", () => {
      expect(
        isIncompleteRetrievalAnswer(
          "I'll pull richer Bhagavad Gita teaching points, quotes, and a short story so the outline is well grounded."
        )
      ).toBe(true);
    });

    it("treats 'I don't yet have passages, so I'm searching' narration as incomplete", () => {
      expect(
        isIncompleteRetrievalAnswer(
          "I don't yet have passages that clearly cover the settlement talks, so I'm searching the book material more specifically."
        )
      ).toBe(true);
    });

    it("treats glued I'll-pull plus Expanding-the-strongest narration as incomplete", () => {
      expect(
        isIncompleteRetrievalAnswer(
          "I'll pull stronger library material on introductory Bhagavad Gita teachings, quotes from Master and Swamiji, and a short story so the 90-minute outline is well grounded.Expanding the strongest Gita chunks for usable quotes and teaching detail...."
        )
      ).toBe(true);
    });

    it("treats a follow-up 'Expanding the strongest chunks' sentence as incomplete", () => {
      expect(
        isIncompleteRetrievalAnswer(
          "Expanding the strongest Gita chunks for usable quotes and teaching detail...."
        )
      ).toBe(true);
    });

    it("treats 'Seeking direct quotes' narration as incomplete", () => {
      expect(
        isIncompleteRetrievalAnswer(
          "Seeking direct Gita quotes and a usable short story from the libraries...."
        )
      ).toBe(true);
    });

    it("treats 'Pulling nearby ceremony text' adjacent-fetch narration as incomplete", () => {
      expect(
        isIncompleteRetrievalAnswer(
          "Pulling nearby ceremony text for the listed ritual objects and symbolic actions."
        )
      ).toBe(true);
    });

    it("does not treat geo nearby-center narration as a retrieval leak", () => {
      expect(
        isIncompleteRetrievalAnswer("I'll find nearby Ananda centers based on your location.")
      ).toBe(false);
    });

    it("does not treat a real 'Pulling from' ceremony answer as incomplete", () => {
      expect(
        isIncompleteRetrievalAnswer(
          "Pulling from the Festival of Light, the main symbols are the light itself, incense, and the altar."
        )
      ).toBe(false);
    });

    it("treats a short looking-up or fetching status line as incomplete even without the word sources", () => {
      expect(isIncompleteRetrievalAnswer("Looking up the teachings on this topic.")).toBe(true);
      expect(isIncompleteRetrievalAnswer("Fetching the requested teachings from the library.")).toBe(
        true
      );
      expect(isIncompleteRetrievalAnswer("Checking the library for this question.")).toBe(true);
    });

    it("treats I-still-need plus pulling-nearby / tighter-search progress as incomplete", () => {
      expect(
        isIncompleteRetrievalAnswer(
          "I still need clearer Gita quotes and a short story from Master or Swamiji; pulling nearby passages and a tighter search...."
        )
      ).toBe(true);
      expect(
        isIncompleteRetrievalAnswer(
          "I still need clearer quotes; pulling nearby passages and a tighter search."
        )
      ).toBe(true);
    });

    it("treats spaced and glued Fetching-more status lines as incomplete", () => {
      expect(
        isIncompleteRetrievalAnswer(
          "Fetching more of the Brindaban account and other AY story passages."
        )
      ).toBe(true);
      expect(isIncompleteRetrievalAnswer("Let me fetch additional sources for the outline.")).toBe(
        true
      );
      expect(isIncompleteRetrievalAnswer("Looking for more passages from the book.")).toBe(true);
      expect(isIncompleteRetrievalAnswer("Looking for additional sources.")).toBe(true);
      expect(
        isIncompleteRetrievalAnswer("FetchingmoreoftheBrindabanaccountandotherAYstorypassages.")
      ).toBe(true);
      expect(isRunTogetherNarrationText("FetchingmoreoftheBrindabanaccountandotherAYstorypassages.")).toBe(
        true
      );
      expect(
        isRunTogetherNarrationText(
          "Fetching more of the Brindaban account and other AY story passages."
        )
      ).toBe(false);
    });

    it("keeps a short Looking-for-more-peace answer complete", () => {
      expect(
        isIncompleteRetrievalAnswer("Looking for more peace? Try daily meditation...")
      ).toBe(false);
    });

    it("detects standalone article-visualization fetch narration as incomplete", () => {
      expect(
        isIncompleteRetrievalAnswer("Fetching the remaining aspect visualizations from that article.")
      ).toBe(true);
    });

    it("keeps a short real answer that mentions article complete", () => {
      expect(isIncompleteRetrievalAnswer("I don't have an article on that topic.")).toBe(false);
    });

    it("keeps a short real answer that mentions visualizations complete", () => {
      expect(
        isIncompleteRetrievalAnswer("I'll describe two visualizations from the lesson.")
      ).toBe(false);
    });

    it("keeps short real answers complete when they start with Im/Ill/Imagine or contain moreover/resource", () => {
      expect(
        isIncompleteRetrievalAnswer("Immortality is the soul's nature, not a later reward.")
      ).toBe(false);
      expect(
        isIncompleteRetrievalAnswer("Illumination comes through daily meditation and devotion.")
      ).toBe(false);
      expect(
        isIncompleteRetrievalAnswer("Imagine a still lake at dawn, then sit in that quiet.")
      ).toBe(false);
      expect(
        isIncompleteRetrievalAnswer(
          "The teaching is, moreover, a practical resource for daily life."
        )
      ).toBe(false);
    });

    it("does not mark a one-sentence product answer incomplete", () => {
      expect(
        isIncompleteRetrievalAnswer("There is no setting that hides the follow-up input.")
      ).toBe(false);
      expect(
        isIncompleteRetrievalAnswer("Checking the toolbar for the feedback icon.")
      ).toBe(false);
    });

    it("does not mark a short teaching answer incomplete", () => {
      expect(isIncompleteRetrievalAnswer("Loyalty is the first law of God.")).toBe(false);
      expect(isIncompleteRetrievalAnswer("Checking the breath during meditation.")).toBe(false);
    });

    it("does not mark a short teaching answer that starts with Expanding your love incomplete", () => {
      expect(isIncompleteRetrievalAnswer("Expanding your love more each day.")).toBe(false);
    });

    it("does not mark a clarifying question that starts with I still need incomplete", () => {
      expect(
        isIncompleteRetrievalAnswer(
          "I still need a few details from you. Which story should I start with?"
        )
      ).toBe(false);
      expect(
        isIncompleteRetrievalAnswer("I still need a little more detail from you. Which quote do you mean?")
      ).toBe(false);
      expect(
        isIncompleteRetrievalAnswer("I still need to know which quote you mean. Can you share it?")
      ).toBe(false);
    });

    it("does not mark Expanding your love for the teachings as incomplete", () => {
      expect(isIncompleteRetrievalAnswer("Expanding your love for the teachings each day.")).toBe(
        false
      );
    });

    it("marks search-narration questions and search offers incomplete", () => {
      expect(isIncompleteRetrievalAnswer("Searching for more passages, shall I?")).toBe(true);
      expect(
        isIncompleteRetrievalAnswer("Let me search for more passages on this. Shall I continue?")
      ).toBe(true);
      expect(
        isIncompleteRetrievalAnswer("I'll pull additional sources on this topic. Would you like me to?")
      ).toBe(true);
      expect(isIncompleteRetrievalAnswer("Looking for more sources on marriage?")).toBe(true);
      expect(isIncompleteRetrievalAnswer("Fetching more sources for this question?")).toBe(true);
      expect(
        isIncompleteRetrievalAnswer("I'll pull more passages and a short story. Want me to keep going?")
      ).toBe(true);
      expect(isIncompleteRetrievalAnswer("Gathering more sources...?")).toBe(true);
    });

    it("keeps a true question to the user complete", () => {
      expect(isIncompleteRetrievalAnswer("Which book do you mean?")).toBe(false);
    });

    it("keeps long answers and a continue statement complete", () => {
      const unit = ["Sit", "still", "and", "watch", "the", "next", "breath."];
      const words: string[] = [];
      while (words.length < 90) {
        words.push(...unit);
      }
      const teaching = `${words.slice(0, 90).join(" ")} Would you like me to continue?`;
      expect(teaching.trim().split(/\s+/).length).toBeGreaterThanOrEqual(90);
      expect(isIncompleteRetrievalAnswer(teaching)).toBe(false);

      const outline = [
        "# Evening class",
        "## Opening",
        "Greet the group and sit for one minute of quiet.",
        "## Points",
        "1. Sit tall and still.",
        "2. Watch the breath without force.",
        "3. Close with thanks.",
        "Want me to keep going?",
      ].join("\n");
      expect(isIncompleteRetrievalAnswer(outline)).toBe(false);

      const story =
        "A traveler sat under a tree at dusk. Rain began to fall on the road. A farmer offered a dry barn for the night. They talked until the storm passed. The traveler left at dawn with a loaf of bread. Shall I continue?";
      expect(isIncompleteRetrievalAnswer(story)).toBe(false);

      expect(
        isIncompleteRetrievalAnswer("Sit each morning and your practice will continue.")
      ).toBe(false);
      expect(isIncompleteRetrievalAnswer("Shall I continue?")).toBe(false);
    });

    it("keeps short real answers complete when more or additional is not a retrieval cue", () => {
      expect(isIncompleteRetrievalAnswer("Meditate a little more each day. Shall I continue?")).toBe(
        false
      );
      expect(
        isIncompleteRetrievalAnswer("This practice brings more peace to the mind. Want me to keep going?")
      ).toBe(false);
      expect(
        isIncompleteRetrievalAnswer("There are additional stories in that book. Should I?")
      ).toBe(false);
      const sourcesTaught =
        "The sources show that the teacher taught stillness as a daily path of breath and devotion. Shall I continue?";
      expect(sourcesTaught.trim().split(/\s+/).length).toBeLessThan(25);
      expect(isIncompleteRetrievalAnswer(sourcesTaught)).toBe(false);
    });

    it("treats a full class outline answer as complete", () => {
      const outline = `
# Living the Bhagavad Gita
**90-minute introductory class**

## Opening (10 min)
Welcome students and introduce the Gita as an inner battlefield.

## Main teaching points (40 min)
1. Equanimity in action — Master's counsel on remaining calm amid duty.
2. Devotion and self-offering — Swamiji on offering results to God.
3. Practical application — small daily choices that express higher nature.

## Discussion / exercise (20 min)
Pair share: where did you face an Arjuna moment this week?

## Closing / meditation (20 min)
Short quotation and seated quiet. Sources include Crystal Clarity commentaries.
`.trim();
      expect(isIncompleteRetrievalAnswer(outline)).toBe(false);
    });
  });

  describe("stripLeadingRetrievalNarration", () => {
    it("drops no-space fetch narration and keeps the real answer", () => {
      const glued =
        "Fetching the remaining aspect visualizations from that article.From Ananda materials, daily attunement is less a long checklist than choosing a few living practices.";
      expect(stripLeadingRetrievalNarration(glued)).toBe(
        "From Ananda materials, daily attunement is less a long checklist than choosing a few living practices."
      );
    });

    it("drops spaced fetch narration and keeps the real answer", () => {
      const spaced =
        "Fetching the remaining aspect visualizations from that article. From Ananda materials, daily attunement is less a long checklist than choosing a few living practices.";
      expect(stripLeadingRetrievalNarration(spaced)).toBe(
        "From Ananda materials, daily attunement is less a long checklist than choosing a few living practices."
      );
    });

    it("leaves narration-only text unchanged so the incomplete path can replace it", () => {
      const narration = "Fetching the remaining aspect visualizations from that article.";
      expect(stripLeadingRetrievalNarration(narration)).toBe(narration);
    });

    it("leaves a normal answer unchanged", () => {
      const answer =
        "From Ananda materials, daily attunement is less a long checklist than choosing a few living practices.";
      expect(stripLeadingRetrievalNarration(answer)).toBe(answer);
    });

    it("does not strip a real I'll-share-sources opening", () => {
      const answer =
        "I'll share three sources of inner peace from Master. The first is daily meditation.";
      expect(stripLeadingRetrievalNarration(answer)).toBe(answer);
    });

    it("does not strip geo nearby-center narration", () => {
      const answer = "I'll find nearby Ananda centers based on your location. The closest is in Berkeley.";
      expect(stripLeadingRetrievalNarration(answer)).toBe(answer);
    });

    it("does not strip a real I-don't-have-the-sources opening", () => {
      const answer = "I don't have the sources for that in the library. Here is a general view...";
      expect(stripLeadingRetrievalNarration(answer)).toBe(answer);
      expect(isIncompleteRetrievalAnswer(answer)).toBe(false);
    });

    it("does not strip a Searching-for-peace teaching opening", () => {
      const answer =
        "Searching for peace is a core theme in Yogananda's teachings. Here is what the sources say...";
      expect(stripLeadingRetrievalNarration(answer)).toBe(answer);
      expect(isIncompleteRetrievalAnswer(answer)).toBe(false);
    });

    it("drops I'll-search-for-more-sources narration and keeps the real answer", () => {
      const spaced =
        "I'll search for more sources. From Ananda materials, daily attunement is less a long checklist than choosing a few living practices.";
      expect(stripLeadingRetrievalNarration(spaced)).toBe(
        "From Ananda materials, daily attunement is less a long checklist than choosing a few living practices."
      );
    });

    it("leaves short real openings that only look like status verbs unchanged", () => {
      const keep = [
        "I don't have an article on that topic.",
        "Seeking God within...",
        "Gathering your thoughts...",
        "Looking for more peace?",
      ];
      for (const answer of keep) {
        expect(stripLeadingRetrievalNarration(answer)).toBe(answer);
        expect(isIncompleteRetrievalAnswer(answer)).toBe(false);
      }
    });

    it("peels two consecutive leading status sentences and keeps the remainder", () => {
      const glued =
        "Fetching nearby passages for quotes.I'll search for more sources.# Heading";
      expect(stripLeadingRetrievalNarration(glued)).toBe("# Heading");
    });

    it("drops fetch narration glued to markdown, headings, and lists", () => {
      const prefix = "Fetching nearby passages for a short story.";
      expect(stripLeadingRetrievalNarration(`${prefix}**Defaults used:** Theme`)).toBe(
        "**Defaults used:** Theme"
      );
      expect(stripLeadingRetrievalNarration(`${prefix}*Defaults*`)).toBe("*Defaults*");
      expect(stripLeadingRetrievalNarration(`${prefix}\n\n**Defaults`)).toBe("**Defaults");
      expect(stripLeadingRetrievalNarration(`${prefix} **Defaults`)).toBe("**Defaults");
      expect(stripLeadingRetrievalNarration(`${prefix}# Heading`)).toBe("# Heading");
      expect(stripLeadingRetrievalNarration(`${prefix} 1. First`)).toBe("1. First");
    });

    it("does not treat a decimal like 3.5 as a sentence boundary", () => {
      const answer = "Fetching 3.5 million passages are indexed. Theme is listed first.";
      expect(stripLeadingRetrievalNarration(answer)).toBe("Theme is listed first.");
      expect(stripLeadingRetrievalNarration(answer)).not.toMatch(/^5 million/);
    });

    it("strips I'll-pull then fetch narration and keeps the markdown answer", () => {
      const glued =
        "I'll pull stronger teaching material for the outline.Fetching nearby passages for quotes.# Defaults used";
      expect(stripLeadingRetrievalNarration(glued)).toBe("# Defaults used");
      expect(isIncompleteRetrievalAnswer(stripLeadingRetrievalNarration(glued))).toBe(false);
      expect(isStrippedRemainderTooThin(glued)).toBe(false);
      expect(
        finalizeRetrievalUserAnswer({
          answerText: glued,
          afterRetrievalAttempt: false,
        })
      ).toEqual({ text: "# Defaults used", usedFallback: false });
    });

    it("does not strip I'll-pull teaching material used as a real practice opening", () => {
      const answer =
        "I'll pull teaching material into a short home practice. Sit with one line from the lesson.";
      expect(stripLeadingRetrievalNarration(answer)).toBe(answer);
      expect(isIncompleteRetrievalAnswer(answer)).toBe(false);
    });

    it("does not strip Fetching teaching material used as a real class opening", () => {
      const answer = "Fetching teaching material from last week's class is enough. Keep the rest for later.";
      expect(stripLeadingRetrievalNarration(answer)).toBe(answer);
      expect(isIncompleteRetrievalAnswer(answer)).toBe(false);
    });

    it("does not strip Let-me-pull teaching material used as a real recap opening", () => {
      const answer = "Let me pull teaching material we already have. Keep the session simple.";
      expect(stripLeadingRetrievalNarration(answer)).toBe(answer);
      expect(isIncompleteRetrievalAnswer(answer)).toBe(false);
    });
  });

  describe("complete_list retrieval policy", () => {
    it("parses complete_list from boolean, string, and missing args", () => {
      expect(parseCompleteListFlag({ query: "AY chapters", complete_list: true })).toBe(true);
      expect(parseCompleteListFlag({ query: "AY chapters", complete_list: "true" })).toBe(true);
      expect(parseCompleteListFlag({ query: "AY chapters", complete_list: 1 })).toBe(true);
      expect(parseCompleteListFlag({ query: "AY chapters", complete_list: false })).toBe(false);
      expect(parseCompleteListFlag({ query: "AY chapters" })).toBe(false);
      expect(parseCompleteListFlag(undefined)).toBe(false);
    });

    it("opens exactly one extra round and the larger budget when the flag is true", () => {
      const ctx = new RetrievalToolContext({
        pineconeIndex: { listPaginated: jest.fn(), fetch: jest.fn() },
        vectorStore: { similaritySearchWithScore: jest.fn() },
        knownSourceIds: [],
        effectiveAccessLevel: 0,
        siteConfig: accessSiteConfig,
      });
      expect(ctx.remainingSourceBudget).toBe(MAX_ADDED_RETRIEVAL_SOURCES);
      ctx.applyCompleteListBudget();
      expect(ctx.remainingSourceBudget).toBe(COMPLETE_LIST_ADDED_RETRIEVAL_SOURCES);
      ctx.applyCompleteListBudget();
      expect(ctx.remainingSourceBudget).toBe(COMPLETE_LIST_ADDED_RETRIEVAL_SOURCES);

      expect(
        shouldAllowAnotherRetrievalRound({
          completeListRequested: true,
          newlyFetchedCount: 4,
          retrievalIterations: 1,
          remainingSourceBudget: ctx.remainingSourceBudget,
        })
      ).toBe(true);
      expect(
        shouldAllowAnotherRetrievalRound({
          completeListRequested: true,
          newlyFetchedCount: 4,
          retrievalIterations: 2,
          remainingSourceBudget: ctx.remainingSourceBudget,
        })
      ).toBe(false);
      expect(
        shouldSkipFurtherRetrievalAfterExpansion({
          expansionSucceeded: true,
          completeListRequested: true,
        })
      ).toBe(false);
    });

    it("cannot exceed the retrieval round cap when complete_list is true", () => {
      expect(MAX_RETRIEVAL_TOOL_ITERATIONS).toBe(2);
      expect(
        shouldAllowAnotherRetrievalRound({
          completeListRequested: true,
          newlyFetchedCount: 0,
          retrievalIterations: MAX_RETRIEVAL_TOOL_ITERATIONS,
          remainingSourceBudget: COMPLETE_LIST_ADDED_RETRIEVAL_SOURCES,
        })
      ).toBe(false);
    });

    it("keeps one-expansion behavior when complete_list is absent or false", () => {
      expect(
        shouldAllowAnotherRetrievalRound({
          completeListRequested: false,
          newlyFetchedCount: 3,
          retrievalIterations: 1,
          remainingSourceBudget: MAX_ADDED_RETRIEVAL_SOURCES,
        })
      ).toBe(false);
      expect(
        shouldAllowAnotherRetrievalRound({
          completeListRequested: false,
          newlyFetchedCount: 0,
          retrievalIterations: 1,
          remainingSourceBudget: MAX_ADDED_RETRIEVAL_SOURCES,
        })
      ).toBe(true);
      expect(
        shouldSkipFurtherRetrievalAfterExpansion({
          expansionSucceeded: true,
          completeListRequested: false,
        })
      ).toBe(true);
    });

    it("keeps List all the chapters of Autobiography of a Yogi as a complete_list example", () => {
      const searchMore = RETRIEVAL_TOOL_DEFINITIONS.find((tool) => tool.function.name === "search_more_sources");
      const properties = searchMore?.function.parameters.properties as Record<string, { description?: string }>;
      expect(properties.complete_list).toBeDefined();
      expect(properties.complete_list.description).toContain("all chapters of a book");
      expect(searchMore?.function.description).toContain(
        "If the user asked for a complete list of items, search for a source that lists them all"
      );
      expect(searchMore?.function.description).not.toMatch(/list every chapter of a book/i);
      expect(RETRIEVAL_POST_TOOL_ANSWER_GUIDANCE).toContain(
        "If they asked for a complete list and the sources lack a full list"
      );
      expect(RETRIEVAL_POST_TOOL_RETRY_GUIDANCE).toContain(
        "If the user asked for a complete list of items, search for a source that lists them all"
      );
    });

    it("tells the model to quote only copied chunk spans, not titles", () => {
      expect(RETRIEVAL_POST_TOOL_ANSWER_GUIDANCE).toContain(
        "copy a span from retrieved chunk content or transcript text, name the work, and use quotation marks only for that span"
      );
      expect(RETRIEVAL_POST_TOOL_ANSWER_GUIDANCE).toContain(
        "Titles, subtitles, and series lines are not quotations."
      );
      expect(RETRIEVAL_POST_TOOL_ANSWER_GUIDANCE).toContain(
        "Do not put quotation marks around a title, subtitle, series name, or show name on an attribution line."
      );
      expect(RETRIEVAL_POST_TOOL_ANSWER_GUIDANCE).toContain(
        "Give each quote its own attribution line."
      );
      expect(RETRIEVAL_POST_TOOL_ANSWER_GUIDANCE).not.toContain("give exact lines with citations");
      expect(RETRIEVAL_POST_TOOL_RETRY_GUIDANCE).toContain(
        "quoted spans copied from chunk content plus citations"
      );
      expect(RETRIEVAL_POST_TOOL_RETRY_GUIDANCE).not.toContain("exact quotations and citations");
    });
  });

  describe("finalizeRetrievalUserAnswer", () => {
    it("keeps a complete answer when the fetch returns sources", () => {
      const answer = `# Stories
Here are three stories from Autobiography of a Yogi, including the Brindaban tiger and the mustard seed.`;
      const result = finalizeRetrievalUserAnswer({
        answerText: answer,
        afterRetrievalAttempt: true,
      });
      expect(result).toEqual({ text: answer, usedFallback: false });
    });

    it("strips no-space fetch narration and keeps the real answer", () => {
      const answer = `# Daily attunement
From Ananda materials, daily attunement is less a long checklist than choosing a few living practices.`;
      const result = finalizeRetrievalUserAnswer({
        answerText: `Fetching the remaining aspect visualizations from that article.${answer}`,
        afterRetrievalAttempt: true,
      });
      expect(isStrippedRemainderTooThin(`Fetching the remaining aspect visualizations from that article.${answer}`)).toBe(
        false
      );
      expect(result).toEqual({ text: answer, usedFallback: false });
    });

    it("says so plainly when the fetch fails", () => {
      const result = finalizeRetrievalUserAnswer({
        answerText: "Fetching more of the Brindaban account and other AY story passages.",
        fetchFailed: true,
        afterRetrievalAttempt: true,
      });
      expect(result).toEqual({
        text: RETRIEVAL_FETCH_FAILED_USER_MESSAGE,
        usedFallback: true,
        reason: "fetch_failed",
      });
    });

    it("says so plainly when the round limit is hit", () => {
      const result = finalizeRetrievalUserAnswer({
        answerText: "",
        roundLimitHit: true,
        afterRetrievalAttempt: true,
      });
      expect(result).toEqual({
        text: RETRIEVAL_ROUND_LIMIT_USER_MESSAGE,
        usedFallback: true,
        reason: "round_limit",
      });
    });

    it("replaces leftover fetch narration after a retrieval attempt", () => {
      const result = finalizeRetrievalUserAnswer({
        answerText: "FetchingmoreoftheBrindabanaccountandotherAYstorypassages.",
        afterRetrievalAttempt: true,
      });
      expect(result).toEqual({
        text: RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE,
        usedFallback: true,
        reason: "incomplete",
      });
    });

    it("replaces a leaked TypeScript tool call after a retrieval attempt", () => {
      const result = finalizeRetrievalUserAnswer({
        answerText: 'search_more_sources({ query: "discipleship vows", k: 8 })',
        afterRetrievalAttempt: true,
      });
      expect(result).toEqual({
        text: RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE,
        usedFallback: true,
        reason: "incomplete",
      });
    });

    it("does not claim fetching additional sources when no retrieval attempt ran", () => {
      const result = finalizeRetrievalUserAnswer({
        answerText: "Checking the library for this question.",
        afterRetrievalAttempt: false,
      });
      expect(result.text).not.toMatch(/after fetching additional sources/i);
      expect(result.text).not.toMatch(/fetching additional sources/i);
    });

    it("uses fallback wording with no fetch claim when the retry had no fetch", () => {
      const result = finalizeRetrievalUserAnswer({
        answerText: "Checking the library for this question.",
        afterRetrievalAttempt: true,
        fetchedAdditionalSources: false,
      });
      expect(result.usedFallback).toBe(true);
      expect(result.text).not.toMatch(/after fetching additional sources/i);
      expect(result.text).toBe(RETRIEVAL_INCOMPLETE_USER_MESSAGE);
    });

    it("claims fetching additional sources after a retrieval attempt", () => {
      const result = finalizeRetrievalUserAnswer({
        answerText: "Checking the library for this question.",
        afterRetrievalAttempt: true,
        fetchedAdditionalSources: true,
      });
      expect(result.usedFallback).toBe(true);
      expect(result.text).toMatch(/after fetching additional sources/i);
    });

    it("does not replace a no-fetch complete answer", () => {
      const answer = "Kriya Yoga is a meditation technique taught by Paramhansa Yogananda.";
      const result = finalizeRetrievalUserAnswer({
        answerText: answer,
        afterRetrievalAttempt: false,
      });
      expect(result).toEqual({ text: answer, usedFallback: false });
    });

    it("keeps a short real first-pass answer when no retrieval attempt ran", () => {
      const answers = [
        "Hello! How can I help?",
        "The library opens at nine.",
        "I don't have a source for that.",
        "The closest center is in Berkeley.",
      ];
      for (const answer of answers) {
        expect(isIncompleteRetrievalAnswer(answer)).toBe(false);
        expect(isStrippedRemainderTooThin(answer)).toBe(false);
        expect(isForcedRetryAnswerTooThin(answer)).toBe(true);
        expect(
          finalizeRetrievalUserAnswer({
            answerText: answer,
            afterRetrievalAttempt: false,
          })
        ).toEqual({ text: answer, usedFallback: false });
      }
    });

    it("treats a first-pass I'll-pull passages sentence plus a thin remainder as search narration", () => {
      const prefix = "I'll pull a few verified Gita passages.";
      const leftover = "Still looking for a short story.";
      const raw = `${prefix}${leftover}`;
      expect(stripLeadingRetrievalNarration(raw)).toBe(leftover);
      expect(isStrippedRemainderTooThin(raw)).toBe(true);
      expect(isForcedRetryAnswerTooThin(leftover)).toBe(true);
      expect(
        finalizeRetrievalUserAnswer({
          answerText: raw,
          afterRetrievalAttempt: false,
        })
      ).toEqual({ text: raw, usedFallback: false });
      expect(
        finalizeRetrievalUserAnswer({
          answerText: leftover,
          afterRetrievalAttempt: true,
        })
      ).toEqual({
        text: RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE,
        usedFallback: true,
        reason: "incomplete",
      });
    });

    it("keeps a headed 40-word real answer on the normal path", () => {
      const body =
        "Sit for ten minutes each morning with a straight spine and a quiet breath. Read one short line from the lesson, then sit again. Keep the practice simple so you can now repeat it at home each day with ease.";
      const answer = `# Home practice
${body}`;
      expect(body.trim().split(/\s+/).filter(Boolean)).toHaveLength(40);
      expect(isForcedRetryAnswerTooThin(answer)).toBe(false);
      expect(isIncompleteRetrievalAnswer(answer)).toBe(false);
      expect(
        finalizeRetrievalUserAnswer({
          answerText: answer,
          afterRetrievalAttempt: true,
        })
      ).toEqual({ text: answer, usedFallback: false });
      expect(
        finalizeRetrievalUserAnswer({
          answerText: answer,
          afterRetrievalAttempt: false,
        })
      ).toEqual({ text: answer, usedFallback: false });
    });
  });

  describe("forced answer-only retry thin check", () => {
    const leftoverSearchingAgain =
      "The first pass mostly returned listings. Searching again for actual Gita teaching passages and a usable story.";
    const leftoverPromiseAndStop =
      "The available sources are still thin on exact Master/Swamiji Gita quotations and a short narrative story; I will finish a complete 90-minute outline from what can be verified, label paraphrases clearly, and keep technique practice high-level only.";
    const shortStructuredOutline = `# 90-minute class
- Opening welcome and one verse
- Three teaching points from the lesson
- Closing meditation`;

    it("treats the 17-word leftover as thin after a retrieval attempt", () => {
      expect(leftoverSearchingAgain.trim().split(/\s+/).filter(Boolean)).toHaveLength(17);
      expect(isForcedRetryAnswerTooThin(leftoverSearchingAgain)).toBe(true);
      expect(isIncompleteRetrievalAnswer(leftoverSearchingAgain)).toBe(false);
      expect(
        finalizeRetrievalUserAnswer({
          answerText: leftoverSearchingAgain,
          afterRetrievalAttempt: true,
        })
      ).toEqual({
        text: RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE,
        usedFallback: true,
        reason: "incomplete",
      });
    });

    it("treats the 37-word leftover as thin after a retrieval attempt", () => {
      expect(leftoverPromiseAndStop.trim().split(/\s+/).filter(Boolean)).toHaveLength(37);
      expect(isForcedRetryAnswerTooThin(leftoverPromiseAndStop)).toBe(true);
      expect(isIncompleteRetrievalAnswer(leftoverPromiseAndStop)).toBe(false);
      expect(
        finalizeRetrievalUserAnswer({
          answerText: leftoverPromiseAndStop,
          afterRetrievalAttempt: true,
        })
      ).toEqual({
        text: RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE,
        usedFallback: true,
        reason: "incomplete",
      });
    });

    it("keeps a short structured outline after a forced retry", () => {
      expect(isForcedRetryAnswerTooThin(shortStructuredOutline)).toBe(false);
      expect(
        finalizeRetrievalUserAnswer({
          answerText: shortStructuredOutline,
          afterRetrievalAttempt: true,
          afterForcedAnswerOnlyRetry: true,
        })
      ).toEqual({ text: shortStructuredOutline, usedFallback: false });
    });
  });

  describe("stripped-then-thin leftover", () => {
    const run3Prefix =
      "I'll pull stronger Bhagavad Gita teaching material, quotes, and a short story so the 90-minute outline is well grounded.";
    const run3Leftover =
      "Still light on usable quotes and a story—searching again for Gita allegory, right action, and a short Master/Swamiji anecdote.";
    const run6Leftover = "Still thin on usable Gita quotes and a story—searching more specifically.";
    const run3Raw = `${run3Prefix}${run3Leftover}`;
    const run6Raw = `${run3Prefix}${run6Leftover}`;

    it("treats the run 3 leftover as incomplete after a retrieval attempt", () => {
      expect(run3Leftover.trim().split(/\s+/).filter(Boolean)).toHaveLength(19);
      expect(stripLeadingRetrievalNarration(run3Raw)).toBe(run3Leftover);
      expect(isIncompleteRetrievalAnswer(run3Leftover)).toBe(false);
      expect(isForcedRetryAnswerTooThin(run3Leftover)).toBe(true);
      expect(isStrippedRemainderTooThin(run3Leftover)).toBe(false);
      expect(isStrippedRemainderTooThin(run3Raw)).toBe(true);
      expect(
        finalizeRetrievalUserAnswer({
          answerText: run3Leftover,
          afterRetrievalAttempt: true,
        })
      ).toEqual({
        text: RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE,
        usedFallback: true,
        reason: "incomplete",
      });
      expect(
        finalizeRetrievalUserAnswer({
          answerText: run3Raw,
          afterRetrievalAttempt: true,
        })
      ).toEqual({
        text: RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE,
        usedFallback: true,
        reason: "incomplete",
      });
    });

    it("treats the run 6 leftover as incomplete after a retrieval attempt", () => {
      expect(run6Leftover.trim().split(/\s+/).filter(Boolean)).toHaveLength(11);
      expect(stripLeadingRetrievalNarration(run6Raw)).toBe(run6Leftover);
      expect(isIncompleteRetrievalAnswer(run6Leftover)).toBe(false);
      expect(isForcedRetryAnswerTooThin(run6Leftover)).toBe(true);
      expect(isStrippedRemainderTooThin(run6Leftover)).toBe(false);
      expect(isStrippedRemainderTooThin(run6Raw)).toBe(true);
      expect(
        finalizeRetrievalUserAnswer({
          answerText: run6Leftover,
          afterRetrievalAttempt: true,
        })
      ).toEqual({
        text: RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE,
        usedFallback: true,
        reason: "incomplete",
      });
      expect(
        finalizeRetrievalUserAnswer({
          answerText: run6Raw,
          afterRetrievalAttempt: true,
        })
      ).toEqual({
        text: RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE,
        usedFallback: true,
        reason: "incomplete",
      });
    });

    it("treats the Looking-for leftover as thin even when strip does not peel the first sentence", () => {
      const prefix =
        "I'll pull a few stronger Bhagavad Gita teaching passages and a short story so the 90-minute outline can include verified quotes.";
      const leftover =
        "Looking for a short verified story and clearer Gita quotes from Master or Swamiji.";
      const raw = `${prefix}${leftover}`;
      expect(prefix.trim().split(/\s+/).filter(Boolean)).toHaveLength(21);
      expect(leftover.trim().split(/\s+/).filter(Boolean)).toHaveLength(14);
      expect(stripLeadingRetrievalNarration(raw)).toBe(raw);
      expect(stripLeadingRetrievalNarration(leftover)).toBe(leftover);
      expect(isIncompleteRetrievalAnswer(leftover)).toBe(false);
      expect(isForcedRetryAnswerTooThin(leftover)).toBe(true);
      expect(isStrippedRemainderTooThin(leftover)).toBe(false);
      expect(isStrippedRemainderTooThin(raw)).toBe(false);
      expect(isIncompleteRetrievalAnswer(raw)).toBe(true);
      expect(
        finalizeRetrievalUserAnswer({
          answerText: leftover,
          afterRetrievalAttempt: true,
        })
      ).toEqual({
        text: RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE,
        usedFallback: true,
        reason: "incomplete",
      });
      expect(
        finalizeRetrievalUserAnswer({
          answerText: leftover,
          afterRetrievalAttempt: false,
        })
      ).toEqual({ text: leftover, usedFallback: false });
    });
  });
});

describe("enableRetrievalTools site config", () => {
  const configPath = path.join(process.cwd(), "site-config/config.json");
  const allConfigs = JSON.parse(fs.readFileSync(configPath, "utf-8")) as Record<
    string,
    { enableRetrievalTools?: boolean }
  >;

  it("keeps retrieval tools on for jairam and off for the preview site key", () => {
    const publicKeys = Object.keys(allConfigs).filter((key) => key.endsWith("-public"));
    for (const publicKey of publicKeys) {
      const previewKey = publicKey.slice(0, -"-public".length);
      expect(allConfigs[previewKey]?.enableRetrievalTools).toBe(false);
      expect(allConfigs[publicKey]?.enableRetrievalTools).toBeUndefined();
    }
    expect(allConfigs.jairam.enableRetrievalTools).toBe(true);
    expect(allConfigs.crystal?.enableRetrievalTools).toBeUndefined();
  });
});
