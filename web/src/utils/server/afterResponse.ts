/**
 * Run work after the client stream has closed.
 * Uses `waitUntil` from `@vercel/functions` when a request context exists.
 * Falls back to Next.js `after()` when waitUntil cannot register the promise.
 * Title, metrics, and lock release go through this path.
 * Errors are logged and never change the already-sent response.
 */

import { after } from "next/server";
import { waitUntil } from "@vercel/functions";

export type AfterResponseTask = () => Promise<void>;
export type AfterResponseScheduler = (task: AfterResponseTask) => void;

const VERCEL_REQUEST_CONTEXT = Symbol.for("@vercel/request-context");

let schedulerOverride: AfterResponseScheduler | null = null;

export function setAfterResponseSchedulerForTests(scheduler: AfterResponseScheduler | null): void {
  schedulerOverride = scheduler;
}

function getVercelWaitUntil(): ((promise: Promise<unknown>) => unknown) | undefined {
  const holder = globalThis as unknown as Record<
    symbol,
    { get?: () => { waitUntil?: (promise: Promise<unknown>) => unknown } } | undefined
  >;
  const ctx = holder[VERCEL_REQUEST_CONTEXT]?.get?.() ?? {};
  return typeof ctx.waitUntil === "function" ? ctx.waitUntil : undefined;
}

function runAfterResponse(work: Promise<unknown>): void {
  if (getVercelWaitUntil()) {
    try {
      waitUntil(work);
      return;
    } catch {
      // Fall through to Next.js after() when waitUntil throws.
    }
  }

  try {
    after(async () => {
      await work;
    });
    return;
  } catch {
    void work;
  }
}

/**
 * Schedule `task` after the response. Failures are logged only.
 */
export function scheduleAfterResponse(task: AfterResponseTask): void {
  const wrapped: AfterResponseTask = async () => {
    try {
      await task();
    } catch (error) {
      console.error("After-response task failed:", error);
    }
  };

  if (schedulerOverride) {
    schedulerOverride(wrapped);
    return;
  }

  runAfterResponse(wrapped());
}

/**
 * Keep the serverless isolate alive until `work` settles.
 * Use this only for work that runs after the response has closed.
 */
export function keepFunctionAlive(work: Promise<unknown>): void {
  if (schedulerOverride) {
    schedulerOverride(async () => {
      try {
        await work;
      } catch (error) {
        console.error("After-response task failed:", error);
      }
    });
    return;
  }

  runAfterResponse(work);
}
