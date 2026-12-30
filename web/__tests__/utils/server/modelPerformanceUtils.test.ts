/** @jest-environment node */

import * as fbadmin from "firebase-admin";
import {
  getExperimentTag,
  ModelPerformanceAggregator,
  ModelPerformanceTracker,
  shouldExcludeFromProductionDigest,
  type ModelPerformanceRecordData,
} from "@/utils/server/modelPerformanceUtils";
import { getDeploymentEnv, LOCAL_DEPLOYMENT_ENV } from "@/utils/env";
import { hashChatLogDocId, MAX_RETRIEVAL_TOOL_CALL_LOGS } from "@/utils/server/retrievalToolCallLog";

function perfRecord(overrides: ModelPerformanceRecordData = {}): ModelPerformanceRecordData {
  const { timings, ...rest } = overrides;
  return {
    model: "gpt-4o",
    status: "success",
    tokensPerSecond: 50,
    totalTokens: 200,
    ...rest,
    timings: {
      ttfb: 1000,
      answerStreaming: 3000,
      totalSessionTime: 4000,
      ...timings,
    },
  };
}

const firestoreFn = fbadmin.firestore as unknown as { FieldValue?: { serverTimestamp: () => string } };
if (!firestoreFn.FieldValue) {
  firestoreFn.FieldValue = { serverTimestamp: () => "SERVER_TIMESTAMP" };
}

