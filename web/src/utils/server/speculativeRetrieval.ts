/**
 * Speculative vector retrieval for follow-up turns.
 * Starts search with the raw follow-up while rewrite runs.
 * Safe by default: errors and timeouts use the main path.
 * Never log question text, rewrite text, or source text.
 */

import { createHash } from "crypto";
import type { Document } from "@langchain/core/documents";

export const SPEC_RETRIEVAL_MODE_ENV = "SPEC_RETRIEVAL_MODE";
export const SPEC_RETRIEVAL_THRESHOLD_ENV = "SPEC_RETRIEVAL_THRESHOLD";
export const DEFAULT_SPEC_RETRIEVAL_THRESHOLD = 0.95;
export const SPEC_RETRIEVAL_TIMEOUT_MS = 10_000;
export const SPEC_RETRIEVAL_TOP_K = 4;
export const SPEC_KEY_HASH_HEX_LENGTH = 10;
export const SPEC_COMPARE_STAGE_STANDARD_RETRIEVAL = "standard_retrieval";

export type SpecRetrievalMode = "off" | "measure" | "on";
export type SpecRetrievalStatus = "kept" | "discarded" | "measure" | "off" | "not_used";
export type SpecKeyType = "source_chunk" | "id" | "fallback";
export type SpecCompareStage = typeof SPEC_COMPARE_STAGE_STANDARD_RETRIEVAL;

export type SpecRetrievalMetrics = {
  specRetrieval: SpecRetrievalStatus;
  specSimilarity: number | null;
  specTop4Overlap: number | null;
  specTop4Equal: boolean | null;
  specRetrievalMs: number | null;
  specTop4Keys: string[] | null;
  specKeyType: SpecKeyType | "mixed" | null;
  normalTop4Keys: string[] | null;
  specCompareStage: SpecCompareStage | null;
};

export type SpeculativeHandle<T> = {
  query: string;
  startedAt: number;
  promise: Promise<T>;
};

export function resolveSpecRetrievalMode(
  raw: string | undefined = process.env[SPEC_RETRIEVAL_MODE_ENV]
): SpecRetrievalMode {
  const value = raw?.trim().toLowerCase();
  if (value === "on" || value === "measure" || value === "off") {
    return value;
  }
  // Temporary for preview tuning. The final commit sets the default to the tuned mode and threshold.
  return "measure";
}

export function resolveSpecRetrievalThreshold(
  raw: string | undefined = process.env[SPEC_RETRIEVAL_THRESHOLD_ENV]
): number {
  if (raw == null || raw.trim() === "") {
    return DEFAULT_SPEC_RETRIEVAL_THRESHOLD;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_SPEC_RETRIEVAL_THRESHOLD;
  }
  return Math.min(1, Math.max(0, parsed));
}

export function cosineSimilarity(left: number[], right: number[]): number {
  if (left.length === 0 || left.length !== right.length) {
    return 0;
  }
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let i = 0; i < left.length; i++) {
    dot += left[i] * right[i];
    leftNorm += left[i] * left[i];
    rightNorm += right[i] * right[i];
  }
  const denom = Math.sqrt(leftNorm) * Math.sqrt(rightNorm);
  if (!(denom > 0) || !Number.isFinite(denom)) {
    return 0;
  }
  const value = dot / denom;
  return Number.isFinite(value) ? value : 0;
}

function metadataSource(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function metadataChunkIndex(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? String(parsed) : null;
  }
  return null;
}

export function sourceDocumentIdentity(doc: Document): { key: string; type: SpecKeyType } {
  const source = metadataSource(doc.metadata?.source);
  const chunkIndex = metadataChunkIndex(doc.metadata?.chunk_index);
  if (source && chunkIndex != null) {
    return { key: `${source}#${chunkIndex}`, type: "source_chunk" };
  }
  if (typeof doc.id === "string" && doc.id.length > 0) {
    return { key: doc.id, type: "id" };
  }
  const title = typeof doc.metadata?.title === "string" ? doc.metadata.title : "";
  const author = typeof doc.metadata?.author === "string" ? doc.metadata.author : "";
  const snippet = typeof doc.pageContent === "string" ? doc.pageContent.slice(0, 64) : "";
  return { key: `${title}:${author}:${snippet}`, type: "fallback" };
}

export function sourceDocumentKey(doc: Document): string {
  return sourceDocumentIdentity(doc).key;
}

export function hashSourceKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex").slice(0, SPEC_KEY_HASH_HEX_LENGTH);
}

