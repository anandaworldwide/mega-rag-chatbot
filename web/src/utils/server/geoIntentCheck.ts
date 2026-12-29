/**
 * Start geo intent detection as a Promise and await it only when tools bind.
 * English questions run the semantic check immediately so it overlaps Pinecone
 * setup and rephrase. Non-English questions wait for the English restatement.
 */

import { hasByAuthorContentIntent } from "@/utils/server/authorMentionIntent";
import { collectExplicitAuthorMatches } from "@/utils/server/authorScopeResolver";
import {
  detectLocationIntentAfterEnglishRestatement,
  looksLikeNonEnglish,
} from "@/utils/server/englishRetrievalQuery";
import { initializeLocationIntentDetector, hasLocationIntentAsync } from "@/utils/server/locationIntentDetector";
import { markSpanEnd, markSpanStart } from "@/utils/server/requestSpanRecorder";
import type { SiteConfig } from "@/types/siteConfig";

const EXPLICIT_PLACE_CUE = /\b(?:near|nearby|nearest|closest|centers?|groups?|address(?:es)?)\b/i;
const IN_PLACE_CUE = /\bin\s+[A-Z][A-Za-z]+/;

function hasExplicitPlaceCue(question: string): boolean {
  return EXPLICIT_PLACE_CUE.test(question) || IN_PLACE_CUE.test(question);
}

/**
 * Skip geo when the question asks for content by a named author.
 * A place or topic word does not override that intent.
 */
function shouldSkipGeoForAuthorContent(
  question: string | undefined,
  siteConfig?: SiteConfig | null
): boolean {
  if (!question?.trim()) {
    return false;
  }
  return hasByAuthorContentIntent(question, collectExplicitAuthorMatches(question, siteConfig));
}

export type GeoIntentEarlyResult =
  | { kind: "skipped"; shouldUseGeoTools: false }
  | { kind: "resolved"; shouldUseGeoTools: boolean }
  | { kind: "pendingEnglish" };

export type StartEarlyGeoIntentParams = {
  question: string | undefined;
  siteId: string;
  siteConfig?: SiteConfig | null;
  isDraftingQuery: boolean;
  geoToolsAvailable: boolean;
  timingMetrics?: Record<string, unknown>;
};

export type CompleteGeoIntentParams = {
  originalQuestion: string;
  englishRetrievalQuery: string;
  siteId: string;
  siteConfig?: SiteConfig | null;
  geoToolsCount: number;
  timingMetrics?: Record<string, unknown>;
};

function recordGeoIntentLatency(
  timingMetrics: Record<string, unknown> | undefined,
  startedAt: number
): number {
  const latency = Date.now() - startedAt;
  if (timingMetrics) {
    timingMetrics.geoIntentMs = latency;
  }
  markSpanEnd(timingMetrics, "geoIntent");
  return latency;
}

function logGeoIntentSuccess(
  siteId: string,
  query: string | undefined,
  latency: number,
  geoToolsCount: number
): void {
  console.log(`🌍 GEO-AWARENESS METRICS:`, {
    siteId,
    query: query?.substring(0, 100),
    locationIntentDetected: true,
    detectionLatency: `${latency}ms`,
    toolsAvailable: geoToolsCount,
    timestamp: new Date().toISOString(),
  });
}

function logGeoIntentError(
  siteId: string,
  query: string | undefined,
  error: unknown,
  latency: number
): void {
  console.warn("⚠️ Error in semantic location intent detection:", error);
  console.warn("Falling back to disabled geo-awareness");
  console.error(`🌍 GEO-AWARENESS ERROR:`, {
    siteId,
    query: query?.substring(0, 100),
    error: error instanceof Error ? error.message : String(error),
    detectionLatency: `${latency}ms`,
    timestamp: new Date().toISOString(),
  });
}

async function detectShouldUseGeoTools(
  originalQuestion: string,
  englishRetrievalQuery: string,
  siteConfig: SiteConfig | null | undefined
): Promise<boolean> {
  if (shouldSkipGeoForAuthorContent(originalQuestion, siteConfig)) {
    return false;
  }
  if (hasExplicitPlaceCue(originalQuestion)) {
    return true;
  }
  return detectLocationIntentAfterEnglishRestatement(
    hasLocationIntentAsync,
    originalQuestion,
    englishRetrievalQuery
  );
}

/**
 * Start detector init and, for English questions, the semantic geo check.
 * Does not await Pinecone setup or rephrase.
 */
export async function startEarlyGeoIntent(params: StartEarlyGeoIntentParams): Promise<GeoIntentEarlyResult> {
  const { question, siteId, siteConfig, isDraftingQuery, geoToolsAvailable, timingMetrics } = params;

  if (!question || !siteConfig?.enableGeoAwareness || !geoToolsAvailable || isDraftingQuery) {
    return { kind: "skipped", shouldUseGeoTools: false };
  }

  if (siteId) {
    try {
      await initializeLocationIntentDetector(siteId);
    } catch (error) {
      console.warn(`⚠️ Failed to initialize location intent detector for site '${siteId}':`, error);
      console.warn("Geo-awareness will be disabled for this session");
    }
  }

  if (looksLikeNonEnglish(question)) {
    return { kind: "pendingEnglish" };
  }

  const intentDetectionStart = Date.now();
  markSpanStart(timingMetrics, "geoIntent");
  try {
    const shouldUseGeoTools = await detectShouldUseGeoTools(question, question, siteConfig);
    recordGeoIntentLatency(timingMetrics, intentDetectionStart);
    return { kind: "resolved", shouldUseGeoTools };
  } catch (error) {
    const latency = recordGeoIntentLatency(timingMetrics, intentDetectionStart);
    logGeoIntentError(siteId, question, error, latency);
    return { kind: "resolved", shouldUseGeoTools: false };
  }
}

/**
 * Await the in-flight geo check. Run the English-restatement path only when needed.
 */
export async function completeGeoIntent(
  earlyPromise: Promise<GeoIntentEarlyResult>,
  params: CompleteGeoIntentParams
): Promise<boolean> {
  const { originalQuestion, englishRetrievalQuery, siteId, siteConfig, geoToolsCount, timingMetrics } =
    params;
  const early = await earlyPromise;

  if (early.kind === "skipped") {
    return false;
  }

  if (early.kind === "resolved") {
    if (early.shouldUseGeoTools) {
      const latency = typeof timingMetrics?.geoIntentMs === "number" ? timingMetrics.geoIntentMs : 0;
      logGeoIntentSuccess(siteId, englishRetrievalQuery || originalQuestion, latency, geoToolsCount);
    }
    return early.shouldUseGeoTools;
  }

  const intentDetectionStart = Date.now();
  markSpanStart(timingMetrics, "geoIntent");
  try {
    const shouldUseGeoTools = await detectShouldUseGeoTools(
      originalQuestion,
      englishRetrievalQuery,
      siteConfig
    );
    const latency = recordGeoIntentLatency(timingMetrics, intentDetectionStart);
    if (shouldUseGeoTools) {
      logGeoIntentSuccess(siteId, englishRetrievalQuery || originalQuestion, latency, geoToolsCount);
    }
    return shouldUseGeoTools;
  } catch (error) {
    const latency = recordGeoIntentLatency(timingMetrics, intentDetectionStart);
    logGeoIntentError(siteId, englishRetrievalQuery || originalQuestion, error, latency);
    return false;
  }
}
