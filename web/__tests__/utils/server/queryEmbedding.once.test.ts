/** @jest-environment node */

import {
  embedQueryText,
  runWithQueryEmbeddingCache,
  setQueryEmbedderForTests,
} from "@/utils/server/queryEmbedding";
import { hasLocationIntentAsync, initializeLocationIntentDetector } from "@/utils/server/locationIntentDetector";
import { similaritySearchWithRelevance } from "@/utils/server/retrievalRelevance";
import fs from "fs";

jest.mock("fs", () => ({
  readFileSync: jest.fn(),
  existsSync: jest.fn(),
}));

const mockFs = fs as jest.Mocked<typeof fs>;

describe("single query embedding", () => {
  afterEach(() => {
    setQueryEmbedderForTests(null);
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
});
