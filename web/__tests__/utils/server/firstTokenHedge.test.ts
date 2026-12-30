/** @jest-environment node */

import { consumeHedgedStream, HEDGE_FIRST_TOKEN_MS } from "@/utils/server/firstTokenHedge";
import { extractGeoToolCalls, extractStreamedTextDelta } from "@/utils/server/geoToolCalls";

type ToolChunk = {
  content?: string | Array<{ type?: string; text?: string; name?: string; id?: string; input?: Record<string, unknown> }>;
  tool_call_chunks?: Array<{ name?: string; id?: string; args?: string; index?: number }>;
  tool_calls?: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>;
  additional_kwargs?: {
    tool_calls?: Array<{ function?: { name?: string; arguments?: string } }>;
  };
};

function abortError(): Error {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}

function chunkText(chunk: ToolChunk): string {
  return extractStreamedTextDelta(chunk) || "";
}

function chunkHasToolCalls(chunk: ToolChunk): boolean {
  return extractGeoToolCalls(chunk).length > 0;
}

async function* yieldValues(values: string[], signal: AbortSignal, pauseMs = 0): AsyncGenerator<string> {
  for (const value of values) {
    if (signal.aborted) {
      throw abortError();
    }
    if (pauseMs > 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, pauseMs);
        const onAbort = () => {
          clearTimeout(timer);
          reject(abortError());
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      });
    }
    if (signal.aborted) {
      throw abortError();
    }
    yield value;
  }
}

