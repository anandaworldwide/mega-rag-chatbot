/** @jest-environment node */

import { embedQueryText, runWithQueryEmbeddingCache, setQueryEmbedderForTests } from "@/utils/server/queryEmbedding";
import { hasLocationIntentAsync, initializeLocationIntentDetector } from "@/utils/server/locationIntentDetector";
import { similaritySearchWithRelevance } from "@/utils/server/retrievalRelevance";
import { OpenAIEmbeddings } from "@langchain/openai";
import fs from "fs";

const mockEmbeddingCreate = jest.fn().mockResolvedValue({ data: [{ embedding: [0.11, 0.22, 0.33] }] });

jest.mock("openai", () => ({
  OpenAI: jest.fn().mockImplementation(() => ({
    embeddings: {
      create: (...args: unknown[]) => mockEmbeddingCreate(...args),
    },
  })),
}));

jest.mock("fs", () => ({
  readFileSync: jest.fn(),
  existsSync: jest.fn(),
}));

const mockFs = fs as jest.Mocked<typeof fs>;

describe("single query embedding", () => {
  afterEach(() => {
    setQueryEmbedderForTests(null);
    mockEmbeddingCreate.mockClear();
  });

  test("nested runWithQueryEmbeddingCache reuses the outer store", async () => {
    const embed = jest.fn().mockResolvedValue(new Array(8).fill(0.5));
    setQueryEmbedderForTests(embed);

    await runWithQueryEmbeddingCache(async () => {
      await embedQueryText("What is the meaning of meditation?");
      await runWithQueryEmbeddingCache(async () => {
        await embedQueryText("What is the meaning of meditation?");
      });
    });

    expect(embed).toHaveBeenCalledTimes(1);
  });

  test("location intent and retrieval reuse one embed of the same query", async () => {
    const embed = jest.fn().mockResolvedValue(new Array(8).fill(0.5));
    setQueryEmbedderForTests(embed);

    process.env.OPENAI_API_KEY = "test-api-key";
    mockFs.existsSync.mockReturnValue(true);
    mockFs.readFileSync.mockReturnValue(
      JSON.stringify({
        model: "text-embedding-3-large",
        timestamp: "2024-01-01T00:00:00.000Z",
        positiveCount: 1,
        negativeCount: 1,
        embeddingDimensions: 8,
        positiveEmbeddings: [new Array(8).fill(0.5)],
        negativeEmbeddings: [new Array(8).fill(0.1)],
      })
    );
    await initializeLocationIntentDetector("test-site");

    const vectorSearch = jest.fn().mockResolvedValue([]);
    const vectorStore = {
      similaritySearchWithScore: jest.fn(),
      similaritySearchVectorWithScore: vectorSearch,
    };

    await runWithQueryEmbeddingCache(async () => {
      const query = "Where is the nearest meditation center?";
      await embedQueryText(query);
      await hasLocationIntentAsync(query);
      await similaritySearchWithRelevance(vectorStore, query, 4, undefined);
    });

    expect(embed).toHaveBeenCalledTimes(1);
    expect(vectorSearch).toHaveBeenCalledTimes(1);
  });

  test("a question with line breaks matches OpenAIEmbeddings input and dimensions", async () => {
    process.env.OPENAI_API_KEY = "test-api-key";
    process.env.OPENAI_EMBEDDINGS_MODEL = "text-embedding-3-large";
    process.env.OPENAI_EMBEDDINGS_DIMENSION = "8";
    const query = "Where is the nearest\nmeditation center?";

    await runWithQueryEmbeddingCache(async () => {
      await embedQueryText(query);
    });
    const sharedParams = mockEmbeddingCreate.mock.calls[0]?.[0] as {
      input?: string;
      dimensions?: number;
      model?: string;
    };

    mockEmbeddingCreate.mockClear();
    const retrievalEmbedder = new OpenAIEmbeddings({
      model: process.env.OPENAI_EMBEDDINGS_MODEL,
    });
    await retrievalEmbedder.embedQuery(query);
    const langchainParams = mockEmbeddingCreate.mock.calls[0]?.[0] as {
      input?: string;
      dimensions?: number;
      model?: string;
    };

    expect(sharedParams.input).toBe(langchainParams.input);
    expect(sharedParams.input).toBe("Where is the nearest meditation center?");
    expect(sharedParams.dimensions).toBe(langchainParams.dimensions);
    expect(sharedParams.model).toBe(langchainParams.model);
  });
});
