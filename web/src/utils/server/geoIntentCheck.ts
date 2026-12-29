/**
 * Location-intent check used to bind geo tools.
 * The chat route starts this work as a Promise next to title scope, Pinecone setup,
 * and query rephrase. makeChain awaits the Promise only at geo tool bind.
 */

import { SiteConfig } from "@/types/siteConfig";
import { hasByAuthorContentIntent } from "@/utils/server/authorMentionIntent";
import { collectExplicitAuthorMatches } from "@/utils/server/authorScopeResolver";
import { isDraftingOrTranslationQuery } from "@/utils/server/draftingIntentDetector";
import { detectLocationIntentAfterEnglishRestatement, looksLikeNonEnglish } from "@/utils/server/englishRetrievalQuery";
import { initializeLocationIntentDetector, hasLocationIntentAsync } from "@/utils/server/locationIntentDetector";
import { markSpanEnd, markSpanStart } from "@/utils/server/requestSpanRecorder";

const EXPLICIT_PLACE_CUE = /\b(?:near|nearby|nearest|closest|centers?|groups?|address(?:es)?)\b/i;
const IN_PLACE_CUE = /\bin\s+[A-Z][A-Za-z]+/;

/** Prod p50 step times for the concurrent pre-answer comparison. */
export const P50_PRE_ANSWER_STEP_MS = {
  geoIntent: 310,
  pinecone: 80,
  rephrase: 40,
} as const;

/** Matches TOOL_DEFINITIONS length in tools.ts for skip and log parity. */
export const ENABLED_GEO_TOOLS_COUNT = 2;

export type PreAnswerStepMs = {
  geoIntent: number;
  pinecone: number;
  rephrase: number;
};

export type GeoIntentCheckResult = {
  shouldUseGeoTools: boolean;
};

export type GeoIntentCheckParams = {
  originalQuestion: string | undefined;
  englishRetrievalQueryPromise: Promise<string>;
  siteConfig?: SiteConfig | null;
  siteId?: string;
  geoToolsCount: number;
  timingMetrics?: { geoIntentMs?: number };
};

export type GeoIntentLaunch = {
  geoIntentPromise: Promise<GeoIntentCheckResult>;
  setEnglishRetrievalQuery: (query: string) => void;
};

/**
 * Skip geo when the question asks for content by a named author.
 * A place or topic word does not override that intent.
 */
export function shouldSkipGeoForAuthorContent(question: string | undefined, siteConfig?: SiteConfig | null): boolean {
  if (!question?.trim()) {
    return false;
  }
  return hasByAuthorContentIntent(question, collectExplicitAuthorMatches(question, siteConfig));
}

export function hasExplicitPlaceCue(question: string): boolean {
  return EXPLICIT_PLACE_CUE.test(question) || IN_PLACE_CUE.test(question);
}

export function shouldRunGeoIntentDetection(params: {
  originalQuestion: string | undefined;
  siteConfig?: SiteConfig | null;
  geoToolsCount: number;
}): boolean {
  const isDraftingQuery = isDraftingOrTranslationQuery(params.originalQuestion);
  return Boolean(
    !isDraftingQuery && params.originalQuestion && params.siteConfig?.enableGeoAwareness && params.geoToolsCount > 0
  );
}

export function sequentialPreAnswerDurationMs(steps: PreAnswerStepMs = P50_PRE_ANSWER_STEP_MS): number {
  return steps.geoIntent + steps.pinecone + steps.rephrase;
}

export function concurrentPreAnswerDurationMs(steps: PreAnswerStepMs = P50_PRE_ANSWER_STEP_MS): number {
  return Math.max(steps.geoIntent, steps.pinecone, steps.rephrase);
}

export function formatPreAnswerTimingReport(steps: PreAnswerStepMs = P50_PRE_ANSWER_STEP_MS): string {
  const sequential = sequentialPreAnswerDurationMs(steps);
  const concurrent = concurrentPreAnswerDurationMs(steps);
  return [
    "P50 pre-answer step durations (mocked):",
    `  geoIntent: ${steps.geoIntent} ms`,
    `  pinecone: ${steps.pinecone} ms`,
    `  rephrase: ${steps.rephrase} ms`,
    `Sequential pre-answer: ${sequential} ms`,
    `Concurrent pre-answer: ${concurrent} ms`,
    `Saved: ${sequential - concurrent} ms`,
  ].join("\n");
}

/**
 * Start other pre-answer work without awaiting geo intent.
 * Await geoIntentPromise only at tool bind.
 */
