/**
 * Hedged first-token streaming: if the primary model call emits no answer
 * text before HEDGE_FIRST_TOKEN_MS, start an identical second call.
 * The first call that emits a text token wins. The loser is aborted.
 * After the backup starts, a completed reply with tool calls also wins.
 * An empty reply does not win while the other call is still open.
 * Tokens from the two calls are never mixed.
 *
 * 20s: a 6s backup fired on 22 of 85 preview turns with 0 hedge wins and
 * slower TTFB (10.70s vs 5.27s). Keep a stall backup without a second
 * in-flight call on typical Grok TTFB.
 */

export const HEDGE_FIRST_TOKEN_MS = 20000;

export type HedgeWinner = "primary" | "hedge";

export type HedgeDecision = {
  hedgeFired: boolean;
  hedgeWinner: HedgeWinner;
  firstTokenMs: number | null;
};

export type HedgeCallMetrics = {
  name: string;
  fired: boolean;
  winner: HedgeWinner;
  firstTokenMs: number | null;
};

export type HedgedStreamOptions<T> = {
  startStream: (signal: AbortSignal) => AsyncIterable<T>;
  extractText: (chunk: T) => string;
  hasToolCalls?: (chunk: T) => boolean;
  onChunk: (chunk: T) => void | Promise<void>;
  delayMs?: number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
};

type IterResult<T> = { chunk?: T; done: boolean; error?: unknown };

type HedgeEvent<T> =
  | { type: "primary"; result: IterResult<T> }
  | { type: "hedge"; result: IterResult<T> }
  | { type: "delay" };

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const name = (error as { name?: string }).name;
  const message = String((error as { message?: string }).message ?? "");
  return name === "AbortError" || /aborted/i.test(message);
}

async function nextOrEnd<T>(iterator: AsyncIterator<T>): Promise<IterResult<T>> {
  try {
    const result = await iterator.next();
    if (result.done) {
      return { done: true };
    }
    return { chunk: result.value, done: false };
  } catch (error) {
    if (isAbortError(error)) {
      return { done: true };
    }
    return { done: true, error };
  }
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
}

async function pump<T>(
  iterator: AsyncIterator<T>,
  emit: (result: IterResult<T>) => void,
  stopped: () => boolean
): Promise<void> {
  while (!stopped()) {
    const result = await nextOrEnd(iterator);
    emit(result);
    if (result.done) {
      return;
    }
  }
}

/**
 * Consume a model stream. After `delayMs` with no text token, start a hedge.
 * Only the winning call's chunks are passed to `onChunk`.
 */
