/**
 * Queue id actions until the chat stream confirms the Firestore save.
 * A failed save cancels the queue.
 */

export type DocSaveState = "pending" | "saved" | "failed";

type QueuedAction = () => void | Promise<void>;

const states = new Map<string, DocSaveState>();
const queues = new Map<string, QueuedAction[]>();

export function resetPendingDocActionsForTests(): void {
  states.clear();
  queues.clear();
}

export function getDocSaveState(docId: string): DocSaveState | undefined {
  return states.get(docId);
}

export function noteAllocatedDocId(docId: string): void {
  if (!docId) {
    return;
  }
  const current = states.get(docId);
  if (current === "saved" || current === "failed") {
    return;
  }
  states.set(docId, "pending");
}

export function markDocSaved(docId: string): void {
  if (!docId) {
    return;
  }
  states.set(docId, "saved");
  const queued = queues.get(docId) ?? [];
  queues.delete(docId);
  for (const action of queued) {
    void action();
  }
}

export function markDocSaveFailed(docId: string): void {
  if (!docId) {
    return;
  }
  states.set(docId, "failed");
  queues.delete(docId);
}

/**
 * Run `action` now if the doc is saved. Queue it while the save is pending.
 * Return false when the save already failed.
 */
export function runWhenDocSaved(docId: string, action: QueuedAction): boolean {
  if (!docId) {
    return false;
  }
  const state = states.get(docId);
  if (state === "failed") {
    return false;
  }
  if (state === "pending") {
    const queued = queues.get(docId) ?? [];
    queued.push(action);
    queues.set(docId, queued);
    return true;
  }
  void action();
  return true;
}
