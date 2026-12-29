/** @jest-environment node */

import {
  ENABLED_GEO_TOOLS_COUNT,
  P50_PRE_ANSWER_STEP_MS,
  awaitGeoIntentAfterPreAnswer,
  concurrentPreAnswerDurationMs,
  formatPreAnswerTimingReport,
  launchGeoIntentCheck,
  sequentialPreAnswerDurationMs,
  shouldRunGeoIntentDetection,
  startGeoIntentCheck,
} from "@/utils/server/geoIntentCheck";
import { hasLocationIntentAsync, initializeLocationIntentDetector } from "@/utils/server/locationIntentDetector";
import type { SiteConfig } from "@/types/siteConfig";

jest.mock("@/utils/server/locationIntentDetector", () => ({
  initializeLocationIntentDetector: jest.fn().mockResolvedValue(undefined),
  hasLocationIntentAsync: jest.fn(),
}));

const mockHasLocationIntentAsync = hasLocationIntentAsync as jest.MockedFunction<typeof hasLocationIntentAsync>;
const mockInitialize = initializeLocationIntentDetector as jest.MockedFunction<typeof initializeLocationIntentDetector>;

const geoOnConfig = {
  siteId: "test-site",
  enableGeoAwareness: true,
} as SiteConfig;

const geoOffConfig = {
  siteId: "test-site",
  enableGeoAwareness: false,
} as SiteConfig;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function startGeo(params: {
  question: string;
  english?: string;
  siteConfig?: SiteConfig;
  geoToolsCount?: number;
  timingMetrics?: Record<string, unknown>;
}) {
  return startGeoIntentCheck({
    originalQuestion: params.question,
    englishRetrievalQueryPromise: Promise.resolve(params.english ?? params.question),
    siteConfig: params.siteConfig ?? geoOnConfig,
    siteId: (params.siteConfig ?? geoOnConfig).siteId,
    geoToolsCount: params.geoToolsCount ?? ENABLED_GEO_TOOLS_COUNT,
    timingMetrics: params.timingMetrics,
  });
}

