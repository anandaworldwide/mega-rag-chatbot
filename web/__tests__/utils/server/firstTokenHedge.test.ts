/** @jest-environment node */

import { consumeHedgedStream, HEDGE_FIRST_TOKEN_MS } from "@/utils/server/firstTokenHedge";

function abortError(): Error {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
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
});
