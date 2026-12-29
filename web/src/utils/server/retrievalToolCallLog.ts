/**
 * Performance-doc logging for retrieval tool calls.
 * Logging only. Does not change tool execution or model behavior.
 * Never stores user question text or retrieved source text.
 */

export const MAX_RETRIEVAL_TOOL_CALL_LOGS = 5;
export const MAX_RETRIEVAL_TOOL_QUERY_LOG_LENGTH = 300;
export const MAX_FIRST_RETRIEVAL_SOURCE_IDS = 20;

export type RetrievalToolCallLogArgs = {
  query?: string;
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

export function trimToolQuery(query: string, maxLength = MAX_RETRIEVAL_TOOL_QUERY_LOG_LENGTH): string {
  const trimmed = query.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  return trimmed.slice(0, maxLength);
}

export function extractDocumentIds(docs: Array<{ id?: unknown } | null | undefined> | undefined): string[] {
  if (!Array.isArray(docs)) {
    return [];
  }
  const ids: string[] = [];
  for (const doc of docs) {
    if (doc && typeof doc.id === "string" && doc.id.length > 0) {
      ids.push(doc.id);
    }
  }
  return ids;
}

export function sanitizeRetrievalToolCallArgs(args: unknown): RetrievalToolCallLogArgs {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return {};
  }
  const input = args as Record<string, unknown>;
  const sanitized: RetrievalToolCallLogArgs = {};

  if (typeof input.query === "string") {
    const query = trimToolQuery(input.query);
    if (query) {
      sanitized.query = query;
    }
  }

  const sourceIdRaw =
    typeof input.sourceId === "string" ? input.sourceId : typeof input.source_id === "string" ? input.source_id : "";
  if (sourceIdRaw) {
    const sourceId = trimToolQuery(sourceIdRaw);
    if (sourceId) {
      sanitized.sourceId = sourceId;
    }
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
    firstRetrievalSourceIds: extractDocumentIds(list).slice(0, MAX_FIRST_RETRIEVAL_SOURCE_IDS),
    firstRetrievalSourceCount: list.length,
  };
}

export function buildRetrievalToolCallLog(input: {
  toolName: string;
  args: unknown;
  documents: Array<{ id?: unknown } | null | undefined> | undefined;
  durationMs: number;
}): RetrievalToolCallLog {
  const documents = Array.isArray(input.documents) ? input.documents : [];
  const durationMs = Number.isFinite(input.durationMs) ? Math.max(0, Math.round(input.durationMs)) : 0;
  return {
    toolName: typeof input.toolName === "string" ? input.toolName : "unknown",
    args: sanitizeRetrievalToolCallArgs(input.args),
    addedDocIds: extractDocumentIds(documents),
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

export type RetrievalPerformanceLogFields = {
  retrievalToolCalls: RetrievalToolCallLog[];
  firstRetrievalSourceIds: string[];
  firstRetrievalSourceCount: number;
  chatLogDocId?: string;
  convId?: string;
};

export function buildRetrievalPerformanceFields(
  metrics: {
    retrievalToolCalls?: RetrievalToolCallLog[];
    firstRetrievalSourceIds?: string[];
    firstRetrievalSourceCount?: number;
  },
  context: { chatLogDocId?: string; convId?: string } = {}
): RetrievalPerformanceLogFields {
  const ids = Array.isArray(metrics.firstRetrievalSourceIds)
    ? metrics.firstRetrievalSourceIds.filter((id) => typeof id === "string" && id.length > 0)
    : [];
  const count =
    typeof metrics.firstRetrievalSourceCount === "number" && Number.isFinite(metrics.firstRetrievalSourceCount)
      ? Math.max(0, Math.round(metrics.firstRetrievalSourceCount))
      : ids.length;

  const fields: RetrievalPerformanceLogFields = {
    retrievalToolCalls: capRetrievalToolCallLogs(metrics.retrievalToolCalls),
    firstRetrievalSourceIds: ids.slice(0, MAX_FIRST_RETRIEVAL_SOURCE_IDS),
    firstRetrievalSourceCount: count,
  };
  if (typeof context.chatLogDocId === "string" && context.chatLogDocId) {
    fields.chatLogDocId = context.chatLogDocId;
  }
  if (typeof context.convId === "string" && context.convId) {
    fields.convId = context.convId;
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
