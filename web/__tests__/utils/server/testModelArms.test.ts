/** @jest-environment node */

import {
  applyTestCacheBust,
  buildTestCacheBustPrefix,
  buildTestExperimentTag,
  estimateCostUsd,
  grokModelOmitsReasoningEffort,
  isPreviewTestEnv,
  isTestArmId,
  recordTestModelCall,
  resolvePreviewTestArmRateLimitBucket,
  resolveTestArmFromBody,
  resolveTestServiceTier,
  TEST_ARM_MODELS,
  TEST_ARM_F_FINAL_REMINDER,
  TEST_ARMS_RATE_LIMIT_MAX,
  TEST_ARMS_RATE_LIMIT_NAME,
  insertFinalReminderBeforeQuestion,
  testArmRateLimitBucketFromBody,
  toTestSources,
} from "@/utils/server/testModelArms";

describe("testModelArms", () => {
  const originalVercelEnv = process.env.VERCEL_ENV;

  afterEach(() => {
    process.env.VERCEL_ENV = originalVercelEnv;
  });

  test("isPreviewTestEnv is true only for VERCEL_ENV preview", () => {
    process.env.VERCEL_ENV = "preview";
    expect(isPreviewTestEnv()).toBe(true);
    process.env.VERCEL_ENV = "production";
    expect(isPreviewTestEnv()).toBe(false);
    delete process.env.VERCEL_ENV;
    expect(isPreviewTestEnv()).toBe(false);
  });

  test("unknown arm is rejected", () => {
    const result = resolveTestArmFromBody({ testArm: "Z", testRunId: "run-1" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/Unknown testArm/);
    }
  });

  test("missing testArm is a no-op", () => {
    expect(resolveTestArmFromBody({})).toEqual({ ok: true, turn: null });
  });

  test("testArm without testRunId is rejected", () => {
    const result = resolveTestArmFromBody({ testArm: "A" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/testRunId/);
    }
  });

  test("arm A is grok-4.5 low without pinned priority", () => {
    const result = resolveTestArmFromBody({ testArm: "A", testRunId: "run-1" }, { nonce: "n1" });
    expect(result.ok).toBe(true);
    if (result.ok && result.turn) {
      expect(result.turn.model).toBe(TEST_ARM_MODELS.A);
      expect(result.turn.reasoningEffort).toBe("low");
      expect(result.turn.serviceTier).toBeNull();
      expect(result.turn.pinServiceTier).toBe(false);
      expect(result.turn.cacheBustPrefix.startsWith("TEST_COLD_CACHE nonce=n1")).toBe(true);
      expect(result.turn.promptCacheKey).toContain("test-arms:A:run-1:n1");
    }
  });

  test("arm B pins priority on grok-4.5", () => {
    const result = resolveTestArmFromBody({ testArm: "B", testRunId: "run-1" }, { nonce: "n1" });
    expect(result.ok).toBe(true);
    if (result.ok && result.turn) {
      expect(result.turn.model).toBe("grok-4.5");
      expect(result.turn.serviceTier).toBe("priority");
      expect(result.turn.pinServiceTier).toBe(true);
      expect(resolveTestServiceTier(result.turn, false)).toBe("priority");
    }
  });

  test("arm C is grok-4.3 with reasoning none and pinned tier", () => {
    const result = resolveTestArmFromBody({ testArm: "C", testRunId: "run-1" }, { nonce: "n1" });
    expect(result.ok).toBe(true);
    if (result.ok && result.turn) {
      expect(result.turn.model).toBe("grok-4.3");
      expect(result.turn.reasoningEffort).toBe("none");
      expect(result.turn.pinServiceTier).toBe(true);
      expect(resolveTestServiceTier(result.turn, true)).toBeUndefined();
    }
  });

  test("arm D is grok-4.20-0309-non-reasoning and omits reasoning_effort", () => {
    const result = resolveTestArmFromBody({ testArm: "D", testRunId: "run-1" }, { nonce: "n1" });
    expect(result.ok).toBe(true);
    if (result.ok && result.turn) {
      expect(result.turn.model).toBe("grok-4.20-0309-non-reasoning");
      expect(result.turn.omitReasoningEffort).toBe(true);
      expect(grokModelOmitsReasoningEffort(result.turn.model)).toBe(true);
    }
  });

  test("arm E is gpt-6-luna with reasoning none", () => {
    const result = resolveTestArmFromBody({ testArm: "E", testRunId: "run-1" }, { nonce: "n1" });
    expect(result.ok).toBe(true);
    if (result.ok && result.turn) {
      expect(result.turn.model).toBe("gpt-6-luna");
      expect(result.turn.reasoningEffort).toBe("none");
      expect(result.turn.finalReminder).toBe(false);
    }
  });

  test("arm F matches D plus a verbatim reminder inserted before Question", () => {
    const armD = resolveTestArmFromBody({ testArm: "D", testRunId: "run-1" }, { nonce: "n1" });
    const armF = resolveTestArmFromBody({ testArm: "F", testRunId: "run-1" }, { nonce: "n1" });
    expect(armD.ok && armF.ok).toBe(true);
    if (armD.ok && armD.turn && armF.ok && armF.turn) {
      expect(armF.turn.model).toBe(armD.turn.model);
      expect(armF.turn.model).toBe("grok-4.20-0309-non-reasoning");
      expect(armF.turn.omitReasoningEffort).toBe(true);
      expect(armF.turn.pinServiceTier).toBe(true);
      expect(armF.turn.serviceTier).toBeNull();
      expect(armD.turn.finalReminder).toBe(false);
      expect(armF.turn.finalReminder).toBe(true);
      expect(armF.turn.promptCacheKey).toContain("test-arms:F:");
      expect(armF.turn.promptCacheKey).not.toBe(armD.turn.promptCacheKey);
    }
    const human = "# Context\nchunk\n\nQuestion: How do I meditate?\nHelpful answer:";
    const withReminder = insertFinalReminderBeforeQuestion(human, TEST_ARM_F_FINAL_REMINDER);
    expect(withReminder).toBe(
      `# Context\nchunk\n\n${TEST_ARM_F_FINAL_REMINDER}\n\nQuestion: How do I meditate?\nHelpful answer:`
    );
    expect(withReminder.indexOf("# Final Reminder (read this before you answer)")).toBeLessThan(
      withReminder.indexOf("Question:")
    );
    expect(withReminder.endsWith("Question: How do I meditate?\nHelpful answer:")).toBe(true);
    expect(insertFinalReminderBeforeQuestion(withReminder, TEST_ARM_F_FINAL_REMINDER)).toBe(withReminder);
    expect(human).not.toContain("# Final Reminder");
  });

  test("arm G enables the answer-model guard on D settings", () => {
    const result = resolveTestArmFromBody({ testArm: "G", testRunId: "run-1" }, { nonce: "n1" });
    expect(result.ok).toBe(true);
    if (result.ok && result.turn) {
      expect(result.turn.model).toBe("grok-4.20-0309-non-reasoning");
      expect(result.turn.omitReasoningEffort).toBe(true);
      expect(result.turn.pinServiceTier).toBe(true);
      expect(result.turn.finalReminder).toBe(false);
      expect(result.turn.answerModelGuard).toBe(true);
      expect(result.turn.promptCacheKey).toContain("test-arms:G:");
    }
  });

  test("cache bust prefix is prepended at the start of the prompt", () => {
    const prefix = buildTestCacheBustPrefix({ arm: "A", testRunId: "r", nonce: "abc" });
    expect(applyTestCacheBust("SYSTEM BODY", prefix)).toBe(`${prefix}SYSTEM BODY`);
    expect(applyTestCacheBust("SYSTEM BODY", prefix).startsWith("TEST_COLD_CACHE")).toBe(true);
  });

  test("experiment tag matches the harness contract", () => {
    expect(buildTestExperimentTag("B", "harness-9")).toBe("model-arms-dec30:B:harness-9");
  });

  test("isTestArmId accepts A-G only", () => {
    expect(isTestArmId("A")).toBe(true);
    expect(isTestArmId("E")).toBe(true);
    expect(isTestArmId("F")).toBe(true);
    expect(isTestArmId("G")).toBe(true);
    expect(isTestArmId("H")).toBe(false);
    expect(isTestArmId("a")).toBe(false);
  });

  test("arm A retry may still take priority; pinned arms do not", () => {
    const armA = resolveTestArmFromBody({ testArm: "A", testRunId: "r" }, { nonce: "n" });
    const armC = resolveTestArmFromBody({ testArm: "C", testRunId: "r" }, { nonce: "n" });
    expect(armA.ok && armA.turn && resolveTestServiceTier(armA.turn, true)).toBe("priority");
    expect(armC.ok && armC.turn && resolveTestServiceTier(armC.turn, true)).toBeUndefined();
  });

  test("recordTestModelCall sums usage across rounds", () => {
    const bag: Parameters<typeof recordTestModelCall>[0] = { testTurnActive: true };
    const message = (prompt: number, cached: number, completion: number) => ({
      usage_metadata: { input_tokens: prompt, output_tokens: completion },
      response_metadata: {
        model: "grok-4.5",
        service_tier: "priority",
        tokenUsage: { prompt_tokens_details: { cached_tokens: cached } },
      },
    });
    recordTestModelCall(bag, message(100, 10, 20), "first", "grok-4.5");
    recordTestModelCall(bag, message(80, 40, 15), "followup", "grok-4.5");
    expect(bag.promptTokens).toBe(180);
    expect(bag.cachedTokens).toBe(50);
    expect(bag.completionTokens).toBe(35);
    expect(bag.returnedModel).toBe("grok-4.5");
    expect(bag.returnedServiceTier).toBe("priority");
    expect(bag.testCalls).toHaveLength(2);
    expect(bag.costUsd).not.toBeNull();
  });

  test("toTestSources copies title and page text", () => {
    expect(
      toTestSources([
        { pageContent: "chunk text", metadata: { title: "Autobiography" } },
        { pageContent: "", metadata: { source: "fallback", text: "meta text" } },
      ])
    ).toEqual([
      { title: "Autobiography", content: "chunk text" },
      { title: "fallback", content: "meta text" },
    ]);
  });

  test("preview valid testArm uses query-test-arms-r4 bucket of 150", async () => {
    const previewEnv = { VERCEL_ENV: "preview" } as NodeJS.ProcessEnv;
    expect(TEST_ARMS_RATE_LIMIT_NAME).toBe("query-test-arms-r4");
    expect(TEST_ARMS_RATE_LIMIT_MAX).toBe(150);
    expect(testArmRateLimitBucketFromBody({ testArm: "A", testRunId: "run-1" }, previewEnv)).toEqual({
      name: TEST_ARMS_RATE_LIMIT_NAME,
      max: TEST_ARMS_RATE_LIMIT_MAX,
    });
    const originalBody = { testArm: "B", testRunId: "run-1" };
    let originalJsonCalls = 0;
    const req = {
      json: async () => {
        originalJsonCalls += 1;
        return originalBody;
      },
      clone: () => ({
        json: async () => originalBody,
      }),
    };
    await expect(resolvePreviewTestArmRateLimitBucket(req, previewEnv)).resolves.toEqual({
      name: "query-test-arms-r4",
      max: 150,
    });
    expect(originalJsonCalls).toBe(0);
  });

  test("production and invalid arms leave the shared query bucket", async () => {
    const productionEnv = { VERCEL_ENV: "production" } as NodeJS.ProcessEnv;
    const previewEnv = { VERCEL_ENV: "preview" } as NodeJS.ProcessEnv;
    expect(
      testArmRateLimitBucketFromBody({ testArm: "A", testRunId: "run-1" }, productionEnv)
    ).toBeNull();
    expect(testArmRateLimitBucketFromBody({ testArm: "Z", testRunId: "run-1" }, previewEnv)).toBeNull();
    expect(testArmRateLimitBucketFromBody({}, previewEnv)).toBeNull();
  });

  test("priority doubles estimated grok-4.5 cost", () => {
    const standard = estimateCostUsd({
      model: "grok-4.5",
      promptTokens: 1_000_000,
      cachedTokens: 0,
      completionTokens: 0,
    });
    const priority = estimateCostUsd({
      model: "grok-4.5",
      promptTokens: 1_000_000,
      cachedTokens: 0,
      completionTokens: 0,
      returnedServiceTier: "priority",
    });
    expect(standard).toBe(2);
    expect(priority).toBe(4);
  });
});
