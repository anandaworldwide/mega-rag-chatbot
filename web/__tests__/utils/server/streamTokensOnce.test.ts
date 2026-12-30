/** @jest-environment node */

import { RunnableLambda } from "@langchain/core/runnables";
import { extractStreamedTextDelta } from "@/utils/server/geoToolCalls";
import { streamHedgedAnswer, tokenHandlersFromConfig } from "@/utils/server/makechain";

const TOKENS = ["Non", " posso", " respir", "azione"];
const EXPECTED = "Non posso respirazione";
const DOUBLED = "NonNon posso posso respir respirazioneazione";

function abortError(): Error {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}

function concatChunk(content: string) {
  return {
    content,
    concat(other: { content?: string }) {
      return concatChunk(`${content}${other?.content ?? ""}`);
    },
  };
}

function streamChunks(chunks: string[], signal?: AbortSignal, pauseMs = 0): AsyncIterable<{ content: string }> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) {
        if (signal?.aborted) {
          throw abortError();
        }
        if (pauseMs > 0) {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, pauseMs);
            const onAbort = () => {
              clearTimeout(timer);
              reject(abortError());
            };
            if (signal?.aborted) {
              onAbort();
              return;
            }
            signal?.addEventListener("abort", onAbort, { once: true });
          });
        }
        if (signal?.aborted) {
          throw abortError();
        }
        yield concatChunk(chunk);
      }
    },
  };
}