describe("ModelPerformanceAggregator", () => {
  it("returns zero totals and stats for empty input", () => {
    const aggregator = new ModelPerformanceAggregator();
    const totals = aggregator.getTotals();
    const overall = aggregator.getOverallTtfb();

    expect(totals).toEqual({ totalRecords: 0, errorRecords: 0, excludedRecords: 0 });
    expect(aggregator.buildSummary()).toEqual([]);
    expect(overall).toEqual({ mean: 0, stdDev: 0, count: 0, median: 0, p90: 0, stalledCount: 0 });
  });

  it("keeps untagged and production records and drops preview and experimentTag records", () => {
    expect(shouldExcludeFromProductionDigest(perfRecord())).toBe(false);
    expect(shouldExcludeFromProductionDigest(perfRecord({ deploymentEnv: "production" }))).toBe(false);
    expect(shouldExcludeFromProductionDigest(perfRecord({ deploymentEnv: "preview" }))).toBe(true);
    expect(shouldExcludeFromProductionDigest(perfRecord({ deploymentEnv: "local" }))).toBe(true);
    expect(shouldExcludeFromProductionDigest(perfRecord({ experimentTag: "load-test" }))).toBe(true);
    expect(shouldExcludeFromProductionDigest(perfRecord({ deploymentEnv: "production", experimentTag: "eval" }))).toBe(
      true
    );
    expect(shouldExcludeFromProductionDigest(perfRecord({ experimentTag: "  " }))).toBe(false);

    const aggregator = new ModelPerformanceAggregator();
    aggregator.addRecord(perfRecord());
    aggregator.addRecord(perfRecord({ deploymentEnv: "production", timings: { ttfb: 2000 } }));
    aggregator.addRecord(perfRecord({ deploymentEnv: "preview", timings: { ttfb: 9000 } }));
    aggregator.addRecord(perfRecord({ experimentTag: "load-test", timings: { ttfb: 8000 } }));

    const totals = aggregator.getTotals();
    expect(totals.totalRecords).toBe(2);
    expect(totals.excludedRecords).toBe(2);
    expect(aggregator.getOverallTtfb().mean).toBeCloseTo(1500, 5);
  });

  it("reports median, p90, and stalled TTFB overall and per model", () => {
    const aggregator = new ModelPerformanceAggregator();
    aggregator.addRecord(perfRecord({ timings: { ttfb: 1000 } }));
    aggregator.addRecord(perfRecord({ timings: { ttfb: 2000 } }));
    aggregator.addRecord(perfRecord({ timings: { ttfb: 3000 } }));
    aggregator.addRecord(perfRecord({ model: "gpt-4.1", timings: { ttfb: 20000 } }));
    aggregator.addRecord(perfRecord({ model: "gpt-4.1", timings: { ttfb: 40000 } }));

    const overall = aggregator.getOverallTtfb();
    expect(overall.count).toBe(5);
    expect(overall.mean).toBeCloseTo(13200, 5);
    expect(overall.median).toBe(3000);
    expect(overall.p90).toBeCloseTo(32000, 5);
    expect(overall.stalledCount).toBe(2);

    const summaries = aggregator.buildSummary();
    const gpt4o = summaries.find((summary) => summary.model === "gpt-4o");
    const gpt41 = summaries.find((summary) => summary.model === "gpt-4.1");
    expect(gpt4o?.metrics.ttfbMs.median).toBe(2000);
    expect(gpt4o?.metrics.ttfbMs.stalledCount).toBe(0);
    expect(gpt41?.metrics.ttfbMs.median).toBe(30000);
    expect(gpt41?.stalledCount).toBe(2);
    expect(gpt41?.metrics.ttfbMs.p90).toBeCloseTo(38000, 5);
  });

  it("aggregates model performance stats per model", () => {
    const aggregator = new ModelPerformanceAggregator();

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
    });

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
    });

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
    });

    const summaries = aggregator.buildSummary();
    const gpt4o = summaries.find((summary) => summary.model === "gpt-4o");
    const totals = aggregator.getTotals();

    expect(gpt4o?.count).toBe(2);
    expect(gpt4o?.metrics.ttfbMs.mean).toBeCloseTo(2000, 5);
    expect(gpt4o?.metrics.ttfbMs.stdDev).toBeCloseTo(1000, 5);
    expect(gpt4o?.metrics.tokensPerSecond.mean).toBeCloseTo(60, 5);
    expect(gpt4o?.metrics.tokensPerSecond.stdDev).toBeCloseTo(10, 5);
    expect(totals.totalRecords).toBe(3);
  });

  it("includes TTFB split fields in timing breakdown", () => {
    const tracker = new ModelPerformanceTracker();
    const timings = tracker.buildTimingBreakdown({
      startTime: 1000,
      firstByteTime: 2500,
      chainExecutionStart: 1100,
      firstTokenGenerated: 2400,
      answerModelWaitMs: 1200,
      systemPromptTokens: 100,
      cachedTokens: 50,
      toolRounds: 2,
    });
    expect(timings.answerModelWaitMs).toBe(1200);
    expect(timings.systemPromptTokens).toBe(100);
    expect(timings.cachedTokens).toBe(50);
    expect(timings.toolRounds).toBe(2);
    expect(timings.tokenDelivery).toBe(100);
  });

  it("does not report negative tokenDeliveryMs when firstTokenGenerated is after firstByteTime", () => {
    const tracker = new ModelPerformanceTracker();
    const timings = tracker.buildTimingBreakdown({
      startTime: 1000,
      firstByteTime: 2500,
      firstTokenGenerated: 2800,
    });
    expect(timings.tokenDelivery).toBe(0);
  });

  it("writes retrieval tool call fields on the performance record for 0, 1, and over-cap calls", () => {
    const tracker = new ModelPerformanceTracker();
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
    };

    const zero = tracker.buildRecord(
      {
        startTime: 1000,
        retrievalToolCalls: [],
        firstRetrievalSourceIds: ["chunk-1"],
        firstRetrievalSourceCount: 1,
      },
      savedContext
    );
    expect(zero.retrievalToolCalls).toEqual([]);
    expect(zero.firstRetrievalSourceIds).toEqual(["chunk-1"]);
    expect(zero.firstRetrievalSourceCount).toBe(1);
    expect(zero.chatLogDocIdHash).toBe(hashChatLogDocId("chat-doc-9"));
    expect(zero).not.toHaveProperty("chatLogDocId");
    expect(zero).not.toHaveProperty("convId");

    const oneCall = {
      toolName: "get_adjacent_chunks",
      args: { sourceId: "chunk-1", numBefore: 1, numAfter: 1 },
      addedDocIds: ["chunk-2"],
      addedSourceCount: 1,
      durationMs: 88,
    };
    const one = tracker.buildRecord(
      {
        startTime: 1000,
        retrievalToolCalls: [oneCall],
        firstRetrievalSourceIds: ["chunk-1"],
        firstRetrievalSourceCount: 1,
      },
      savedContext
    );
    expect(one.retrievalToolCalls).toEqual([oneCall]);
    expect(one.retrievalToolCalls?.[0].args).not.toHaveProperty("query");

    const temp = tracker.buildRecord(
      {
        startTime: 1000,
        retrievalToolCalls: [oneCall],
        firstRetrievalSourceCount: 1,
      },
      { ...savedContext, isTemporarySession: true, chatLogDocId: "chat-doc-temp" }
    );
    expect(temp.chatLogDocIdHash).toBeUndefined();
    expect(temp).not.toHaveProperty("convId");
    expect(temp.retrievalToolCalls).toHaveLength(1);

    const many = Array.from({ length: MAX_RETRIEVAL_TOOL_CALL_LOGS + 2 }, (_, index) => ({
      toolName: "search_more_sources",
      args: { queryLength: index, k: 4 },
      addedDocIds: [`chunk-added-${index}`],
      addedSourceCount: 1,
      durationMs: 10 + index,
    }));
    const capped = tracker.buildRecord(
      {
        startTime: 1000,
        retrievalToolCalls: many,
        firstRetrievalSourceCount: 0,
      },
      savedContext
    );
    expect(capped.retrievalToolCalls).toHaveLength(MAX_RETRIEVAL_TOOL_CALL_LOGS);
    expect(capped.retrievalToolCalls?.[0].args.queryLength).toBe(0);
    expect(capped.retrievalToolCalls?.[0].args).not.toHaveProperty("query");
  });

  it("still returns a performance record when retrieval log attachment throws", () => {
    const tracker = new ModelPerformanceTracker();
    const metrics = {
      startTime: 1000,
      get retrievalToolCalls(): never {
        throw new Error("attach failed");
      },
    };

    const record = tracker.buildRecord(metrics, {
      modelName: "gpt-4o",
      siteId: "default",
      collection: "whole_library",
      sourceCount: 4,
      requestType: "chat",
      status: "success",
      totalTokens: 10,
      tokensPerSecond: 5,
    });

    expect(record.model).toBe("gpt-4o");
    expect(record.timings.toolRounds).toBe(0);
    expect(record.retrievalToolCalls).toBeUndefined();
    expect(console.warn).toHaveBeenCalled();
  });

  it("stamps deploymentEnv from VERCEL_ENV and experimentTag from the server env only", () => {
    const originalVercelEnv = process.env.VERCEL_ENV;
    const originalTag = process.env.MODEL_PERFORMANCE_EXPERIMENT_TAG;
    const tracker = new ModelPerformanceTracker();
    const context = {
      modelName: "gpt-4o",
      siteId: "default",
      collection: "whole_library",
      sourceCount: 4,
      requestType: "chat" as const,
      status: "success" as const,
      totalTokens: 10,
      tokensPerSecond: 5,
    };

    try {
      delete process.env.VERCEL_ENV;
      delete process.env.MODEL_PERFORMANCE_EXPERIMENT_TAG;
      expect(getDeploymentEnv()).toBe(LOCAL_DEPLOYMENT_ENV);
      expect(getExperimentTag()).toBeUndefined();
      const localRecord = tracker.buildRecord({ startTime: 1000 }, context);
      expect(localRecord.deploymentEnv).toBe("local");
      expect(localRecord).not.toHaveProperty("experimentTag");

      process.env.VERCEL_ENV = "preview";
      const previewRecord = tracker.buildRecord({ startTime: 1000 }, context);
      expect(previewRecord.deploymentEnv).toBe("preview");

      process.env.VERCEL_ENV = "production";
      process.env.MODEL_PERFORMANCE_EXPERIMENT_TAG = " load-test ";
      expect(getExperimentTag()).toBe("load-test");
      const tagged = tracker.buildRecord({ startTime: 1000 }, context);
      expect(tagged.deploymentEnv).toBe("production");
      expect(tagged.experimentTag).toBe("load-test");
    } finally {
      if (originalVercelEnv === undefined) {
        delete process.env.VERCEL_ENV;
      } else {
        process.env.VERCEL_ENV = originalVercelEnv;
      }
      if (originalTag === undefined) {
        delete process.env.MODEL_PERFORMANCE_EXPERIMENT_TAG;
      } else {
        process.env.MODEL_PERFORMANCE_EXPERIMENT_TAG = originalTag;
      }
    }
  });

  it("treats empty VERCEL_ENV as local", () => {
    const originalVercelEnv = process.env.VERCEL_ENV;
    try {
      process.env.VERCEL_ENV = "";
      expect(getDeploymentEnv()).toBe(LOCAL_DEPLOYMENT_ENV);
      process.env.VERCEL_ENV = "   ";
      expect(getDeploymentEnv()).toBe(LOCAL_DEPLOYMENT_ENV);
    } finally {
      if (originalVercelEnv === undefined) {
        delete process.env.VERCEL_ENV;
      } else {
        process.env.VERCEL_ENV = originalVercelEnv;
      }
    }
  });
});
