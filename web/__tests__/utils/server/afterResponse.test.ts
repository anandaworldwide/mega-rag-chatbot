/** @jest-environment node */

jest.mock("next/server", () => ({
  after: jest.fn((task: () => unknown) => {
    const result = task();
    if (result && typeof (result as Promise<unknown>).then === "function") {
      (result as Promise<unknown>).catch(() => undefined);
    }
  }),
}));

jest.mock("@vercel/functions", () => ({
  waitUntil: jest.fn(),
}));

import { after } from "next/server";
import { waitUntil } from "@vercel/functions";
import {
  keepFunctionAlive,
  scheduleAfterResponse,
  setAfterResponseSchedulerForTests,
} from "@/utils/server/afterResponse";

describe("scheduleAfterResponse", () => {
  afterEach(() => {
    setAfterResponseSchedulerForTests(null);
  });

  test("closes the stream before save runs", async () => {
    const order: string[] = [];
    let scheduled: (() => Promise<void>) | null = null;
    setAfterResponseSchedulerForTests((task) => {
      scheduled = task;
    });

    order.push("done");
    scheduleAfterResponse(async () => {
      order.push("save");
    });
    order.push("close");

    expect(order).toEqual(["done", "close"]);
    expect(scheduled).toBeTruthy();
    await scheduled!();
    expect(order).toEqual(["done", "close", "save"]);
  });

  test("logs save errors and does not throw to the caller", async () => {
    const errors: unknown[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
    let pending: Promise<void> | undefined;
    try {
      setAfterResponseSchedulerForTests((task) => {
        pending = task();
      });
      expect(() => {
        scheduleAfterResponse(async () => {
          throw new Error("save failed");
        });
      }).not.toThrow();
      await pending;
      expect(String(errors[0])).toContain("After-response task failed");
      expect((errors[0] as unknown[])[1]).toEqual(expect.objectContaining({ message: "save failed" }));
    } finally {
      console.error = originalError;
    }
  });

  test("keepFunctionAlive registers work without blocking the caller", async () => {
    const order: string[] = [];
    let scheduled: (() => Promise<void>) | null = null;
    setAfterResponseSchedulerForTests((task) => {
      scheduled = task;
    });

    let resolveSave: (() => void) | undefined;
    const save = new Promise<void>((resolve) => {
      resolveSave = resolve;
    });
    save.then(() => {
      order.push("save");
    });

    order.push("done");
    keepFunctionAlive(save);
    order.push("close");

    expect(order).toEqual(["done", "close"]);
    expect(scheduled).toBeTruthy();
    resolveSave!();
    await scheduled!();
    expect(order).toEqual(["done", "close", "save"]);
  });

  test("falls back to Next.js after() when waitUntil has no request context", async () => {
    const afterMock = after as unknown as jest.Mock;
    const waitUntilMock = waitUntil as unknown as jest.Mock;
    afterMock.mockClear();
    waitUntilMock.mockClear();

    let completed = false;
    scheduleAfterResponse(async () => {
      completed = true;
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(waitUntilMock).not.toHaveBeenCalled();
    expect(afterMock).toHaveBeenCalled();
    expect(completed).toBe(true);
  });
});