async function* hangUntilAbort(signal: AbortSignal): AsyncGenerator<{ content: string }> {
  await new Promise<void>((_resolve, reject) => {
    const onAbort = () => reject(abortError());
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
  yield concatChunk("");
}

async function collectThroughFirstPassStream(options: {
  startStream: (signal: AbortSignal) => AsyncIterable<unknown>;
  delayMs?: number;
}): Promise<{ received: string[]; started: number; streamCallbacks: unknown[] }> {
  const received: string[] = [];
  const streamCallbacks: unknown[] = [];
  let started = 0;
  const handler = {
    handleLLMNewToken(token: string) {
      received.push(token);
    },
  };
  const lambda = RunnableLambda.from(async (promptValue: unknown, config?: { callbacks?: unknown }) => {
    const handlers = tokenHandlersFromConfig(config);
    return streamHedgedAnswer(
      {
        stream: (_messages: unknown, streamOptions?: { signal?: AbortSignal; callbacks?: unknown[] }) => {
          started += 1;
          streamCallbacks.push(streamOptions?.callbacks);
          // ChatOpenAI.stream fires inherited handleLLMNewToken. Empty callbacks must prevent that.
          const inherited = tokenHandlersFromConfig({ callbacks: streamOptions?.callbacks });
          const inner = options.startStream(streamOptions?.signal ?? new AbortController().signal);
          return (async function* consume() {
            for await (const chunk of inner) {
              const text = extractStreamedTextDelta(chunk);
              if (text) {
                for (const extra of inherited) {
                  await extra(text);
                }
              }
              yield chunk;
            }
          })();
        },
      },
      promptValue,
      {},
      async (chunk) => {
        const text = extractStreamedTextDelta(chunk);
        if (!text) {
          return;
        }
        for (const tokenHandler of handlers) {
          await tokenHandler(text);
        }
      },
      options.delayMs
    );
  });

  await lambda.invoke("prompt", { callbacks: [handler] });
  return { received, started, streamCallbacks };
}

describe("stream tokens reach the client once", () => {
  test("no-hedge first-pass stream emits each token once through LangChain callbacks", async () => {
    const { received, started, streamCallbacks } = await collectThroughFirstPassStream({
      delayMs: 80,
      startStream: (signal) => streamChunks(TOKENS, signal),
    });

    expect(started).toBe(1);
    expect(streamCallbacks).toEqual([[]]);
    expect(received).toEqual(TOKENS);
    expect(received.join("")).toBe(EXPECTED);
    expect(received.join("")).not.toBe(DOUBLED);
  });

  test("hedge-fired primary winner does not mix hedge tokens into the same stream", async () => {
    let calls = 0;
    const { received, started } = await collectThroughFirstPassStream({
      delayMs: 20,
      startStream: (signal) => {
        calls += 1;
        if (calls === 1) {
          return streamChunks(TOKENS, signal, 30);
        }
        return hangUntilAbort(signal);
      },
    });

    expect(started).toBe(2);
    expect(received).toEqual(TOKENS);
    expect(received.join("")).toBe(EXPECTED);
    expect(received.join("")).not.toContain("HEDGE");
    expect(received.join("")).not.toBe(DOUBLED);
  });

  test("when primary and hedge emit the same tokens, the client still gets each token once", async () => {
    const { received, started } = await collectThroughFirstPassStream({
      delayMs: 15,
      startStream: (signal) => streamChunks(TOKENS, signal, 20),
    });

    expect(started).toBe(2);
    expect(received).toEqual(TOKENS);
    expect(received.join("")).toBe(EXPECTED);
    expect(received.join("")).not.toBe(DOUBLED);
  });

  test("post-tool streamHedgedAnswer emits each token once", async () => {
    const received: string[] = [];
    const streamCallbacks: unknown[] = [];
    await streamHedgedAnswer(
      {
        stream: (_messages: unknown, streamOptions?: { signal?: AbortSignal; callbacks?: unknown[] }) => {
          streamCallbacks.push(streamOptions?.callbacks);
          return streamChunks(TOKENS, streamOptions?.signal);
        },
      },
      "post-tool messages",
      {},
      async (chunk) => {
        const text = extractStreamedTextDelta(chunk);
        if (text) {
          received.push(text);
        }
      },
      80
    );

    expect(streamCallbacks).toEqual([[]]);
    expect(received).toEqual(TOKENS);
    expect(received.join("")).toBe(EXPECTED);
    expect(received.join("")).not.toBe(DOUBLED);
  });

  test("aborted hedge call cannot write even if it keeps yielding", async () => {
    const received: string[] = [];
    let started = 0;
    await streamHedgedAnswer(
      {
        stream: (_messages: unknown, streamOptions?: { signal?: AbortSignal }) => {
          started += 1;
          const signal = streamOptions?.signal ?? new AbortController().signal;
          if (started === 1) {
            return streamChunks(TOKENS, signal, 30);
          }
          return (async function* loserIgnoresAbort() {
            await new Promise((resolve) => setTimeout(resolve, 80));
            yield concatChunk("HEDGE");
            await new Promise((resolve) => setTimeout(resolve, 20));
            yield concatChunk(" AFTER-ABORT");
          })();
        },
      },
      "prompt",
      {},
      async (chunk) => {
        const text = extractStreamedTextDelta(chunk);
        if (text) {
          received.push(text);
        }
      },
      15
    );

    expect(started).toBe(2);
    expect(received).toEqual(TOKENS);
    expect(received.join("")).not.toContain("HEDGE");
    expect(received.join("")).not.toContain("AFTER-ABORT");
  });
});

describe("hedge tool-call replies and per-call metrics", () => {
  test("streamHedgedAnswer lets a completed tool-call reply win after the hedge starts", async () => {
    const received: unknown[] = [];
    const timingMetrics: Record<string, unknown> = {};
    const toolChunk = {
      content: "",
      tool_call_chunks: [{ name: "search_more_sources", args: '{"query":"x"}', index: 0 }],
    };
    let started = 0;

    await streamHedgedAnswer(
      {
        stream: (_messages: unknown, streamOptions?: { signal?: AbortSignal }) => {
          started += 1;
          const signal = streamOptions?.signal ?? new AbortController().signal;
          if (started === 1) {
            return (async function* primaryToolCall() {
              await new Promise((resolve) => setTimeout(resolve, 40));
              if (signal.aborted) {
                throw abortError();
              }
              yield toolChunk;
            })();
          }
          return hangUntilAbort(signal);
        },
      },
      "prompt",
      timingMetrics,
      async (chunk) => {
        received.push(chunk);
      },
      20,
      "answer"
    );

    expect(started).toBe(2);
    expect(received).toEqual([toolChunk]);
    expect(timingMetrics.hedgeFired).toBe(true);
    expect(timingMetrics.hedgeWinner).toBe("primary");
    expect(timingMetrics.hedgeCalls).toEqual([
      expect.objectContaining({ name: "answer", fired: true, winner: "primary" }),
    ]);
  });

  test("records hedge results for every model call without overwrite", async () => {
    const timingMetrics: Record<string, unknown> = {};

    await streamHedgedAnswer(
      {
        stream: (_messages: unknown, streamOptions?: { signal?: AbortSignal }) =>
          streamChunks(["A"], streamOptions?.signal),
      },
      "first",
      timingMetrics,
      async () => {},
      80,
      "answer"
    );
    await streamHedgedAnswer(
      {
        stream: (_messages: unknown, streamOptions?: { signal?: AbortSignal }) =>
          streamChunks(["B"], streamOptions?.signal),
      },
      "second",
      timingMetrics,
      async () => {},
      80,
      "followUp"
    );

    expect(timingMetrics.hedgeCalls).toEqual([
      expect.objectContaining({ name: "answer", fired: false, winner: "primary" }),
      expect.objectContaining({ name: "followUp", fired: false, winner: "primary" }),
    ]);
    expect(timingMetrics.hedgeFired).toBe(false);
    expect(timingMetrics.hedgeWinner).toBe("primary");
  });
});

describe("hedge does not start before the delay", () => {
  test("a fast primary does not start or forward a hedge stream", async () => {
    let calls = 0;
    const { received, started } = await collectThroughFirstPassStream({
      delayMs: 80,
      startStream: (signal) => {
        calls += 1;
        if (calls === 1) {
          return streamChunks(TOKENS, signal);
        }
        return hangUntilAbort(signal);
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(started).toBe(1);
    expect(received).toEqual(TOKENS);
  });
});