async function* hangUntilAbort(signal: AbortSignal): AsyncGenerator<string> {
  await new Promise<void>((_resolve, reject) => {
    const onAbort = () => reject(abortError());
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
  yield "";
}

async function* hangChunkUntilAbort(signal: AbortSignal): AsyncGenerator<ToolChunk> {
  await new Promise<void>((_resolve, reject) => {
    const onAbort = () => reject(abortError());
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
  yield { content: "" };
}

async function* timedChunks(
  steps: Array<{ at: number; chunk?: ToolChunk; end?: boolean }>,
  signal: AbortSignal
): AsyncGenerator<ToolChunk> {
  const startedAt = performance.now();
  for (const step of steps) {
    const waitMs = step.at - (performance.now() - startedAt);
    if (waitMs > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, waitMs);
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      });
    }
    if (signal.aborted) {
      return;
    }
    if (step.end) {
      return;
    }
    if (step.chunk) {
      yield step.chunk;
    }
  }
}

const TOOL_CALL_CHUNK: ToolChunk = {
  content: "",
  tool_call_chunks: [{ name: "search_more_sources", args: '{"query":"x"}', index: 0 }],
};
const TEXT_CHUNK: ToolChunk = { content: "Answer" };
const EMPTY_CHUNK: ToolChunk = { content: "" };

async function runHedgedToolChunks(options: {
  delayMs: number;
  primary: Array<{ at: number; chunk?: ToolChunk; end?: boolean }>;
  hedge: Array<{ at: number; chunk?: ToolChunk; end?: boolean }> | "hang";
}): Promise<{
  decision: Awaited<ReturnType<typeof consumeHedgedStream<ToolChunk>>>;
  received: ToolChunk[];
  started: string[];
  aborted: string[];
  elapsedMs: number;
}> {
  const received: ToolChunk[] = [];
  const started: string[] = [];
  const aborted: string[] = [];
  const startedAt = performance.now();
  const decision = await consumeHedgedStream<ToolChunk>({
    delayMs: options.delayMs,
    extractText: chunkText,
    hasToolCalls: chunkHasToolCalls,
    onChunk: (chunk) => {
      received.push(chunk);
    },
    startStream: (signal) => {
      const label = started.length === 0 ? "primary" : "hedge";
      started.push(label);
      signal.addEventListener("abort", () => aborted.push(label), { once: true });
      if (label === "hedge" && options.hedge === "hang") {
        return hangChunkUntilAbort(signal);
      }
      return timedChunks(label === "primary" ? options.primary : options.hedge, signal);
    },
  });
  return { decision, received, started, aborted, elapsedMs: performance.now() - startedAt };
}

describe("consumeHedgedStream", () => {
  test("HEDGE_FIRST_TOKEN_MS is 20 seconds", () => {
    expect(HEDGE_FIRST_TOKEN_MS).toBe(20000);
  });

  test("does not start a hedge when the primary emits a token before the delay", async () => {
    const received: string[] = [];
    const started: string[] = [];

    const decision = await consumeHedgedStream({
      delayMs: 80,
      extractText: (chunk: string) => chunk,
      onChunk: (chunk) => {
        received.push(chunk);
      },
      startStream: (signal) => {
        const label = started.length === 0 ? "primary" : "hedge";
        started.push(label);
        if (label === "hedge") {
          return yieldValues(["HEDGE"], signal);
        }
        return yieldValues(["hello", " world"], signal);
      },
    });

    expect(decision.hedgeFired).toBe(false);
    expect(decision.hedgeWinner).toBe("primary");
    expect(started).toEqual(["primary"]);
    expect(received).toEqual(["hello", " world"]);
  });

  test("fires a hedge after the delay with no primary token, streams the hedge winner, and aborts the loser", async () => {
    const received: string[] = [];
    const aborted: string[] = [];
    const started: string[] = [];

    const decision = await consumeHedgedStream({
      delayMs: 30,
      extractText: (chunk: string) => chunk,
      onChunk: (chunk) => {
        received.push(chunk);
      },
      startStream: (signal) => {
        const label = started.length === 0 ? "primary" : "hedge";
        started.push(label);
        signal.addEventListener("abort", () => aborted.push(label), { once: true });
        if (label === "primary") {
          return hangUntilAbort(signal);
        }
        return yieldValues(["FAST", " WIN"], signal, 5);
      },
    });

    expect(decision.hedgeFired).toBe(true);
    expect(decision.hedgeWinner).toBe("hedge");
    expect(received).toEqual(["FAST", " WIN"]);
    expect(received.join("")).not.toContain("SLOW");
    expect(aborted).toContain("primary");
    expect(aborted).not.toContain("hedge");
  });

  test("primary can still win after the hedge has fired, and hedge tokens are dropped", async () => {
    const received: string[] = [];
    const aborted: string[] = [];
    const started: string[] = [];

    const decision = await consumeHedgedStream({
      delayMs: 20,
      extractText: (chunk: string) => chunk,
      onChunk: (chunk) => {
        received.push(chunk);
      },
      startStream: (signal) => {
        const label = started.length === 0 ? "primary" : "hedge";
        started.push(label);
        signal.addEventListener("abort", () => aborted.push(label), { once: true });
        if (label === "primary") {
          return yieldValues(["P1", "P2"], signal, 25);
        }
        return hangUntilAbort(signal);
      },
    });

    expect(decision.hedgeFired).toBe(true);
    expect(decision.hedgeWinner).toBe("primary");
    expect(received).toEqual(["P1", "P2"]);
    expect(aborted).toContain("hedge");
  });

  test("after hedge start, a primary tool-call reply wins at once", async () => {
    const result = await runHedgedToolChunks({
      delayMs: 20,
      primary: [
        { at: 40, chunk: TOOL_CALL_CHUNK },
        { at: 40, end: true },
      ],
      hedge: "hang",
    });

    expect(result.decision.hedgeFired).toBe(true);
    expect(result.decision.hedgeWinner).toBe("primary");
    expect(typeof result.decision.firstTokenMs).toBe("number");
    expect(result.received).toEqual([TOOL_CALL_CHUNK]);
    expect(result.started).toEqual(["primary", "hedge"]);
    expect(result.aborted).toContain("hedge");
    expect(result.elapsedMs).toBeLessThan(150);
  });

  test("after hedge start, a backup tool-call reply wins at once", async () => {
    const result = await runHedgedToolChunks({
      delayMs: 20,
      primary: [{ at: 400, chunk: TOOL_CALL_CHUNK }, { at: 400, end: true }],
      hedge: [
        { at: 20, chunk: TOOL_CALL_CHUNK },
        { at: 20, end: true },
      ],
    });

    expect(result.decision.hedgeFired).toBe(true);
    expect(result.decision.hedgeWinner).toBe("hedge");
    expect(result.received).toEqual([TOOL_CALL_CHUNK]);
    expect(result.aborted).toContain("primary");
    expect(result.elapsedMs).toBeLessThan(150);
  });

  test("after hedge start, a primary tool-call reply beats later hedge text", async () => {
    const result = await runHedgedToolChunks({
      delayMs: 20,
      primary: [
        { at: 40, chunk: TOOL_CALL_CHUNK },
        { at: 40, end: true },
      ],
      hedge: [
        { at: 200, chunk: TEXT_CHUNK },
        { at: 200, end: true },
      ],
    });

    expect(result.decision.hedgeFired).toBe(true);
    expect(result.decision.hedgeWinner).toBe("primary");
    expect(result.received).toEqual([TOOL_CALL_CHUNK]);
    expect(result.received.some((chunk) => chunkText(chunk) === "Answer")).toBe(false);
    expect(result.aborted).toContain("hedge");
    expect(result.elapsedMs).toBeLessThan(150);
  });

  test("after hedge start, a backup tool-call reply beats later primary text", async () => {
    const result = await runHedgedToolChunks({
      delayMs: 20,
      primary: [
        { at: 200, chunk: TEXT_CHUNK },
        { at: 200, end: true },
      ],
      hedge: [
        { at: 20, chunk: TOOL_CALL_CHUNK },
        { at: 20, end: true },
      ],
    });

    expect(result.decision.hedgeFired).toBe(true);
    expect(result.decision.hedgeWinner).toBe("hedge");
    expect(result.received).toEqual([TOOL_CALL_CHUNK]);
    expect(result.received.some((chunk) => chunkText(chunk) === "Answer")).toBe(false);
    expect(result.aborted).toContain("primary");
    expect(result.elapsedMs).toBeLessThan(150);
  });

  test("after hedge start, an empty reply does not win and later text still wins", async () => {
    const result = await runHedgedToolChunks({
      delayMs: 20,
      primary: [
        { at: 40, chunk: EMPTY_CHUNK },
        { at: 40, end: true },
      ],
      hedge: [
        { at: 80, chunk: TEXT_CHUNK },
        { at: 80, end: true },
      ],
    });

    expect(result.decision.hedgeFired).toBe(true);
    expect(result.decision.hedgeWinner).toBe("hedge");
    expect(result.received).toEqual([TEXT_CHUNK]);
    expect(result.aborted).toContain("primary");
  });

  test("Anthropic tool_use blocks win after hedge start", async () => {
    const toolUseChunk: ToolChunk = {
      content: [{ type: "tool_use", id: "toolu_1", name: "search_more_sources", input: { query: "x" } }],
    };
    const result = await runHedgedToolChunks({
      delayMs: 20,
      primary: [
        { at: 40, chunk: toolUseChunk },
        { at: 40, end: true },
      ],
      hedge: "hang",
    });

    expect(result.decision.hedgeWinner).toBe("primary");
    expect(result.received).toEqual([toolUseChunk]);
    expect(result.aborted).toContain("hedge");
    expect(result.elapsedMs).toBeLessThan(150);
  });

  test("OpenAI additional_kwargs tool_calls win after hedge start", async () => {
    const kwargsChunk: ToolChunk = {
      content: "",
      additional_kwargs: {
        tool_calls: [{ function: { name: "get_user_location", arguments: '{"userProvidedLocation":"x"}' } }],
      },
    };
    const result = await runHedgedToolChunks({
      delayMs: 20,
      primary: [{ at: 200, chunk: TEXT_CHUNK }, { at: 200, end: true }],
      hedge: [
        { at: 20, chunk: kwargsChunk },
        { at: 20, end: true },
      ],
    });

    expect(result.decision.hedgeWinner).toBe("hedge");
    expect(result.received).toEqual([kwargsChunk]);
    expect(result.aborted).toContain("primary");
    expect(result.elapsedMs).toBeLessThan(150);
  });
});
