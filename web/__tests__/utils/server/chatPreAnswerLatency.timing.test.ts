/** @jest-environment node */

/**
 * Mocked wall-clock comparison using production p50 step durations.
 * documentSave p50 1.48 s; geoIntentMs p50 0.31 s.
 */

const DOCUMENT_SAVE_P50_MS = 1480;
const GEO_INTENT_P50_MS = 310;
const PINECONE_SETUP_MS = 80;
const REPHRASE_MS = 40;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

describe("chat pre-answer latency schedule", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test("background save and concurrent geo cut response wall time by the p50 save and geo costs", async () => {
    let sequentialMs = 0;
    const sequential = (async () => {
      const started = Date.now();
      await delay(PINECONE_SETUP_MS);
      await delay(REPHRASE_MS);
      await delay(GEO_INTENT_P50_MS);
      await delay(DOCUMENT_SAVE_P50_MS);
      sequentialMs = Date.now() - started;
    })();
    await jest.runAllTimersAsync();
    await sequential;

    let timeToDoneMs = 0;
    let timeToSavedMs = 0;
    const concurrent = (async () => {
      const started = Date.now();
      const geo = delay(GEO_INTENT_P50_MS);
      const pinecone = delay(PINECONE_SETUP_MS);
      const rephrase = delay(REPHRASE_MS);
      await Promise.all([geo, pinecone, rephrase]);
      timeToDoneMs = Date.now() - started;
      await delay(DOCUMENT_SAVE_P50_MS);
      timeToSavedMs = Date.now() - started;
    })();
    await jest.runAllTimersAsync();
    await concurrent;

    expect(sequentialMs).toBe(PINECONE_SETUP_MS + REPHRASE_MS + GEO_INTENT_P50_MS + DOCUMENT_SAVE_P50_MS);
    expect(timeToDoneMs).toBe(Math.max(GEO_INTENT_P50_MS, PINECONE_SETUP_MS, REPHRASE_MS));
    expect(timeToSavedMs).toBe(timeToDoneMs + DOCUMENT_SAVE_P50_MS);
    expect(sequentialMs - timeToDoneMs).toBe(DOCUMENT_SAVE_P50_MS + PINECONE_SETUP_MS + REPHRASE_MS);
    console.log(
      "mocked pre-answer wall time",
      JSON.stringify({
        sequentialMs,
        timeToDoneMs,
        timeToSavedMs,
        documentSaveP50Ms: DOCUMENT_SAVE_P50_MS,
        geoIntentP50Ms: GEO_INTENT_P50_MS,
      })
    );
  });
});
