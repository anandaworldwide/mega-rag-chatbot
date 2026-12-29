/**
 * Run work after the client stream has closed.
 * Uses `waitUntil` from `@vercel/functions` so Vercel keeps the isolate alive.
 * Errors are logged and never change the already-sent response.
 */

import { waitUntil } from "@vercel/functions";

export type AfterResponseTask = () => Promise<void>;
export type AfterResponseScheduler = (task: AfterResponseTask) => void;

let schedulerOverride: AfterResponseScheduler | null = null;

export function setAfterResponseSchedulerForTests(scheduler: AfterResponseScheduler | null): void {
  schedulerOverride = scheduler;
}

function runWithWaitUntil(work: Promise<unknown>): void {
  try {
    waitUntil(work);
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

  runWithWaitUntil(wrapped());
}

/**
 * Keep the serverless isolate alive until `work` settles.
 * Use this for the Firestore answer save so the function is not frozen first.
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

  runWithWaitUntil(work);
}
