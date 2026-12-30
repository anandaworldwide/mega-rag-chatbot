/** @jest-environment node */

import * as fbadmin from "firebase-admin"
import { ModelPerformanceAggregator, ModelPerformanceTracker } from "@/utils/server/modelPerformanceUtils"
import { hashChatLogDocId, MAX_RETRIEVAL_TOOL_CALL_LOGS } from "@/utils/server/retrievalToolCallLog"

const firestoreFn = fbadmin.firestore as unknown as { FieldValue?: { serverTimestamp: () => string } }
if (!firestoreFn.FieldValue) {
  firestoreFn.FieldValue = { serverTimestamp: () => "SERVER_TIMESTAMP" }
}

describe("ModelPerformanceAggregator", () => {
  it("aggregates model performance stats per model", () => {
    const aggregator = new ModelPerformanceAggregator()

    aggregator.addRecord({
      model: "gpt-4o",
      status: "success",
      tokensPerSecond: 50,
      totalTokens: 200,
      timings: {
        ttfb: 1000,
        answerStreaming: 3000,
        totalSessionTime: 4000,
      },
    })

    aggregator.addRecord({
      model: "gpt-4o",
      status: "success",
      tokensPerSecond: 70,
      totalTokens: 300,
      timings: {
        ttfb: 3000,
        answerStreaming: 5000,
        totalSessionTime: 7000,
      },
    })

    aggregator.addRecord({
      model: "gpt-4.1",
      status: "success",
      tokensPerSecond: 40,
      totalTokens: 100,
      timings: {
        ttfb: 1500,
        answerStreaming: 2500,
        totalSessionTime: 3500,
      },
    })

    const summaries = aggregator.buildSummary()
    const gpt4o = summaries.find((summary) => summary.model === "gpt-4o")
    const totals = aggregator.getTotals()

    expect(gpt4o?.count).toBe(2)
    expect(gpt4o?.metrics.ttfbMs.mean).toBeCloseTo(2000, 5)
    expect(gpt4o?.metrics.ttfbMs.stdDev).toBeCloseTo(1000, 5)
    expect(gpt4o?.metrics.tokensPerSecond.mean).toBeCloseTo(60, 5)
    expect(gpt4o?.metrics.tokensPerSecond.stdDev).toBeCloseTo(10, 5)
    expect(totals.totalRecords).toBe(3)
  })

  it("includes TTFB split fields in timing breakdown", () => {
    const tracker = new ModelPerformanceTracker()
    const timings = tracker.buildTimingBreakdown({
      startTime: 1000,
      firstByteTime: 2500,
      chainExecutionStart: 1100,
      firstTokenGenerated: 2400,
      answerModelWaitMs: 1200,
      systemPromptTokens: 100,
      cachedTokens: 50,
      toolRounds: 2,
    })
    expect(timings.answerModelWaitMs).toBe(1200)
    expect(timings.systemPromptTokens).toBe(100)
    expect(timings.cachedTokens).toBe(50)
    expect(timings.toolRounds).toBe(2)
    expect(timings.tokenDelivery).toBe(100)
  })

  it("does not report negative tokenDeliveryMs when firstTokenGenerated is after firstByteTime", () => {
    const tracker = new ModelPerformanceTracker()
    const timings = tracker.buildTimingBreakdown({
      startTime: 1000,
      firstByteTime: 2500,
      firstTokenGenerated: 2800,
    })
    expect(timings.tokenDelivery).toBe(0)
  })

  it("writes retrieval tool call fields on the performance record for 0, 1, and over-cap calls", () => {
    const tracker = new ModelPerformanceTracker()
    const savedContext = {
      modelName: "gpt-4o",
      siteId: "default",
      collection: "whole_library",
      sourceCount: 4,
      requestType: "chat" as const,
      status: "success" as const,
      totalTokens: 10,
      tokensPerSecond: 5,
      chatLogDocId: "chat-doc-9",
      isTemporarySession: false,
    }

    const zero = tracker.buildRecord(
      {
        startTime: 1000,
        retrievalToolCalls: [],
        firstRetrievalSourceIds: ["chunk-1"],
        firstRetrievalSourceCount: 1,
      },
      savedContext
    )
    expect(zero.retrievalToolCalls).toEqual([])
    expect(zero.firstRetrievalSourceIds).toEqual(["chunk-1"])
    expect(zero.firstRetrievalSourceCount).toBe(1)
    expect(zero.chatLogDocIdHash).toBe(hashChatLogDocId("chat-doc-9"))
    expect(zero).not.toHaveProperty("chatLogDocId")
    expect(zero).not.toHaveProperty("convId")

    const oneCall = {
      toolName: "get_adjacent_chunks",
      args: { sourceId: "chunk-1", numBefore: 1, numAfter: 1 },
      addedDocIds: ["chunk-2"],
      addedSourceCount: 1,
      durationMs: 88,
    }
    const one = tracker.buildRecord(
      {
        startTime: 1000,
        retrievalToolCalls: [oneCall],
        firstRetrievalSourceIds: ["chunk-1"],
        firstRetrievalSourceCount: 1,
      },
      savedContext
    )
    expect(one.retrievalToolCalls).toEqual([oneCall])
    expect(one.retrievalToolCalls?.[0].args).not.toHaveProperty("query")

    const temp = tracker.buildRecord(
      {
        startTime: 1000,
        retrievalToolCalls: [oneCall],
        firstRetrievalSourceCount: 1,
      },
      { ...savedContext, isTemporarySession: true, chatLogDocId: "chat-doc-temp" }
    )
    expect(temp.chatLogDocIdHash).toBeUndefined()
    expect(temp).not.toHaveProperty("convId")
    expect(temp.retrievalToolCalls).toHaveLength(1)

    const many = Array.from({ length: MAX_RETRIEVAL_TOOL_CALL_LOGS + 2 }, (_, index) => ({
      toolName: "search_more_sources",
      args: { queryLength: index, k: 4 },
      addedDocIds: [`chunk-added-${index}`],
      addedSourceCount: 1,
      durationMs: 10 + index,
    }))
    const capped = tracker.buildRecord(
      {
        startTime: 1000,
        retrievalToolCalls: many,
        firstRetrievalSourceCount: 0,
      },
      savedContext
    )
    expect(capped.retrievalToolCalls).toHaveLength(MAX_RETRIEVAL_TOOL_CALL_LOGS)
    expect(capped.retrievalToolCalls?.[0].args.queryLength).toBe(0)
    expect(capped.retrievalToolCalls?.[0].args).not.toHaveProperty("query")
  })

  it("still returns a performance record when retrieval log attachment throws", () => {
    const tracker = new ModelPerformanceTracker()
    const metrics = {
      startTime: 1000,
      get retrievalToolCalls(): never {
        throw new Error("attach failed")
      },
    }

    const record = tracker.buildRecord(metrics, {
      modelName: "gpt-4o",
      siteId: "default",
      collection: "whole_library",
      sourceCount: 4,
      requestType: "chat",
      status: "success",
      totalTokens: 10,
      tokensPerSecond: 5,
    })

    expect(record.model).toBe("gpt-4o")
    expect(record.timings.toolRounds).toBe(0)
    expect(record.retrievalToolCalls).toBeUndefined()
    expect(console.warn).toHaveBeenCalled()
  })

  it("copies deploymentEnv, experimentTag, and testMetrics onto the record", () => {
    const tracker = new ModelPerformanceTracker()
    const testMetrics = {
      arm: "B" as const,
      testRunId: "run-1",
      requestedModel: "grok-4.5",
      returnedModel: "grok-4.5",
      requestedServiceTier: "priority" as const,
      returnedServiceTier: "priority",
      reasoningEffort: "low" as const,
      ttfbMs: 1,
      modelWaitMs: 1,
      totalMs: 2,
      toolRounds: 0,
      retrievalToolCalls: 0,
      inputTokens: 10,
      cachedTokens: 0,
      outputTokens: 4,
      reasoningTokens: 0,
      costUsd: 0.001,
      hedgeFired: false,
      hedgeWinner: "primary" as const,
      rephrased: false,
      pineconeSetupMs: 0,
      vectorStoreSetupMs: 0,
      chainExecutionMs: 0,
      llmThinkTimeMs: 0,
      tokenDeliveryMs: 0,
      answerStreamingMs: 0,
      retrievalMs: 0,
      retrievalToolMs: 0,
      geoIntentMs: 0,
      promptLoadMs: 0,
      rephraseMs: 0,
      suggestionsGenerationMs: 0,
      documentSaveMs: 0,
      totalSessionMs: 2,
      calls: [],
    }
    const record = tracker.buildRecord(
      { startTime: 1 },
      {
        modelName: "grok-4.5",
        siteId: "ananda",
        collection: "auto",
        sourceCount: 4,
        requestType: "chat",
        status: "success",
        totalTokens: 4,
        tokensPerSecond: 1,
        deploymentEnv: "preview",
        experimentTag: "model-arms-dec30:B:run-1",
        testMetrics,
      }
    )
    expect(record.deploymentEnv).toBe("preview")
    expect(record.experimentTag).toBe("model-arms-dec30:B:run-1")
    expect(record.testMetrics).toEqual(testMetrics)
  })
})
