/**
 * Performance-doc logging for retrieval tool calls.
 * Logging only. Does not change tool execution or model behavior.
 * Stores no free text. A tool query is stored as queryLength only.
 * sourceId is stored only when it exactly matches an id in the current source set.
 * Saved sessions store chatLogDocIdHash (SHA-256 hex of the chat log document id).
 * Temporary sessions omit chatLogDocIdHash and have no conversation link.
 */

import { createHash } from "crypto";

export const MAX_RETRIEVAL_TOOL_CALL_LOGS = 5;
export const MAX_FIRST_RETRIEVAL_SOURCE_IDS = 20;
export const MAX_ADDED_DOC_IDS_PER_CALL = 20;

export type RetrievalToolCallLogArgs = {
  queryLength?: number;
  k?: number;
  complete_list?: boolean;
  sourceId?: string;
  numBefore?: number;
  numAfter?: number;
};

export type RetrievalToolCallLog = {
  toolName: string;
  args: RetrievalToolCallLogArgs;
  addedDocIds: string[];
  addedSourceCount: number;
  durationMs: number;
};

export type FirstRetrievalSourceSnapshot = {
  firstRetrievalSourceIds: string[];
  firstRetrievalSourceCount: number;
};

function asFiniteNumber(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isFinite(n)) {
    return undefined;
  }
  return n;
}

function parseCompleteListArg(value: unknown): boolean {
  if (value === true || value === 1) {
    return true;
  }
  if (typeof value === "string" && value.trim().toLowerCase() === "true") {
    return true;
  }
  return false;
}

function toIdSet(knownSourceIds?: Iterable<string> | Set<string> | null): Set<string> {
  if (!knownSourceIds) {
    return new Set();
  }
  return knownSourceIds instanceof Set ? knownSourceIds : new Set(knownSourceIds);
}

export function hashChatLogDocId(docId: string): string {
  return createHash("sha256").update(docId, "utf8").digest("hex");
}

export function extractDocumentIds(
  docs: Array<{ id?: unknown } | null | undefined> | undefined,
  cap = MAX_ADDED_DOC_IDS_PER_CALL
): string[] {
  if (!Array.isArray(docs)) {
    return [];
  }
  const ids: string[] = [];
  for (const doc of docs) {
    if (ids.length >= cap) {
      break;
    }
    if (doc && typeof doc.id === "string" && doc.id.length > 0) {
      ids.push(doc.id);
    }
  }
  return ids;
}

export function sanitizeRetrievalToolCallArgs(
  args: unknown,
  knownSourceIds?: Iterable<string> | Set<string> | null
): RetrievalToolCallLogArgs {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return {};
  }
  const input = args as Record<string, unknown>;
  const sanitized: RetrievalToolCallLogArgs = {};

  if (typeof input.query === "string") {
    sanitized.queryLength = input.query.trim().length;
  }

  const sourceIdRaw =
    typeof input.sourceId === "string" ? input.sourceId : typeof input.source_id === "string" ? input.source_id : "";
  if (sourceIdRaw && toIdSet(knownSourceIds).has(sourceIdRaw)) {
    sanitized.sourceId = sourceIdRaw;
  }

  const k = asFiniteNumber(input.k);
  if (k !== undefined) {
    sanitized.k = k;
  }

  const numBefore = asFiniteNumber(input.numBefore);
  if (numBefore !== undefined) {
    sanitized.numBefore = numBefore;
  }

  const numAfter = asFiniteNumber(input.numAfter);
  if (numAfter !== undefined) {
    sanitized.numAfter = numAfter;
  }

  if ("complete_list" in input) {
    sanitized.complete_list = parseCompleteListArg(input.complete_list);
  }

  return sanitized;
}

export function snapshotFirstRetrievalSources(
  docs: Array<{ id?: unknown } | null | undefined> | undefined
): FirstRetrievalSourceSnapshot {
  const list = Array.isArray(docs) ? docs : [];
  return {
    firstRetrievalSourceIds: extractDocumentIds(list, MAX_FIRST_RETRIEVAL_SOURCE_IDS),
    firstRetrievalSourceCount: list.length,
  };
}

export function buildRetrievalToolCallLog(input: {
  toolName: string;
  args: unknown;
  documents: Array<{ id?: unknown } | null | undefined> | undefined;
  durationMs: number;
  knownSourceIds?: Iterable<string> | Set<string> | null;
}): RetrievalToolCallLog {
  const documents = Array.isArray(input.documents) ? input.documents : [];
  const durationMs = Number.isFinite(input.durationMs) ? Math.max(0, Math.round(input.durationMs)) : 0;
  return {
    toolName: typeof input.toolName === "string" ? input.toolName : "unknown",
    args: sanitizeRetrievalToolCallArgs(input.args, input.knownSourceIds),
    addedDocIds: extractDocumentIds(documents, MAX_ADDED_DOC_IDS_PER_CALL),
    addedSourceCount: documents.length,
    durationMs,
  };
}

export function capRetrievalToolCallLogs(
  calls: RetrievalToolCallLog[] | undefined,
  cap = MAX_RETRIEVAL_TOOL_CALL_LOGS
): RetrievalToolCallLog[] {
  if (!Array.isArray(calls) || calls.length === 0) {
    return [];
  }
  return calls.slice(0, cap);
}