function resolveSpecKeyType(types: SpecKeyType[]): SpecKeyType | "mixed" | null {
  if (types.length === 0) {
    return null;
  }
  const unique = new Set(types);
  if (unique.size === 1) {
    return types[0];
  }
  return "mixed";
}

export function top4Overlap(
  speculativeDocs: Document[],
  normalDocs: Document[]
): {
  fraction: number | null;
  equal: boolean | null;
  specTop4Keys: string[];
  normalTop4Keys: string[];
  specKeyType: SpecKeyType | "mixed" | null;
} {
  const specIdentities = speculativeDocs.slice(0, SPEC_RETRIEVAL_TOP_K).map(sourceDocumentIdentity);
  const normalIdentities = normalDocs.slice(0, SPEC_RETRIEVAL_TOP_K).map(sourceDocumentIdentity);
  const specTop4Keys = specIdentities.map((identity) => hashSourceKey(identity.key));
  const normalTop4Keys = normalIdentities.map((identity) => hashSourceKey(identity.key));
  const specKeyType = resolveSpecKeyType([
    ...specIdentities.map((identity) => identity.type),
    ...normalIdentities.map((identity) => identity.type),
  ]);

  if (specIdentities.length === 0 || normalIdentities.length === 0) {
    return {
      fraction: null,
      equal: null,
      specTop4Keys,
      normalTop4Keys,
      specKeyType,
    };
  }

  const specKeys = specIdentities.map((identity) => identity.key);
  const normalKeys = normalIdentities.map((identity) => identity.key);
  const normalSet = new Set(normalKeys);
  let overlap = 0;
  const seen = new Set<string>();
  for (const key of specKeys) {
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    if (normalSet.has(key)) {
      overlap += 1;
    }
  }
  const specSet = new Set(specKeys);
  const equal = specSet.size === normalSet.size && [...specSet].every((key) => normalSet.has(key));
  return {
    fraction: overlap / SPEC_RETRIEVAL_TOP_K,
    equal,
    specTop4Keys,
    normalTop4Keys,
    specKeyType,
  };
}

export function emptySpecRetrievalMetrics(status: SpecRetrievalStatus): SpecRetrievalMetrics {
  return {
    specRetrieval: status,
    specSimilarity: null,
    specTop4Overlap: null,
    specTop4Equal: null,
    specRetrievalMs: null,
    specTop4Keys: null,
    specKeyType: null,
    normalTop4Keys: null,
    specCompareStage: null,
  };
}

