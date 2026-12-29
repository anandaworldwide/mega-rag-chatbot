/** @jest-environment node */

import {
  CHAT_DOCUMENT_READY_BACKOFF_MS,
  chatSnapshotExists,
  setChatDocumentReadyDelaysForTests,
  waitForChatDocument,
} from "@/utils/server/chatDocumentReady";

describe("waitForChatDocument", () => {
  afterEach(() => {
    setChatDocumentReadyDelaysForTests(null);
  });

  test("returns the document when it appears within the retry window", async () => {
    setChatDocumentReadyDelaysForTests([250, 750, 2000]);
    jest.useFakeTimers();
    let calls = 0;
    const load = jest.fn(async () => {
      calls += 1;
      return { exists: calls >= 2 };
    });

    const pending = waitForChatDocument(load, chatSnapshotExists);
    await jest.advanceTimersByTimeAsync(250);
    const snapshot = await pending;

    expect(snapshot.exists).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
    jest.useRealTimers();
  });

  test("returns the missing snapshot after the retry window", async () => {
    setChatDocumentReadyDelaysForTests([...CHAT_DOCUMENT_READY_BACKOFF_MS]);
    jest.useFakeTimers();
    const load = jest.fn(async () => ({ exists: false }));

    const pending = waitForChatDocument(load, chatSnapshotExists);
    await jest.runAllTimersAsync();
    const snapshot = await pending;

    expect(snapshot.exists).toBe(false);
    expect(load).toHaveBeenCalledTimes(1 + CHAT_DOCUMENT_READY_BACKOFF_MS.length);
    jest.useRealTimers();
  });
});