export function appendRetrievalToolCallLog(
  existing: RetrievalToolCallLog[] | undefined,
  entry: RetrievalToolCallLog,
  cap = MAX_RETRIEVAL_TOOL_CALL_LOGS
): RetrievalToolCallLog[] {
  const current = Array.isArray(existing) ? existing : [];
  if (current.length >= cap) {
    return current.slice(0, cap);
  }
  return [...current, entry].slice(0, cap);
}

function pickSafeCallArgs(args: RetrievalToolCallLogArgs | undefined): RetrievalToolCallLogArgs {
  if (!args || typeof args !== "object") {
    return {};
  }
  const safe: RetrievalToolCallLogArgs = {};
  if (typeof args.queryLength === "number" && Number.isFinite(args.queryLength)) {
    safe.queryLength = Math.max(0, Math.round(args.queryLength));
  }
  if (typeof args.k === "number" && Number.isFinite(args.k)) {
    safe.k = args.k;
  }
  if (typeof args.numBefore === "number" && Number.isFinite(args.numBefore)) {
    safe.numBefore = args.numBefore;
  }
  if (typeof args.numAfter === "number" && Number.isFinite(args.numAfter)) {
    safe.numAfter = args.numAfter;
  }
  if (typeof args.complete_list === "boolean") {
    safe.complete_list = args.complete_list;
  }
  if (typeof args.sourceId === "string" && args.sourceId) {
    safe.sourceId = args.sourceId;
  }
  return safe;
}

export type RetrievalPerformanceLogFields = {
  retrievalToolCalls: RetrievalToolCallLog[];
  firstRetrievalSourceIds: string[];
  firstRetrievalSourceCount: number;
  chatLogDocIdHash?: string;
};

export function buildRetrievalPerformanceFields(
  metrics: {
    retrievalToolCalls?: RetrievalToolCallLog[];
    firstRetrievalSourceIds?: string[];
    firstRetrievalSourceCount?: number;
  },
  context: { chatLogDocId?: string; isTemporarySession?: boolean } = {}
): RetrievalPerformanceLogFields {
  const ids = Array.isArray(metrics.firstRetrievalSourceIds)
    ? metrics.firstRetrievalSourceIds.filter((id) => typeof id === "string" && id.length > 0)
    : [];
  const count =
    typeof metrics.firstRetrievalSourceCount === "number" && Number.isFinite(metrics.firstRetrievalSourceCount)
      ? Math.max(0, Math.round(metrics.firstRetrievalSourceCount))
      : ids.length;

  const fields: RetrievalPerformanceLogFields = {
    retrievalToolCalls: capRetrievalToolCallLogs(metrics.retrievalToolCalls).map((call) => ({
      toolName: call.toolName,
      args: pickSafeCallArgs(call.args),
      addedDocIds: Array.isArray(call.addedDocIds) ? call.addedDocIds.slice(0, MAX_ADDED_DOC_IDS_PER_CALL) : [],
      addedSourceCount: Number.isFinite(call.addedSourceCount) ? call.addedSourceCount : 0,
      durationMs: Number.isFinite(call.durationMs) ? call.durationMs : 0,
    })),
    firstRetrievalSourceIds: ids.slice(0, MAX_FIRST_RETRIEVAL_SOURCE_IDS),
    firstRetrievalSourceCount: count,
  };

  if (context.isTemporarySession === true) {
    return fields;
  }
  if (typeof context.chatLogDocId === "string" && context.chatLogDocId) {
    fields.chatLogDocIdHash = hashChatLogDocId(context.chatLogDocId);
  }
  return fields;
}

export function recordFirstRetrievalSourcesSafely(
  timingMetrics: Record<string, unknown> | undefined,
  docs: Array<{ id?: unknown } | null | undefined> | undefined
): void {
  if (!timingMetrics) {
    return;
  }
  try {
    const snapshot = snapshotFirstRetrievalSources(docs);
    timingMetrics.firstRetrievalSourceIds = snapshot.firstRetrievalSourceIds;
    timingMetrics.firstRetrievalSourceCount = snapshot.firstRetrievalSourceCount;
    if (!Array.isArray(timingMetrics.retrievalToolCalls)) {
      timingMetrics.retrievalToolCalls = [];
    }
  } catch (error) {
    console.warn("Failed to record first retrieval sources for performance logging:", error);
  }
}

export function recordRetrievalToolCallSafely(
  timingMetrics: Record<string, unknown> | undefined,
  input: {
    toolName: string;
    args: unknown;
    documents: Array<{ id?: unknown } | null | undefined> | undefined;
    durationMs: number;
    knownSourceIds?: Iterable<string> | Set<string> | null;
  }
): void {
  if (!timingMetrics) {
    return;
  }
  try {
    const entry = buildRetrievalToolCallLog(input);
    const existing = Array.isArray(timingMetrics.retrievalToolCalls)
      ? (timingMetrics.retrievalToolCalls as RetrievalToolCallLog[])
      : [];
    timingMetrics.retrievalToolCalls = appendRetrievalToolCallLog(existing, entry);
  } catch (error) {
    console.warn("Failed to record retrieval tool call for performance logging:", error);
  }
}
