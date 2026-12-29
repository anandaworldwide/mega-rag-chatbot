/** @jest-environment node */

jest.mock("@/utils/server/locationIntentDetector", () => ({
  initializeLocationIntentDetector: jest.fn().mockResolvedValue(undefined),
  hasLocationIntentAsync: jest.fn().mockResolvedValue(false),
}));

import {
  completeGeoIntent,
  startEarlyGeoIntent,
} from "@/utils/server/geoIntentCheck";
import {
  hasLocationIntentAsync,
  initializeLocationIntentDetector,
} from "@/utils/server/locationIntentDetector";
import type { SiteConfig } from "@/types/siteConfig";

const hasLocationIntent = hasLocationIntentAsync as jest.MockedFunction<typeof hasLocationIntentAsync>;
const initDetector = initializeLocationIntentDetector as jest.MockedFunction<
  typeof initializeLocationIntentDetector
>;

const geoEnabledConfig = {
  siteId: "test-site",
  enableGeoAwareness: true,
} as SiteConfig;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

describe("geoIntentCheck", () => {
  beforeEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
    hasLocationIntent.mockResolvedValue(false);
    initDetector.mockResolvedValue(undefined);
  });

  test("skips when geo awareness is off", async () => {
    const early = await startEarlyGeoIntent({
      question: "Where is the nearest center?",
      siteId: "test-site",
      siteConfig: { siteId: "test-site", enableGeoAwareness: false } as SiteConfig,
      isDraftingQuery: false,
      geoToolsAvailable: true,
    });
    expect(early).toEqual({ kind: "skipped", shouldUseGeoTools: false });
    expect(hasLocationIntent).not.toHaveBeenCalled();
  });

  test("starts the English geo check concurrently with other pre-answer work", async () => {
    const order: string[] = [];
    hasLocationIntent.mockImplementation(async () => {
      order.push("geo-start");
      await delay(40);
      order.push("geo-end");
      return false;
    });

    const geoPromise = startEarlyGeoIntent({
      question: "What is meditation?",
      siteId: "test-site",
      siteConfig: geoEnabledConfig,
      isDraftingQuery: false,
      geoToolsAvailable: true,
    });

    order.push("pinecone-start");
    await delay(40);
    order.push("pinecone-end");

    const early = await geoPromise;
    const shouldUse = await completeGeoIntent(Promise.resolve(early), {
      originalQuestion: "What is meditation?",
      englishRetrievalQuery: "What is meditation?",
      siteId: "test-site",
      siteConfig: geoEnabledConfig,
      geoToolsCount: 1,
    });

    expect(order.indexOf("geo-start")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("geo-start")).toBeLessThan(order.indexOf("pinecone-end"));
    expect(order.indexOf("pinecone-start")).toBeLessThan(order.indexOf("geo-end"));
    expect(shouldUse).toBe(false);
    expect(early.kind).toBe("resolved");
  });

  test("keeps the same result when the geo check overlaps rephrase", async () => {
    hasLocationIntent.mockResolvedValue(true);
    const question = "How do I visit the temple this weekend?";
    const earlyPromise = startEarlyGeoIntent({
      question,
      siteId: "test-site",
      siteConfig: geoEnabledConfig,
      isDraftingQuery: false,
      geoToolsAvailable: true,
    });
    await delay(5);
    const shouldUse = await completeGeoIntent(earlyPromise, {
      originalQuestion: question,
      englishRetrievalQuery: question,
      siteId: "test-site",
      siteConfig: geoEnabledConfig,
      geoToolsCount: 2,
    });
    expect(shouldUse).toBe(true);
    expect(hasLocationIntent).toHaveBeenCalledWith(question);
  });

  test("waits for English restatement on non-English questions", async () => {
    const original = "Che dice il Maestro sugli angeli?";
    const english = "What does the Master say about angels?";
    hasLocationIntent.mockImplementation(async (query: string) => query === english);

    const early = await startEarlyGeoIntent({
      question: original,
      siteId: "test-site",
      siteConfig: geoEnabledConfig,
      isDraftingQuery: false,
      geoToolsAvailable: true,
    });
    expect(early.kind).toBe("pendingEnglish");
    expect(hasLocationIntent).not.toHaveBeenCalled();

    const shouldUse = await completeGeoIntent(Promise.resolve(early), {
      originalQuestion: original,
      englishRetrievalQuery: english,
      siteId: "test-site",
      siteConfig: geoEnabledConfig,
      geoToolsCount: 1,
    });
    expect(shouldUse).toBe(true);
    expect(hasLocationIntent).toHaveBeenCalledWith(english);
  });

  test("logs detection errors and disables geo tools", async () => {
    const errors: unknown[] = [];
    const originalError = console.error;
    const originalWarn = console.warn;
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
    console.warn = jest.fn();
    hasLocationIntent.mockRejectedValueOnce(new Error("embed failed"));

    try {
      const early = await startEarlyGeoIntent({
        question: "What is meditation?",
        siteId: "test-site",
        siteConfig: geoEnabledConfig,
        isDraftingQuery: false,
        geoToolsAvailable: true,
      });
      expect(early).toEqual({ kind: "resolved", shouldUseGeoTools: false });
      expect(String(errors[0])).toContain("GEO-AWARENESS ERROR");
    } finally {
      console.error = originalError;
      console.warn = originalWarn;
    }
  });
});