describe("geo intent concurrent pre-answer", () => {
  beforeEach(() => {
    mockHasLocationIntentAsync.mockReset();
    mockHasLocationIntentAsync.mockResolvedValue(false);
    mockInitialize.mockClear();
    mockInitialize.mockResolvedValue(undefined);
  });

  test("starts the geo check before Pinecone setup and rephrase finish", async () => {
    const events: string[] = [];
    mockHasLocationIntentAsync.mockImplementation(async () => {
      events.push("geo-start");
      await delay(40);
      events.push("geo-end");
      return false;
    });

    const geoPromise = startGeo({ question: "What is the meaning of meditation?" });

    const pineconePromise = (async () => {
      events.push("pinecone-start");
      await delay(25);
      events.push("pinecone-end");
    })();
    const rephrasePromise = (async () => {
      events.push("rephrase-start");
      await delay(15);
      events.push("rephrase-end");
    })();
    const titleScopePromise = (async () => {
      events.push("titleScope-start");
      await delay(10);
      events.push("titleScope-end");
    })();

    await Promise.all([pineconePromise, rephrasePromise, titleScopePromise]);
    expect(events.indexOf("geo-start")).toBeGreaterThanOrEqual(0);
    expect(events.indexOf("geo-start")).toBeLessThan(events.indexOf("pinecone-end"));
    expect(events.indexOf("geo-start")).toBeLessThan(events.indexOf("rephrase-end"));
    expect(events.indexOf("geo-start")).toBeLessThan(events.indexOf("titleScope-end"));

    const { geo } = await awaitGeoIntentAfterPreAnswer(geoPromise, [
      pineconePromise,
      rephrasePromise,
      titleScopePromise,
    ]);
    expect(geo.shouldUseGeoTools).toBe(false);
    expect(events[events.length - 1]).toBe("geo-end");
  });

  test("English result matches main: same retrieval text and detector query", async () => {
    const question = "What is the meaning of meditation?";
    mockHasLocationIntentAsync.mockResolvedValue(false);
    const result = await startGeo({ question, english: question });
    expect(result.shouldUseGeoTools).toBe(false);
    expect(mockHasLocationIntentAsync).toHaveBeenCalledWith(question);
    expect(mockHasLocationIntentAsync).toHaveBeenCalledTimes(1);
  });

  test("English location question still binds geo when the detector returns true", async () => {
    mockHasLocationIntentAsync.mockResolvedValue(true);
    const result = await startGeo({ question: "What is the meaning of meditation?" });
    expect(result.shouldUseGeoTools).toBe(true);
    expect(mockHasLocationIntentAsync).toHaveBeenCalledWith("What is the meaning of meditation?");
  });

  test("non-English questions wait for the English restatement before detection", async () => {
    let resolveEnglish: (query: string) => void = () => {};
    const englishRetrievalQueryPromise = new Promise<string>((resolve) => {
      resolveEnglish = resolve;
    });
    const italian = "Che dice il Maestro sugli angeli?";
    const english = "What does the Master say about angels?";

    const geoPromise = startGeoIntentCheck({
      originalQuestion: italian,
      englishRetrievalQueryPromise,
      siteConfig: geoOnConfig,
      siteId: "test-site",
      geoToolsCount: ENABLED_GEO_TOOLS_COUNT,
    });

    await delay(20);
    expect(mockHasLocationIntentAsync).not.toHaveBeenCalled();

    resolveEnglish(english);
    const result = await geoPromise;
    expect(result.shouldUseGeoTools).toBe(false);
    expect(mockHasLocationIntentAsync).toHaveBeenCalledWith(english);
    expect(mockHasLocationIntentAsync).not.toHaveBeenCalledWith(italian);
  });

  test("launchGeoIntentCheck starts English detection without a restatement wait", async () => {
    mockHasLocationIntentAsync.mockImplementation(async () => {
      await delay(20);
      return false;
    });
    const launch = launchGeoIntentCheck({
      originalQuestion: "What is the meaning of meditation?",
      siteConfig: geoOnConfig,
      siteId: "test-site",
      geoToolsCount: ENABLED_GEO_TOOLS_COUNT,
    });
    await delay(5);
    expect(mockHasLocationIntentAsync).toHaveBeenCalledWith("What is the meaning of meditation?");
    launch.setEnglishRetrievalQuery("What is the meaning of meditation?");
    await expect(launch.geoIntentPromise).resolves.toEqual({ shouldUseGeoTools: false });
  });

  test("geo-off skips detection", async () => {
    const result = await startGeo({
      question: "How do I find a local meditation group?",
      siteConfig: geoOffConfig,
    });
    expect(result.shouldUseGeoTools).toBe(false);
    expect(mockHasLocationIntentAsync).not.toHaveBeenCalled();
    expect(
      shouldRunGeoIntentDetection({
        originalQuestion: "How do I find a local meditation group?",
        siteConfig: geoOffConfig,
        geoToolsCount: ENABLED_GEO_TOOLS_COUNT,
      })
    ).toBe(false);
  });

  test("drafting queries skip detection", async () => {
    const question = "Draft an invitation to the Portland center gathering";
    const result = await startGeo({ question });
    expect(result.shouldUseGeoTools).toBe(false);
    expect(mockHasLocationIntentAsync).not.toHaveBeenCalled();
    expect(
      shouldRunGeoIntentDetection({
        originalQuestion: question,
        siteConfig: geoOnConfig,
        geoToolsCount: ENABLED_GEO_TOOLS_COUNT,
      })
    ).toBe(false);
  });

  test("detector errors disable geo tools and log as main", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    mockHasLocationIntentAsync.mockRejectedValue(new Error("Intent detection failed"));

    const result = await startGeo({ question: "What is the meaning of meditation?" });
    expect(result.shouldUseGeoTools).toBe(false);
    expect(warn).toHaveBeenCalledWith("⚠️ Error in semantic location intent detection:", expect.any(Error));
    expect(warn).toHaveBeenCalledWith("Falling back to disabled geo-awareness");
    expect(error).toHaveBeenCalledWith(
      "🌍 GEO-AWARENESS ERROR:",
      expect.objectContaining({
        error: "Intent detection failed",
      })
    );
    warn.mockRestore();
    error.mockRestore();
  });

  test("mocked p50 timing shows concurrent pre-answer shorter than sequential", () => {
    expect(P50_PRE_ANSWER_STEP_MS).toEqual({ geoIntent: 310, pinecone: 80, rephrase: 40 });
    expect(sequentialPreAnswerDurationMs()).toBe(430);
    expect(concurrentPreAnswerDurationMs()).toBe(310);
    const report = formatPreAnswerTimingReport();
    expect(report).toContain("geoIntent: 310 ms");
    expect(report).toContain("pinecone: 80 ms");
    expect(report).toContain("rephrase: 40 ms");
    expect(report).toContain("Sequential pre-answer: 430 ms");
    expect(report).toContain("Concurrent pre-answer: 310 ms");
    expect(report).toContain("Saved: 120 ms");
    console.log(report);
  });

  test("delayed mocks: geo is awaited only after Pinecone and rephrase promises start", async () => {
    const order: string[] = [];
    const geoPromise = delay(30).then(() => {
      order.push("geo-done");
      return "geo";
    });
    order.push("geo-started");
    const pineconePromise = delay(10).then(() => {
      order.push("pinecone-done");
      return "pinecone";
    });
    order.push("pinecone-started");
    const rephrasePromise = delay(5).then(() => {
      order.push("rephrase-done");
      return "rephrase";
    });
    order.push("rephrase-started");

    const { geo, preAnswer } = await awaitGeoIntentAfterPreAnswer(geoPromise, [pineconePromise, rephrasePromise]);
    expect(geo).toBe("geo");
    expect(preAnswer).toEqual(["pinecone", "rephrase"]);
    expect(order.indexOf("geo-started")).toBeLessThan(order.indexOf("pinecone-done"));
    expect(order.indexOf("geo-started")).toBeLessThan(order.indexOf("rephrase-done"));
    expect(order.indexOf("pinecone-started")).toBeLessThan(order.indexOf("geo-done"));
    expect(order.indexOf("rephrase-started")).toBeLessThan(order.indexOf("geo-done"));
  });
});
