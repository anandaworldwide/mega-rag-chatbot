/** @jest-environment node */

import { Document } from "@langchain/core/documents";
import {
  cosineSimilarity,
  emptySpecRetrievalMetrics,
  hashSourceKey,
  resolveFollowUpRetrieval,
  resolveSpecRetrievalMode,
  resolveSpecRetrievalThreshold,
  sourceDocumentIdentity,
  sourceDocumentKey,
  top4Overlap,
  withTimeout,
  writeSpecRetrievalMetrics,
  DEFAULT_SPEC_RETRIEVAL_THRESHOLD,
  SPEC_KEY_HASH_HEX_LENGTH,
} from "@/utils/server/speculativeRetrieval";

function fixtureDoc(id: string, snippet: string): Document {
  return new Document({
    id,
    pageContent: snippet,
    metadata: { title: `Fixture ${id}`, author: "Fixture Author" },
  });
}

const RAW_FOLLOW_UP = "Tell me more about that idea.";
const REWRITE_FOLLOW_UP = "Tell me more about the earlier idea on daily practice.";

describe("speculativeRetrieval helpers", () => {
  const originalMode = process.env.SPEC_RETRIEVAL_MODE;
  const originalThreshold = process.env.SPEC_RETRIEVAL_THRESHOLD;

  afterEach(() => {
    process.env.SPEC_RETRIEVAL_MODE = originalMode;
    process.env.SPEC_RETRIEVAL_THRESHOLD = originalThreshold;
  });

  test("mode defaults to measure when the env var is unset or unknown", () => {
    delete process.env.SPEC_RETRIEVAL_MODE;
    expect(resolveSpecRetrievalMode()).toBe("measure");
    expect(resolveSpecRetrievalMode("")).toBe("measure");
    expect(resolveSpecRetrievalMode("unknown")).toBe("measure");
    expect(resolveSpecRetrievalMode("ON")).toBe("on");
    expect(resolveSpecRetrievalMode("off")).toBe("off");
    expect(resolveSpecRetrievalMode(" measure ")).toBe("measure");
  });

  test("threshold defaults to 0.95 and clamps to 0..1", () => {
    delete process.env.SPEC_RETRIEVAL_THRESHOLD;
    expect(resolveSpecRetrievalThreshold()).toBe(DEFAULT_SPEC_RETRIEVAL_THRESHOLD);
    expect(resolveSpecRetrievalThreshold("not-a-number")).toBe(0.95);
    expect(resolveSpecRetrievalThreshold("0.8")).toBe(0.8);
    expect(resolveSpecRetrievalThreshold("1.4")).toBe(1);
    expect(resolveSpecRetrievalThreshold("-0.2")).toBe(0);
  });

  test("cosineSimilarity is 1 for the same vector and 0 for orthogonal vectors", () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosineSimilarity([], [1])).toBe(0);
    expect(cosineSimilarity([1, 0], [1])).toBe(0);
  });

  test("top4Overlap reports fraction over 4 and set equality", () => {
    const spec = [
      fixtureDoc("a", "alpha"),
      fixtureDoc("b", "bravo"),
      fixtureDoc("c", "charlie"),
      fixtureDoc("d", "delta"),
    ];
    const same = [...spec];
    const partial = [
      fixtureDoc("a", "alpha"),
      fixtureDoc("x", "xray"),
      fixtureDoc("c", "charlie"),
      fixtureDoc("y", "yankee"),
    ];
    const sameOverlap = top4Overlap(spec, same);
    const partialOverlap = top4Overlap(spec, partial);
    expect(sameOverlap.fraction).toBe(1);
    expect(sameOverlap.equal).toBe(true);
    expect(partialOverlap.fraction).toBe(0.5);
    expect(partialOverlap.equal).toBe(false);
    expect(sourceDocumentKey(spec[0])).toBe("a");
  });

  test("top4Overlap keys chunks by metadata.source plus chunk_index", () => {
    const spec = new Document({
      id: "vector-a",
      pageContent: "speculative fixture body",
      metadata: { source: "fixture-source-a", chunk_index: 3, title: "Fixture A" },
    });
    const normal = new Document({
      id: "vector-b",
      pageContent: "rewrite fixture body",
      metadata: { source: "fixture-source-a", chunk_index: 3, title: "Fixture A" },
    });
    const overlap = top4Overlap([spec], [normal]);
    const hashed = hashSourceKey("fixture-source-a#3");
    expect(sourceDocumentIdentity(spec)).toEqual({ key: "fixture-source-a#3", type: "source_chunk" });
    expect(overlap.fraction).toBe(0.25);
    expect(overlap.equal).toBe(true);
    expect(overlap.specKeyType).toBe("source_chunk");
    expect(overlap.specTop4Keys).toEqual([hashed]);
    expect(overlap.normalTop4Keys).toEqual([hashed]);
    expect(hashed).toHaveLength(SPEC_KEY_HASH_HEX_LENGTH);
    expect(JSON.stringify(overlap)).not.toContain("fixture-source-a");
    expect(JSON.stringify(overlap)).not.toContain("speculative fixture body");
  });

  test("top4Overlap keys documents by id when source plus chunk_index is missing", () => {
    const spec = new Document({
      id: "vector-id-keep",
      pageContent: "id key fixture body",
      metadata: { title: "Fixture ID" },
    });
    const normal = new Document({
      id: "vector-id-keep",
      pageContent: "other id key fixture body",
      metadata: { title: "Fixture ID" },
    });
    const overlap = top4Overlap([spec], [normal]);
    expect(sourceDocumentIdentity(spec).type).toBe("id");
    expect(overlap.specKeyType).toBe("id");
    expect(overlap.fraction).toBe(0.25);
    expect(overlap.equal).toBe(true);
    expect(overlap.specTop4Keys).toEqual([hashSourceKey("vector-id-keep")]);
  });

  test("top4Overlap keys documents by title author snippet fallback when id is missing", () => {
    const spec = new Document({
      pageContent: "fallback fixture snippet one",
      metadata: { title: "Fixture Title", author: "Fixture Author" },
    });
    const normal = new Document({
      pageContent: "fallback fixture snippet one",
      metadata: { title: "Fixture Title", author: "Fixture Author" },
    });
    const overlap = top4Overlap([spec], [normal]);
    const key = "Fixture Title:Fixture Author:fallback fixture snippet one";
    expect(sourceDocumentIdentity(spec)).toEqual({ key, type: "fallback" });
    expect(overlap.specKeyType).toBe("fallback");
    expect(overlap.fraction).toBe(0.25);
    expect(overlap.equal).toBe(true);
    expect(overlap.specTop4Keys).toEqual([hashSourceKey(key)]);
    expect(JSON.stringify(overlap)).not.toContain("fallback fixture snippet one");
  });

  test("top4Overlap logs null overlap when either top-4 list is empty", () => {
    const spec = [fixtureDoc("only-spec", "speculative only fixture")];
    const emptyOverlap = top4Overlap(spec, []);
    const bothEmpty = top4Overlap([], []);
    expect(emptyOverlap.fraction).toBeNull();
    expect(emptyOverlap.equal).toBeNull();
    expect(emptyOverlap.specTop4Keys).toHaveLength(1);
    expect(emptyOverlap.normalTop4Keys).toEqual([]);
    expect(bothEmpty.fraction).toBeNull();
    expect(bothEmpty.equal).toBeNull();
    expect(bothEmpty.specKeyType).toBeNull();
  });

  test("top4Overlap treats the same chunk with different pageContent as the same source", () => {
    const spec = new Document({
      id: "ignored-vector-id",
      pageContent: "first fixture wording of the same chunk",
      metadata: { source: "fixture-source-same", chunk_index: 11, title: "Fixture Same" },
    });
    const normal = new Document({
      id: "other-vector-id",
      pageContent: "second fixture wording of the same chunk",
      metadata: { source: "fixture-source-same", chunk_index: 11, title: "Fixture Same" },
    });
    const overlap = top4Overlap([spec], [normal]);
    expect(sourceDocumentKey(spec)).toBe(sourceDocumentKey(normal));
    expect(overlap.fraction).toBe(0.25);
    expect(overlap.equal).toBe(true);
    expect(overlap.specTop4Keys).toEqual(overlap.normalTop4Keys);
    expect(JSON.stringify(overlap)).not.toContain("first fixture wording");
    expect(JSON.stringify(overlap)).not.toContain("second fixture wording");
  });
});

