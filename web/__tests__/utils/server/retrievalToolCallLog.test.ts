/** @jest-environment node */

import { createHash } from "crypto";
import {
  appendRetrievalToolCallLog,
  buildRetrievalPerformanceFields,
  buildRetrievalToolCallLog,
  capRetrievalToolCallLogs,
  hashChatLogDocId,
  MAX_ADDED_DOC_IDS_PER_CALL,
  MAX_FIRST_RETRIEVAL_SOURCE_IDS,
  MAX_RETRIEVAL_TOOL_CALL_LOGS,
  recordFirstRetrievalSourcesSafely,
  recordRetrievalToolCallSafely,
  sanitizeRetrievalToolCallArgs,
  snapshotFirstRetrievalSources,
  type RetrievalToolCallLog,
} from "@/utils/server/retrievalToolCallLog";

function sampleCall(overrides: Partial<RetrievalToolCallLog> = {}): RetrievalToolCallLog {
  return {
    toolName: "search_more_sources",
    args: { queryLength: 14, k: 4 },
    addedDocIds: ["chunk-added-1"],
    addedSourceCount: 1,
    durationMs: 412,
    ...overrides,
  };
}

describe("retrieval tool call log helpers", () => {
  it("writes the empty shape for 0 tool calls and hashes a saved-session chat log id", () => {
    const fields = buildRetrievalPerformanceFields(
      {
        retrievalToolCalls: [],
        firstRetrievalSourceIds: ["chunk-1", "chunk-2"],
        firstRetrievalSourceCount: 2,
      },
      { chatLogDocId: "chat-doc-1", isTemporarySession: false }
    );

    expect(fields.retrievalToolCalls).toEqual([]);
    expect(fields.firstRetrievalSourceIds).toEqual(["chunk-1", "chunk-2"]);
    expect(fields.firstRetrievalSourceCount).toBe(2);
    expect(fields.chatLogDocIdHash).toBe(hashChatLogDocId("chat-doc-1"));
    expect(fields.chatLogDocIdHash).toBe(createHash("sha256").update("chat-doc-1", "utf8").digest("hex"));
    expect(fields).not.toHaveProperty("chatLogDocId");
    expect(fields).not.toHaveProperty("convId");
  });

  it("omits the chat log hash and any conversation link for a temporary session", () => {
    const fields = buildRetrievalPerformanceFields(
      {
        retrievalToolCalls: [sampleCall()],
        firstRetrievalSourceIds: ["chunk-1"],
        firstRetrievalSourceCount: 1,
      },
      { chatLogDocId: "chat-doc-temp", isTemporarySession: true }
    );

    expect(fields.chatLogDocIdHash).toBeUndefined();
    expect(fields).not.toHaveProperty("chatLogDocId");
    expect(fields).not.toHaveProperty("convId");
    expect(fields.retrievalToolCalls).toHaveLength(1);
    expect(fields.retrievalToolCalls[0].toolName).toBe("search_more_sources");
  });

  it("writes one retrieval tool call with queryLength and no query text", () => {
    const query = "kirtan stories";
    const entry = buildRetrievalToolCallLog({
      toolName: "search_more_sources",
      args: {
        query,
        k: 4,
        complete_list: true,
        content: "source text must not be stored",
        question: "user question must not be stored",
      },
      documents: [{ id: "chunk-added-1" }, { id: "chunk-added-2" }],
      durationMs: 412.7,
    });

    expect(entry).toEqual({
      toolName: "search_more_sources",
      args: { queryLength: query.length, k: 4, complete_list: true },
      addedDocIds: ["chunk-added-1", "chunk-added-2"],
      addedSourceCount: 2,
      durationMs: 413,
    });
    expect(entry.args).not.toHaveProperty("query");
    expect(JSON.stringify(entry)).not.toContain(query);
    expect(JSON.stringify(entry)).not.toContain("source text must not be stored");
    expect(JSON.stringify(entry)).not.toContain("user question must not be stored");
  });

  it("caps retrievalToolCalls and addedDocIds when counts exceed the caps", () => {
    const extraDocs = Array.from({ length: MAX_ADDED_DOC_IDS_PER_CALL + 5 }, (_, index) => ({
      id: `chunk-added-${index}`,
    }));
    const overCapEntry = buildRetrievalToolCallLog({
      toolName: "search_more_sources",
      args: { query: "q", k: 8 },
      documents: extraDocs,
      durationMs: 10,
    });
    expect(overCapEntry.addedDocIds).toHaveLength(MAX_ADDED_DOC_IDS_PER_CALL);
    expect(overCapEntry.addedSourceCount).toBe(extraDocs.length);

    const calls = Array.from({ length: MAX_RETRIEVAL_TOOL_CALL_LOGS + 3 }, (_, index) =>
      sampleCall({
        args: { queryLength: index },
        addedDocIds: [`chunk-${index}`],
      })
    );
    expect(capRetrievalToolCallLogs(calls)).toHaveLength(MAX_RETRIEVAL_TOOL_CALL_LOGS);

    let accumulated: RetrievalToolCallLog[] = [];
    for (const call of calls) {
      accumulated = appendRetrievalToolCallLog(accumulated, call);
    }
    expect(accumulated).toHaveLength(MAX_RETRIEVAL_TOOL_CALL_LOGS);

    const firstRetrievalDocs = Array.from({ length: MAX_FIRST_RETRIEVAL_SOURCE_IDS + 4 }, (_, index) => ({
      id: `first-${index}`,
    }));
    const snapshot = snapshotFirstRetrievalSources(firstRetrievalDocs);
    expect(snapshot.firstRetrievalSourceIds).toHaveLength(MAX_FIRST_RETRIEVAL_SOURCE_IDS);
    expect(snapshot.firstRetrievalSourceCount).toBe(firstRetrievalDocs.length);

    const fields = buildRetrievalPerformanceFields({
      retrievalToolCalls: [...calls, overCapEntry],
      firstRetrievalSourceIds: firstRetrievalDocs.map((doc) => doc.id),
      firstRetrievalSourceCount: firstRetrievalDocs.length,
    });
    expect(fields.retrievalToolCalls).toHaveLength(MAX_RETRIEVAL_TOOL_CALL_LOGS);
    expect(fields.firstRetrievalSourceIds).toHaveLength(MAX_FIRST_RETRIEVAL_SOURCE_IDS);
  });

  it("keeps sourceId only when it exactly matches an id in the current source set", () => {
    const known = new Set(["chunk-center-1"]);
    const kept = sanitizeRetrievalToolCallArgs(
      { sourceId: "chunk-center-1", numBefore: 1, numAfter: 2, query: "nearby" },
      known
    );
    expect(kept.sourceId).toBe("chunk-center-1");
    expect(kept.queryLength).toBe("nearby".length);
    expect(kept).not.toHaveProperty("query");

    const dropped = sanitizeRetrievalToolCallArgs({ sourceId: "chunk-unknown", numBefore: 1 }, known);
    expect(dropped.sourceId).toBeUndefined();
    expect(dropped.numBefore).toBe(1);
  });

  it("does not fail the caller when retrieval tool call logging throws", () => {
    const timingMetrics: Record<string, unknown> = {};
    Object.defineProperty(timingMetrics, "retrievalToolCalls", {
      configurable: true,
      get() {
        throw new Error("log failed");
      },
      set() {
        throw new Error("log failed");
      },
    });

    expect(() =>
      recordRetrievalToolCallSafely(timingMetrics, {
        toolName: "search_more_sources",
        args: { query: "kirtan stories" },
        documents: [{ id: "chunk-added-1" }],
        durationMs: 12,
      })
    ).not.toThrow();
    expect(console.warn).toHaveBeenCalled();
  });

  it("does not fail the caller when first-retrieval snapshot logging throws", () => {
    const timingMetrics: Record<string, unknown> = {};
    Object.defineProperty(timingMetrics, "firstRetrievalSourceIds", {
      configurable: true,
      get() {
        throw new Error("snapshot failed");
      },
      set() {
        throw new Error("snapshot failed");
      },
    });

    expect(() => recordFirstRetrievalSourcesSafely(timingMetrics, [{ id: "chunk-1" }])).not.toThrow();
    expect(console.warn).toHaveBeenCalled();
  });

  it("stores first-retrieval count when source ids are missing", () => {
    const snapshot = snapshotFirstRetrievalSources([{ id: undefined }, { pageContent: "text" } as { id?: unknown }]);
    expect(snapshot.firstRetrievalSourceIds).toEqual([]);
    expect(snapshot.firstRetrievalSourceCount).toBe(2);

    const fields = buildRetrievalPerformanceFields({
      firstRetrievalSourceIds: snapshot.firstRetrievalSourceIds,
      firstRetrievalSourceCount: snapshot.firstRetrievalSourceCount,
    });
    expect(fields.firstRetrievalSourceIds).toEqual([]);
    expect(fields.firstRetrievalSourceCount).toBe(2);
    expect(fields.chatLogDocIdHash).toBeUndefined();
    expect(fields).not.toHaveProperty("convId");
  });
});
