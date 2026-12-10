/** @jest-environment node */

import { consumeHedgedStream } from "@/utils/server/firstTokenHedge";
import { TechniqueRefusalStreamFilter, TECHNIQUE_REFUSAL_MARKER, TECHNIQUE_REFUSAL_SITE_ID } from "@/utils/server/techniqueRefusal";

async function* chunkStream(chunks: string[], signal: AbortSignal): AsyncGenerator<string> {
  for (const chunk of chunks) {
    if (signal.aborted) {
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    }
    yield chunk;
  }
}

describe("post-retrieval answer streaming", () => {
  test("streams the follow-up answer in more than one chunk and strips a split technique-refusal marker", async () => {
    const prefix = "I cannot teach that technique here. Please use the support page.";
    const marker = `\n${TECHNIQUE_REFUSAL_MARKER}`;
    const chunks = [prefix.slice(0, 12), prefix.slice(12), marker.slice(0, 6), marker.slice(6)];
    const filter = new TechniqueRefusalStreamFilter(TECHNIQUE_REFUSAL_SITE_ID);
    const visibleChunks: string[] = [];

    await consumeHedgedStream({
      delayMs: 80,
      extractText: (chunk: string) => chunk,
      onChunk: (chunk) => {
        const visible = filter.push(chunk);
        if (visible) {
          visibleChunks.push(visible);
        }
      },
      startStream: (signal) => chunkStream(chunks, signal),
    });
    const leftover = filter.finish();
    if (leftover) {
      visibleChunks.push(leftover);
    }

    expect(visibleChunks.length).toBeGreaterThan(1);
    expect(visibleChunks.join("")).toBe(prefix);
    expect(visibleChunks.join("")).not.toContain(TECHNIQUE_REFUSAL_MARKER);
    expect(filter.isTechniqueRefusal()).toBe(true);
  });
});
