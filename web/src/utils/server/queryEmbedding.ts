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

function normalizeQueryForEmbedding(query: string): string {
  return query.replace(/\n/g, " ");
}

async function defaultEmbedQuery(query: string): Promise<number[]> {
  const model = process.env.OPENAI_EMBEDDINGS_MODEL;
  if (!model) {
    throw new Error("OPENAI_EMBEDDINGS_MODEL environment variable is required for query embeddings");
  }
  const params: { model: string; input: string } = {
    model,
    input: normalizeQueryForEmbedding(query),
  };
  const response = await getOpenAiClient().embeddings.create(params);
  return response.data[0].embedding;
}

export function setQueryEmbedderForTests(embed: QueryEmbedFn | null): void {
  embedderOverride = embed;
}

function createEmbeddingStore(): EmbeddingStore {
  return { cache: new Map(), embed: embedderOverride ?? defaultEmbedQuery };
}

export function runWithQueryEmbeddingCache<T>(fn: () => T): T {
  if (embeddingStore.getStore()) {
    return fn();
  }
  return embeddingStore.run(createEmbeddingStore(), fn);
}

/**
 * Bind the request-scoped query embed cache for the rest of this async context.
 * The chat route starts geo intent before makeChain's run() wrapper, so both
 * share one embed of the same question.
 */
export function ensureQueryEmbeddingCache(): void {
  if (embeddingStore.getStore()) {
    return;
  }
  embeddingStore.enterWith(createEmbeddingStore());
}

export function hasQueryEmbeddingCache(): boolean {
  return embeddingStore.getStore() !== undefined;
}

export function getCachedQueryEmbedding(query: string): Promise<number[]> | undefined {
  return embeddingStore.getStore()?.cache.get(normalizeQueryForEmbedding(query));
}

/** Embed `query` once per request-scoped cache. */
export async function embedQueryText(query: string): Promise<number[]> {
  const normalized = normalizeQueryForEmbedding(query);
  const ctx = embeddingStore.getStore();
  const embed = ctx?.embed ?? embedderOverride ?? defaultEmbedQuery;
  if (ctx?.cache.has(normalized)) {
    return ctx.cache.get(normalized) as Promise<number[]>;
  }
  const pending = embed(normalized);
  ctx?.cache.set(normalized, pending);
  return pending;
}
