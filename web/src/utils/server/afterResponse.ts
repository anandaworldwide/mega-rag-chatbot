/**
 * Run work after the client stream has closed.
 * Uses Next.js `after()`. Errors are logged and never change the already-sent
 * response.
 */

import { after } from "next/server";

export type AfterResponseTask = () => Promise<void>;
export type AfterResponseScheduler = (task: AfterResponseTask) => void;

let schedulerOverride: AfterResponseScheduler | null = null;

export function setAfterResponseSchedulerForTests(scheduler: AfterResponseScheduler | null): void {
  schedulerOverride = scheduler;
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

  try {
    after(wrapped);
  } catch {
    void wrapped();
  }
}
