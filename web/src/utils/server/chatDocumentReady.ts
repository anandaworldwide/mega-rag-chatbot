/**
 * Re-read a missing chat document a few times before returning not-found.
 * Covers the short window after the stream sends a pre-allocated id
 * and before the Firestore write is visible.
 */

export const CHAT_DOCUMENT_READY_BACKOFF_MS = [250, 750, 2000, 2000] as const;

let delaysOverride: readonly number[] | null = null;

export function setChatDocumentReadyDelaysForTests(delays: readonly number[] | null): void {
  delaysOverride = delays;
}

function extraDelays(): readonly number[] {
  if (delaysOverride) {
    return delaysOverride;
  }
  if (process.env.JEST_WORKER_ID) {
    return [0, 0, 0, 0];
  }
  return CHAT_DOCUMENT_READY_BACKOFF_MS;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function chatSnapshotExists(
  snapshot: { exists?: boolean; data?: () => { deleted?: boolean } | undefined } | null | undefined
): boolean {
  if (!snapshot?.exists) {
    return false;
  }
  return snapshot.data?.()?.deleted !== true;
}

export function chatQueryHasDocs(snapshot: { empty?: boolean; docs?: unknown[] } | null | undefined): boolean {
  if (!snapshot) {
    return false;
  }
  if (typeof snapshot.empty === "boolean") {
    return !snapshot.empty;
  }
  return Array.isArray(snapshot.docs) && snapshot.docs.length > 0;
}

/**
 * Call `load` until `isReady` is true or the backoff window ends (~5 s).
 */
export async function waitForChatDocument<T>(
  load: () => Promise<T>,
  isReady: (value: NoInfer<T>) => boolean
): Promise<T> {
  let value = await load();
  if (isReady(value)) {
    return value;
  }
  for (const delayMs of extraDelays()) {
    if (delayMs > 0) {
      await sleep(delayMs);
    }
    value = await load();
    if (isReady(value)) {
      return value;
    }
  }
  return value;
}
