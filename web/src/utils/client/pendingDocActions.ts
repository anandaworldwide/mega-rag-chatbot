/**
 * Queue id actions until the chat stream confirms the Firestore save.
 * A failed save cancels the queue. Stream end without a result flushes.
 * Only the last queued action per docId runs.
 */

export type DocSaveState = "pending" | "saved" | "failed";

type QueuedAction = () => void | Promise<void>;

const states = new Map<string, DocSaveState>();
const lastActionByDoc = new Map<string, QueuedAction>();
const pendingDocByConv = new Map<string, string>();

export function resetPendingDocActionsForTests(): void {
  states.clear();
  lastActionByDoc.clear();
  pendingDocByConv.clear();
}

export function getDocSaveState(docId: string): DocSaveState | undefined {
  return states.get(docId);
}

export function getPendingDocIdForConv(convId: string): string | undefined {
  return pendingDocByConv.get(convId);
}

function unbindConv(docId: string): void {
  for (const [convId, pendingId] of pendingDocByConv) {
    if (pendingId === docId) {
      pendingDocByConv.delete(convId);
    }
  }
}

export function noteAllocatedDocId(docId: string, convId?: string): void {
  if (!docId) {
    return;
  }
  const current = states.get(docId);
  if (current === "saved" || current === "failed") {
    return;
  }
  states.set(docId, "pending");
  if (convId) {
    pendingDocByConv.set(convId, docId);
  }
}

export function bindPendingDocConv(docId: string, convId: string): void {
  if (!docId || !convId) {
    return;
  }
  if (states.get(docId) === "pending") {
    pendingDocByConv.set(convId, docId);
  }
}

export function markDocSaved(docId: string): void {
  if (!docId) {
    return;
  }
  states.set(docId, "saved");
  const action = lastActionByDoc.get(docId);
  lastActionByDoc.delete(docId);
  unbindConv(docId);
  if (action) {
    void action();
  }
}

export function markDocSaveFailed(docId: string): void {
  if (!docId) {
    return;
  }
  states.set(docId, "failed");
  lastActionByDoc.delete(docId);
  unbindConv(docId);
}

/**
 * Run the last queued action and clear pending so later clicks hit the server.
 * Use this when the stream ends without saved or saveFailed.
 */
export function flushPendingDoc(docId: string): void {
  if (!docId) {
    return;
  }
  if (states.get(docId) !== "pending") {
    return;
  }
  const action = lastActionByDoc.get(docId);
  lastActionByDoc.delete(docId);
  states.delete(docId);
  unbindConv(docId);
  if (action) {
    void action();
  }
}

/**
 * Run `action` now if the doc is saved. Queue it (last intent only) while pending.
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
    lastActionByDoc.set(docId, action);
    return true;
  }
  void action();
  return true;
}

export function runWhenConvSaved(convId: string, action: QueuedAction): boolean {
  if (!convId) {
    void action();
    return true;
  }
  const docId = pendingDocByConv.get(convId);
  if (docId) {
    return runWhenDocSaved(docId, action);
  }
  void action();
  return true;
}