export async function awaitGeoIntentAfterPreAnswer<TGeo, TOther extends readonly Promise<unknown>[]>(
  geoIntentPromise: Promise<TGeo>,
  preAnswer: TOther
): Promise<{ geo: TGeo; preAnswer: { [K in keyof TOther]: Awaited<TOther[K]> } }> {
  const preAnswerResults = await Promise.all(preAnswer);
  const geo = await geoIntentPromise;
  return { geo, preAnswer: preAnswerResults as { [K in keyof TOther]: Awaited<TOther[K]> } };
}

/**
 * Start the geo intent check and return at once.
 * English questions resolve the retrieval text immediately so detection can overlap
 * Pinecone setup and rephrase. Non-English questions wait for the English restatement.
 */
export function launchGeoIntentCheck(
  params: Omit<GeoIntentCheckParams, "englishRetrievalQueryPromise">
): GeoIntentLaunch {
  let settled = false;
  let resolveEnglish: (query: string) => void = () => {};
  const englishRetrievalQueryPromise = new Promise<string>((resolve) => {
    resolveEnglish = resolve;
  });

  const setEnglishRetrievalQuery = (query: string) => {
    if (settled) {
      return;
    }
    settled = true;
    resolveEnglish(query);
  };

  if (!looksLikeNonEnglish(params.originalQuestion || "")) {
    setEnglishRetrievalQuery(params.originalQuestion || "");
  }

  return {
    geoIntentPromise: startGeoIntentCheck({
      ...params,
      englishRetrievalQueryPromise,
    }),
    setEnglishRetrievalQuery,
  };
}

/**
 * Start detection without awaiting the result.
 * Callers await the returned Promise at geo tool bind.
 */
export function startGeoIntentCheck(params: GeoIntentCheckParams): Promise<GeoIntentCheckResult> {
  return runGeoIntentCheck(params);
}

async function runGeoIntentCheck(params: GeoIntentCheckParams): Promise<GeoIntentCheckResult> {
  const { originalQuestion, siteConfig, siteId, geoToolsCount, timingMetrics } = params;

  const initPromise =
    siteConfig?.enableGeoAwareness && siteId
      ? initializeLocationIntentDetector(siteId).catch((error) => {
          console.warn(`⚠️ Failed to initialize location intent detector for site '${siteId}':`, error);
          console.warn("Geo-awareness will be disabled for this session");
        })
      : Promise.resolve();

  const englishRetrievalQuery = await params.englishRetrievalQueryPromise;
  await initPromise;

  if (!shouldRunGeoIntentDetection({ originalQuestion, siteConfig, geoToolsCount })) {
    return { shouldUseGeoTools: false };
  }

  const intentDetectionStart = Date.now();
  markSpanStart(timingMetrics as Record<string, unknown> | undefined, "geoIntent");
  try {
    const shouldUseGeoTools = shouldSkipGeoForAuthorContent(originalQuestion, siteConfig)
      ? false
      : hasExplicitPlaceCue(originalQuestion || "") ||
        (await detectLocationIntentAfterEnglishRestatement(
          hasLocationIntentAsync,
          originalQuestion || "",
          englishRetrievalQuery
        ));
    const locationIntentLatency = Date.now() - intentDetectionStart;
    if (timingMetrics) {
      timingMetrics.geoIntentMs = locationIntentLatency;
    }
    markSpanEnd(timingMetrics as Record<string, unknown> | undefined, "geoIntent");

    if (shouldUseGeoTools) {
      console.log(`🌍 GEO-AWARENESS METRICS:`, {
        siteId,
        query: (englishRetrievalQuery || originalQuestion)?.substring(0, 100),
        locationIntentDetected: shouldUseGeoTools,
        detectionLatency: `${locationIntentLatency}ms`,
        toolsAvailable: geoToolsCount,
        timestamp: new Date().toISOString(),
      });
    }

    return { shouldUseGeoTools };
  } catch (error) {
    const locationIntentLatency = Date.now() - intentDetectionStart;
    if (timingMetrics) {
      timingMetrics.geoIntentMs = locationIntentLatency;
    }
    markSpanEnd(timingMetrics as Record<string, unknown> | undefined, "geoIntent");
    console.warn("⚠️ Error in semantic location intent detection:", error);
    console.warn("Falling back to disabled geo-awareness");
    console.error(`🌍 GEO-AWARENESS ERROR:`, {
      siteId,
      query: (englishRetrievalQuery || originalQuestion)?.substring(0, 100),
      error: error instanceof Error ? error.message : String(error),
      detectionLatency: `${locationIntentLatency}ms`,
      timestamp: new Date().toISOString(),
    });

    return { shouldUseGeoTools: false };
  }
}