export function writeSpecRetrievalMetrics(
  timingMetrics: Record<string, unknown> | undefined,
  metrics: SpecRetrievalMetrics
): void {
  if (!timingMetrics) {
    return;
  }
  timingMetrics.specRetrieval = metrics.specRetrieval;
  timingMetrics.specSimilarity = metrics.specSimilarity;
  timingMetrics.specTop4Overlap = metrics.specTop4Overlap;
  timingMetrics.specTop4Equal = metrics.specTop4Equal;
  timingMetrics.specRetrievalMs = metrics.specRetrievalMs;
  timingMetrics.specTop4Keys = metrics.specTop4Keys;
  timingMetrics.specKeyType = metrics.specKeyType;
  timingMetrics.normalTop4Keys = metrics.normalTop4Keys;
  timingMetrics.specCompareStage = metrics.specCompareStage;
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    if (typeof timer.unref === "function") {
      timer.unref();
    }
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

async function safeEmbed(embed: () => Promise<number[]>): Promise<number[] | null> {
  try {
    const vector = await embed();
    return Array.isArray(vector) && vector.length > 0 ? vector : null;
  } catch {
    return null;
  }
}

async function settleSpeculative<T>(
  promise: Promise<T>,
  startedAt: number,
  timeoutMs: number
): Promise<{ value: T | null; durationMs: number; failed: boolean }> {
  const started = startedAt > 0 ? startedAt : Date.now();
  try {
    const value = await withTimeout(promise, timeoutMs, "speculative retrieval");
    return { value, durationMs: Date.now() - started, failed: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : "error";
    console.warn("[spec-retrieval] speculative search failed; using main path:", message);
    return { value: null, durationMs: Date.now() - started, failed: true };
  }
}

export type SpeculativeKeepDecision<T> = {
  keptResult: T | null;
  metrics: SpecRetrievalMetrics;
  pendingMeasure: Promise<{ value: T | null; durationMs: number; failed: boolean }> | null;
};

export async function evaluateSpeculativeKeep<T extends { documents: Document[] }>(params: {
  mode: SpecRetrievalMode;
  threshold: number;
  speculative: Promise<T> | null;
  speculativeStartedAt: number | null;
  rawEmbedding: () => Promise<number[]>;
  rewriteEmbedding: () => Promise<number[]>;
  timeoutMs?: number;
}): Promise<SpeculativeKeepDecision<T>> {
  const timeoutMs = params.timeoutMs ?? SPEC_RETRIEVAL_TIMEOUT_MS;

  if (params.mode === "off" || !params.speculative) {
    return {
      keptResult: null,
      metrics: emptySpecRetrievalMetrics(params.mode === "off" ? "off" : "not_used"),
      pendingMeasure: null,
    };
  }

  const startedAt = params.speculativeStartedAt ?? Date.now();
  const [rawVector, rewriteVector] = await Promise.all([
    safeEmbed(params.rawEmbedding),
    safeEmbed(params.rewriteEmbedding),
  ]);
  const specSimilarity = rawVector && rewriteVector ? cosineSimilarity(rawVector, rewriteVector) : null;
  const keepSpeculative = params.mode === "on" && specSimilarity != null && specSimilarity >= params.threshold;

  if (params.mode === "measure") {
    return {
      keptResult: null,
      metrics: {
        ...emptySpecRetrievalMetrics("measure"),
        specSimilarity,
      },
      pendingMeasure: settleSpeculative(params.speculative, startedAt, timeoutMs),
    };
  }

  if (keepSpeculative) {
    const specSettled = await settleSpeculative(params.speculative, startedAt, timeoutMs);
    if (specSettled.value && !specSettled.failed) {
      return {
        keptResult: specSettled.value,
        metrics: {
          ...emptySpecRetrievalMetrics("kept"),
          specSimilarity,
          specRetrievalMs: specSettled.durationMs,
        },
        pendingMeasure: null,
      };
    }
    return {
      keptResult: null,
      metrics: {
        ...emptySpecRetrievalMetrics("discarded"),
        specSimilarity,
        specRetrievalMs: specSettled.durationMs,
      },
      pendingMeasure: null,
    };
  }

  const specRetrievalMs = Date.now() - startedAt;
  void settleSpeculative(params.speculative, startedAt, timeoutMs);
  return {
    keptResult: null,
    metrics: {
      ...emptySpecRetrievalMetrics("discarded"),
      specSimilarity,
      specRetrievalMs,
    },
    pendingMeasure: null,
  };
}

export async function resolveFollowUpRetrieval<T extends { documents: Document[] }>(params: {
  mode: SpecRetrievalMode;
  threshold: number;
  speculative: Promise<T> | null;
  speculativeStartedAt: number | null;
  rawEmbedding: () => Promise<number[]>;
  rewriteEmbedding: () => Promise<number[]>;
  runNormal: () => Promise<T>;
  timeoutMs?: number;
}): Promise<{ result: T } & SpecRetrievalMetrics> {
  const decision = await evaluateSpeculativeKeep({
    mode: params.mode,
    threshold: params.threshold,
    speculative: params.speculative,
    speculativeStartedAt: params.speculativeStartedAt,
    rawEmbedding: params.rawEmbedding,
    rewriteEmbedding: params.rewriteEmbedding,
    timeoutMs: params.timeoutMs,
  });

  if (decision.keptResult) {
    return { result: decision.keptResult, ...decision.metrics };
  }

  if (params.mode === "measure" && decision.pendingMeasure) {
    const [specSettled, result] = await Promise.all([decision.pendingMeasure, params.runNormal()]);
    const overlap =
      specSettled.value && !specSettled.failed ? top4Overlap(specSettled.value.documents, result.documents) : null;
    return {
      result,
      specRetrieval: "measure",
      specSimilarity: decision.metrics.specSimilarity,
      specTop4Overlap: overlap ? overlap.fraction : null,
      specTop4Equal: overlap ? overlap.equal : null,
      specRetrievalMs: specSettled.durationMs,
      specTop4Keys: overlap ? overlap.specTop4Keys : null,
      specKeyType: overlap ? overlap.specKeyType : null,
      normalTop4Keys: overlap ? overlap.normalTop4Keys : null,
      specCompareStage: overlap ? SPEC_COMPARE_STAGE_STANDARD_RETRIEVAL : null,
    };
  }

  const result = await params.runNormal();
  return { result, ...decision.metrics };
}
