/** @jest-environment node */

import {
  appendRetrievalToolCallLog,
  buildRetrievalPerformanceFields,
  buildRetrievalToolCallLog,
  capRetrievalToolCallLogs,
  MAX_RETRIEVAL_TOOL_CALL_LOGS,
  MAX_RETRIEVAL_TOOL_QUERY_LOG_LENGTH,
  recordFirstRetrievalSourcesSafely,
  recordRetrievalToolCallSafely,
  sanitizeRetrievalToolCallArgs,
  snapshotFirstRetrievalSources,
  trimToolQuery,
  type RetrievalToolCallLog,
} from "@/utils/server/retrievalToolCallLog";

function sampleCall(overrides: Partial<RetrievalToolCallLog> = {}): RetrievalToolCallLog {
  return {
    toolName: "search_more_sources",
    args: { query: "kirtan stories", k: 4 },
    addedDocIds: ["chunk-added-1"],
    addedSourceCount: 1,
    durationMs: 412,
    ...overrides,
  };
}

describe("retrieval tool call log helpers", () => {
  it("writes the empty shape for 0 tool calls", () => {
    const fields = buildRetrievalPerformanceFields(
      {
        retrievalToolCalls: [],
        firstRetrievalSourceIds: ["chunk-1", "chunk-2"],
        firstRetrievalSourceCount: 2,
      },
      { chatLogDocId: "chat-doc-1", convId: "conv-1" }
    );

    expect(fields).toEqual({
      retrievalToolCalls: [],
      firstRetrievalSourceIds: ["chunk-1", "chunk-2"],
      firstRetrievalSourceCount: 2,
      chatLogDocId: "chat-doc-1",
      convId: "conv-1",
    });
  });

  it("writes one retrieval tool call with the expected shape", () => {
    const entry = buildRetrievalToolCallLog({
      toolName: "search_more_sources",
      args: {
        query: "kirtan stories",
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
      args: { query: "kirtan stories", k: 4, complete_list: true },
      addedDocIds: ["chunk-added-1", "chunk-added-2"],
      addedSourceCount: 2,
      durationMs: 413,
    });
    expect(entry).not.toHaveProperty("question");
    expect(JSON.stringify(entry)).not.toContain("source text must not be stored");
    expect(JSON.stringify(entry)).not.toContain("user question must not be stored");

    const fields = buildRetrievalPerformanceFields({
      retrievalToolCalls: [entry],
      firstRetrievalSourceIds: ["chunk-1"],
      firstRetrievalSourceCount: 1,
    });
    expect(fields.retrievalToolCalls).toHaveLength(1);
    expect(fields.retrievalToolCalls[0]).toEqual(entry);
  });

  it("caps the array when there are more calls than the cap", () => {
    const calls = Array.from({ length: MAX_RETRIEVAL_TOOL_CALL_LOGS + 3 }, (_, index) =>
      sampleCall({
        args: { query: `query-${index}` },
        addedDocIds: [`chunk-${index}`],
      })
    );

    const capped = capRetrievalToolCallLogs(calls);
    expect(capped).toHaveLength(MAX_RETRIEVAL_TOOL_CALL_LOGS);
    expect(capped[0].args.query).toBe("query-0");
    expect(capped[MAX_RETRIEVAL_TOOL_CALL_LOGS - 1].args.query).toBe(`query-${MAX_RETRIEVAL_TOOL_CALL_LOGS - 1}`);

    let accumulated: RetrievalToolCallLog[] = [];
    for (const call of calls) {
      accumulated = appendRetrievalToolCallLog(accumulated, call);
    }
    expect(accumulated).toHaveLength(MAX_RETRIEVAL_TOOL_CALL_LOGS);

    const fields = buildRetrievalPerformanceFields({
      retrievalToolCalls: calls,
      firstRetrievalSourceCount: 0,
    });
    expect(fields.retrievalToolCalls).toHaveLength(MAX_RETRIEVAL_TOOL_CALL_LOGS);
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

  it("trims the model-written query and keeps only known arguments", () => {
    const longQuery = `q${"x".repeat(MAX_RETRIEVAL_TOOL_QUERY_LOG_LENGTH + 40)}`;
    const args = sanitizeRetrievalToolCallArgs({
      query: longQuery,
      k: 8,
      sourceId: "chunk-center-1",
      numBefore: 1,
      numAfter: 2,
      complete_list: "true",
      pageContent: "never store source text",
      documents: [{ content: "never store source text" }],
    });

    expect(args.query).toHaveLength(MAX_RETRIEVAL_TOOL_QUERY_LOG_LENGTH);
    expect(args.query).toBe(trimToolQuery(longQuery));
    expect(args).toEqual({
      query: args.query,
      k: 8,
      sourceId: "chunk-center-1",
      numBefore: 1,
      numAfter: 2,
      complete_list: true,
    });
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
    expect(fields.chatLogDocId).toBeUndefined();
    expect(fields.convId).toBeUndefined();
  });
});
