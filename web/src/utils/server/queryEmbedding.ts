/**
 * Request-scoped query embedding. Location intent and Pinecone retrieval
 * share one OpenAI embed of the same query string.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { OpenAI } from "openai";

export type QueryEmbedFn = (query: string) => Promise<number[]>;

type EmbeddingStore = {
  cache: Map<string, Promise<number[]>>;
  embed: QueryEmbedFn;
};

const embeddingStore = new AsyncLocalStorage<EmbeddingStore>();

let openaiClient: OpenAI | null = null;
let embedderOverride: QueryEmbedFn | null = null;

function getOpenAiClient(): OpenAI {
  if (!openaiClient) {
    if (!process.env.OPENAI_API_KEY) {
      throw new Error("OPENAI_API_KEY environment variable is required for query embeddings");
    }
    openaiClient = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  }
  return openaiClient;
}

async function defaultEmbedQuery(query: string): Promise<number[]> {
  const model = process.env.OPENAI_EMBEDDINGS_MODEL;
  if (!model) {
    throw new Error("OPENAI_EMBEDDINGS_MODEL environment variable is required for query embeddings");
  }
  const dimensionsStr = process.env.OPENAI_EMBEDDINGS_DIMENSION;
  const dimensions = dimensionsStr ? parseInt(dimensionsStr, 10) : undefined;
  const response = await getOpenAiClient().embeddings.create({
    model,
    input: query,
    ...(dimensions ? { dimensions } : {}),
  });
  return response.data[0].embedding;
}

export function setQueryEmbedderForTests(embed: QueryEmbedFn | null): void {
  embedderOverride = embed;
}

export function runWithQueryEmbeddingCache<T>(fn: () => T): T {
  const embed = embedderOverride ?? defaultEmbedQuery;
  return embeddingStore.run({ cache: new Map(), embed }, fn);
}

export function hasQueryEmbeddingCache(): boolean {
  return embeddingStore.getStore() !== undefined;
}

export function getCachedQueryEmbedding(query: string): Promise<number[]> | undefined {
  return embeddingStore.getStore()?.cache.get(query);
}

/** Embed `query` once per request-scoped cache. */
export async function embedQueryText(query: string): Promise<number[]> {
  const ctx = embeddingStore.getStore();
  const embed = ctx?.embed ?? embedderOverride ?? defaultEmbedQuery;
  if (ctx?.cache.has(query)) {
    return ctx.cache.get(query) as Promise<number[]>;
  }
  const pending = embed(query);
  ctx?.cache.set(query, pending);
  return pending;
}
