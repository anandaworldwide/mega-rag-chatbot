/**
 * @jest-environment jsdom
 */

import {
  getDocSaveState,
  markDocSaveFailed,
  markDocSaved,
  noteAllocatedDocId,
  resetPendingDocActionsForTests,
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
});
