/**
 * @jest-environment jsdom
 */

import {
  flushPendingDoc,
  getDocSaveState,
  markDocSaveFailed,
  markDocSaved,
  noteAllocatedDocId,
  resetPendingDocActionsForTests,
  runWhenConvSaved,
  runWhenDocSaved,
} from "@/utils/client/pendingDocActions";

describe("pendingDocActions", () => {
  beforeEach(() => {
    resetPendingDocActionsForTests();
  });

  test("runs a click queued before saved once saved arrives", () => {
    const runs: string[] = [];
    noteAllocatedDocId("doc-1");

    const queued = runWhenDocSaved("doc-1", () => {
      runs.push("vote");
    });

    expect(queued).toBe(true);
    expect(runs).toEqual([]);
    expect(getDocSaveState("doc-1")).toBe("pending");

    markDocSaved("doc-1");

    expect(runs).toEqual(["vote"]);
    expect(getDocSaveState("doc-1")).toBe("saved");
  });

  test("cancels a queued click when save failed arrives", () => {
    const runs: string[] = [];
    noteAllocatedDocId("doc-2");

    const queued = runWhenDocSaved("doc-2", () => {
      runs.push("vote");
    });
    expect(queued).toBe(true);

    markDocSaveFailed("doc-2");

    expect(runs).toEqual([]);
    expect(getDocSaveState("doc-2")).toBe("failed");
    expect(runWhenDocSaved("doc-2", () => runs.push("late"))).toBe(false);
    expect(runs).toEqual([]);
  });

  test("runs immediately for a historical docId that is not awaiting save", () => {
    const runs: string[] = [];
    expect(runWhenDocSaved("old-doc", () => runs.push("vote"))).toBe(true);
    expect(runs).toEqual(["vote"]);
  });

  test("keeps only the last queued action per docId", () => {
    const runs: string[] = [];
    noteAllocatedDocId("doc-last");
    expect(runWhenDocSaved("doc-last", () => runs.push("first"))).toBe(true);
    expect(runWhenDocSaved("doc-last", () => runs.push("second"))).toBe(true);
    markDocSaved("doc-last");
    expect(runs).toEqual(["second"]);
  });

  test("flush runs the last action and later clicks run immediately", () => {
    const runs: string[] = [];
    noteAllocatedDocId("doc-flush");
    expect(runWhenDocSaved("doc-flush", () => runs.push("queued"))).toBe(true);
    flushPendingDoc("doc-flush");
    expect(runs).toEqual(["queued"]);
    expect(getDocSaveState("doc-flush")).toBeUndefined();
    expect(runWhenDocSaved("doc-flush", () => runs.push("direct"))).toBe(true);
    expect(runs).toEqual(["queued", "direct"]);
  });

  test("queues a conversation rename until the pending doc is saved", () => {
    const runs: string[] = [];
    noteAllocatedDocId("doc-conv", "conv-1");
    expect(runWhenConvSaved("conv-1", () => runs.push("rename"))).toBe(true);
    expect(runs).toEqual([]);
    markDocSaved("doc-conv");
    expect(runs).toEqual(["rename"]);
  });
});