describe("resolveFollowUpRetrieval", () => {
  const specDocs = {
    documents: [fixtureDoc("spec-1", "speculative source one"), fixtureDoc("spec-2", "speculative source two")],
  };
  const normalDocs = {
    documents: [fixtureDoc("norm-1", "normal source one"), fixtureDoc("norm-2", "normal source two")],
  };

  test("keeps speculative sources when similarity is at or above the threshold", async () => {
    const runNormal = jest.fn().mockResolvedValue(normalDocs);
    const outcome = await resolveFollowUpRetrieval({
      mode: "on",
      threshold: 0.95,
      speculative: Promise.resolve(specDocs),
      speculativeStartedAt: Date.now(),
      rawEmbedding: async () => [1, 0],
      rewriteEmbedding: async () => [1, 0],
      runNormal,
    });
    expect(outcome.specRetrieval).toBe("kept");
    expect(outcome.specSimilarity).toBeCloseTo(1);
    expect(outcome.result).toBe(specDocs);
    expect(runNormal).not.toHaveBeenCalled();
  });

  test("runs a second search with the rewrite when similarity is below the threshold", async () => {
    const runNormal = jest.fn().mockResolvedValue(normalDocs);
    const outcome = await resolveFollowUpRetrieval({
      mode: "on",
      threshold: 0.95,
      speculative: Promise.resolve(specDocs),
      speculativeStartedAt: Date.now(),
      rawEmbedding: async () => [1, 0],
      rewriteEmbedding: async () => [0, 1],
      runNormal,
    });
    expect(outcome.specRetrieval).toBe("discarded");
    expect(outcome.specSimilarity).toBeCloseTo(0);
    expect(outcome.result).toBe(normalDocs);
    expect(runNormal).toHaveBeenCalledTimes(1);
  });

  test("uses the main path when speculative search throws", async () => {
    const runNormal = jest.fn().mockResolvedValue(normalDocs);
    const outcome = await resolveFollowUpRetrieval({
      mode: "on",
      threshold: 0.95,
      speculative: Promise.reject(new Error("pinecone fixture failure")),
      speculativeStartedAt: Date.now(),
      rawEmbedding: async () => [1, 0],
      rewriteEmbedding: async () => [1, 0],
      runNormal,
    });
    expect(outcome.specRetrieval).toBe("discarded");
    expect(outcome.result).toBe(normalDocs);
    expect(runNormal).toHaveBeenCalledTimes(1);
  });

  test("mode off uses the main path and does not start a speculative wait", async () => {
    const runNormal = jest.fn().mockResolvedValue(normalDocs);
    const speculative = jest.fn().mockResolvedValue(specDocs);
    const outcome = await resolveFollowUpRetrieval({
      mode: "off",
      threshold: 0.95,
      speculative: speculative(),
      speculativeStartedAt: Date.now(),
      rawEmbedding: async () => {
        throw new Error("must not embed in off mode");
      },
      rewriteEmbedding: async () => {
        throw new Error("must not embed in off mode");
      },
      runNormal,
    });
    expect(outcome.specRetrieval).toBe("off");
    expect(outcome.result).toBe(normalDocs);
    expect(outcome.specSimilarity).toBeNull();
    expect(runNormal).toHaveBeenCalledTimes(1);
  });

  test("mode measure uses the normal result and records similarity and overlap", async () => {
    const runNormal = jest.fn().mockResolvedValue(normalDocs);
    const outcome = await resolveFollowUpRetrieval({
      mode: "measure",
      threshold: 0.95,
      speculative: Promise.resolve(specDocs),
      speculativeStartedAt: Date.now() - 12,
      rawEmbedding: async () => [0.8, 0.2],
      rewriteEmbedding: async () => [0.8, 0.2],
      runNormal,
    });
    expect(outcome.specRetrieval).toBe("measure");
    expect(outcome.result).toBe(normalDocs);
    expect(outcome.specSimilarity).toBeCloseTo(1);
    expect(outcome.specTop4Overlap).toBe(0);
    expect(outcome.specTop4Equal).toBe(false);
    expect(typeof outcome.specRetrievalMs).toBe("number");
    expect(runNormal).toHaveBeenCalledTimes(1);
  });

  test("a failed speculative search in on mode does not fail the request", async () => {
    const runNormal = jest.fn().mockResolvedValue(normalDocs);
    await expect(
      resolveFollowUpRetrieval({
        mode: "on",
        threshold: 0.95,
        speculative: new Promise((_, reject) => {
          setTimeout(() => reject(new Error("timeout fixture")), 5);
        }),
        speculativeStartedAt: Date.now(),
        rawEmbedding: async () => [1, 0],
        rewriteEmbedding: async () => [1, 0],
        runNormal,
        timeoutMs: 1,
      })
    ).resolves.toMatchObject({ specRetrieval: "discarded", result: normalDocs });
  });

  test("withTimeout rejects after the deadline without hanging", async () => {
    await expect(withTimeout(new Promise(() => undefined), 10, "fixture")).rejects.toThrow(
      "fixture timed out after 10ms"
    );
  });

  test("writeSpecRetrievalMetrics stores numeric fields and never writes question text", () => {
    const timing: Record<string, unknown> = {};
    writeSpecRetrievalMetrics(timing, {
      specRetrieval: "measure",
      specSimilarity: 0.97,
      specTop4Overlap: 0.75,
      specTop4Equal: false,
      specRetrievalMs: 40,
      specTop4Keys: ["aaaaaaaaaa"],
      specKeyType: "id",
      normalTop4Keys: ["bbbbbbbbbb"],
      specCompareStage: "standard_retrieval",
    });
    expect(timing).toEqual({
      specRetrieval: "measure",
      specSimilarity: 0.97,
      specTop4Overlap: 0.75,
      specTop4Equal: false,
      specRetrievalMs: 40,
      specTop4Keys: ["aaaaaaaaaa"],
      specKeyType: "id",
      normalTop4Keys: ["bbbbbbbbbb"],
      specCompareStage: "standard_retrieval",
    });
    expect(JSON.stringify(timing)).not.toContain(RAW_FOLLOW_UP);
    expect(JSON.stringify(timing)).not.toContain(REWRITE_FOLLOW_UP);
    expect(emptySpecRetrievalMetrics("not_used").specRetrieval).toBe("not_used");
  });
});