export async function consumeHedgedStream<T>(options: HedgedStreamOptions<T>): Promise<HedgeDecision> {
  const delayMs = options.delayMs ?? HEDGE_FIRST_TOKEN_MS;
  const sleep = options.sleep ?? defaultSleep;
  const extractText = options.extractText;
  const hasToolCalls = options.hasToolCalls;
  const startedAt = performance.now();

  const primaryAbort = new AbortController();
  const hedgeAbort = new AbortController();
  const delayAbort = new AbortController();

  const primaryIter = options.startStream(primaryAbort.signal)[Symbol.asyncIterator]();
  let hedgeIter: AsyncIterator<T> | null = null;

  let hedgeFired = false;
  let winner: HedgeWinner | null = null;
  let primaryDone = false;
  let hedgeDone = false;
  let firstTokenMs: number | null = null;

  const primaryBuffered: T[] = [];
  const hedgeBuffered: T[] = [];

  const markFirstToken = (chunk: T) => {
    if (firstTokenMs !== null) {
      return;
    }
    if (extractText(chunk) || hasToolCalls?.(chunk) === true) {
      firstTokenMs = Math.round(performance.now() - startedAt);
    }
  };

  const bufferHasToolCalls = (buffer: T[]) =>
    Boolean(hasToolCalls) && buffer.some((chunk) => hasToolCalls!(chunk));

  const queue: HedgeEvent<T>[] = [];
  let wake: (() => void) | null = null;
  const waitForEvent = () => {
    if (queue.length > 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      wake = resolve;
    });
  };
  const enqueue = (event: HedgeEvent<T>) => {
    queue.push(event);
    if (wake) {
      const resolve = wake;
      wake = null;
      resolve();
    }
  };

  const stopPrimaryPump = () => winner !== null && winner !== "primary";
  const stopHedgePump = () => winner !== null && winner !== "hedge";

  void pump(primaryIter, (result) => enqueue({ type: "primary", result }), stopPrimaryPump);
  void sleep(delayMs, delayAbort.signal).then(() => enqueue({ type: "delay" }));

  const startHedge = () => {
    if (hedgeFired || winner) {
      return;
    }
    hedgeFired = true;
    hedgeIter = options.startStream(hedgeAbort.signal)[Symbol.asyncIterator]();
    void pump(hedgeIter, (result) => enqueue({ type: "hedge", result }), stopHedgePump);
  };

  const chooseWinner = async (who: HedgeWinner, firstTextChunk?: T) => {
    winner = who;
    delayAbort.abort();
    if (who === "primary") {
      hedgeAbort.abort();
      for (const chunk of primaryBuffered) {
        await options.onChunk(chunk);
      }
    } else {
      primaryAbort.abort();
      for (const chunk of hedgeBuffered) {
        await options.onChunk(chunk);
      }
    }
    if (firstTextChunk !== undefined) {
      await options.onChunk(firstTextChunk);
    }
  };

  try {
    while (winner === null) {
      await waitForEvent();
      const event = queue.shift();
      if (!event) {
        continue;
      }

      if (event.type === "delay") {
        if (winner === null && !primaryDone) {
          startHedge();
        }
        continue;
      }

      if (event.result.error) {
        throw event.result.error;
      }

      if (event.type === "primary") {
        if (event.result.done) {
          primaryDone = true;
          if (winner === null && !hedgeFired) {
            delayAbort.abort();
            await chooseWinner("primary");
          } else if (winner === null && hedgeFired && bufferHasToolCalls(primaryBuffered)) {
            await chooseWinner("primary");
          } else if (winner === null && hedgeDone) {
            await chooseWinner("primary");
          }
          continue;
        }
        const chunk = event.result.chunk as T;
        markFirstToken(chunk);
        if (extractText(chunk)) {
          await chooseWinner("primary", chunk);
        } else {
          primaryBuffered.push(chunk);
        }
        continue;
      }

      if (event.result.done) {
        hedgeDone = true;
        if (winner === null && bufferHasToolCalls(hedgeBuffered)) {
          await chooseWinner("hedge");
        } else if (winner === null && primaryDone) {
          await chooseWinner("primary");
        }
        continue;
      }
      const chunk = event.result.chunk as T;
      markFirstToken(chunk);
      if (extractText(chunk)) {
        await chooseWinner("hedge", chunk);
      } else {
        hedgeBuffered.push(chunk);
      }
    }

    while (true) {
      const winDone = winner === "primary" ? primaryDone : hedgeDone;
      if (winDone && queue.length === 0) {
        break;
      }
      await waitForEvent();
      const event = queue.shift();
      if (!event) {
        continue;
      }
      if (event.type === "delay") {
        continue;
      }
      if (event.type !== winner) {
        continue;
      }
      if (event.result.error) {
        throw event.result.error;
      }
      if (event.result.done) {
        if (winner === "primary") {
          primaryDone = true;
        } else {
          hedgeDone = true;
        }
        break;
      }
      await options.onChunk(event.result.chunk as T);
    }

    return { hedgeFired, hedgeWinner: winner ?? "primary", firstTokenMs };
  } finally {
    delayAbort.abort();
    if (winner !== "hedge") {
      hedgeAbort.abort();
    }
    if (winner !== "primary") {
      primaryAbort.abort();
    }
  }
}
