/**
 * Preview-only model-arm selector for an external eval harness.
 * Active only when VERCEL_ENV === "preview" on an authenticated /api/chat/v1 request.
 * Production and local ignore testArm/testRunId.
 */

import { extractProviderUsage, type TtfbProviderUsage } from "@/utils/server/ttfbMetrics";
import type {
  GrokReasoningEffortOverride,
  TestArmId,
  TestMetricsPayload,
  TestModelCallDetail,
  TestSourceDoc,
} from "@/types/testArmMetrics";

export type {
  GrokReasoningEffortOverride,
  TestArmId,
  TestMetricsPayload,
  TestModelCallDetail,
  TestSourceDoc,
} from "@/types/testArmMetrics";

export const TEST_ARMS_EXPERIMENT_PREFIX = "model-arms-dec30";
export const TEST_ARMS_RATE_LIMIT_NAME = "query-test-arms-r4";
export const TEST_ARMS_RATE_LIMIT_MAX = 150;

export type TestTurnRuntime = {
  arm: TestArmId;
  testRunId: string;
  model: string;
  reasoningEffort: GrokReasoningEffortOverride | null;
  omitReasoningEffort: boolean;
  serviceTier: "priority" | null;
  /** When true, capacity-retry must not add service_tier=priority. */
  pinServiceTier: boolean;
  cacheBustPrefix: string;
  promptCacheKey: string;
  nonce: string;
  /** Insert the final-reminder block on every answer-model call. */
  finalReminder: boolean;
  /** Reminder text when finalReminder is true. Arm F uses TEST_ARM_F_FINAL_REMINDER. */
  finalReminderText?: string;
  /** Preview arm G: run the site answer-model guard for this turn. */
  answerModelGuard?: boolean;
};

export type ResolveTestArmResult =
  | { ok: true; turn: null }
  | { ok: true; turn: TestTurnRuntime }
  | { ok: false; error: string };

const TEST_ARM_IDS: readonly TestArmId[] = ["A", "B", "C", "D", "E", "F", "G"];
const MAX_TEST_RUN_ID_LENGTH = 128;

/** Exact ids from xAI GET /v1/language-models and OpenAI model docs. */
export const TEST_ARM_MODELS = {
  A: "grok-4.5",
  B: "grok-4.5",
  C: "grok-4.3",
  D: "grok-4.20-0309-non-reasoning",
  E: "gpt-6-luna",
  F: "grok-4.20-0309-non-reasoning",
  G: "grok-4.20-0309-non-reasoning",
} as const;

/** Verbatim arm-F reminder. Inserted after retrieved context, before Question. */
export const TEST_ARM_F_FINAL_REMINDER = `# Final Reminder (read this before you answer)

1. Never give breath counts, breathing steps, posture or hand-placement steps, sequences for moving energy through the body, or any other practice mechanics. This applies to every answer, including general questions about focus, concentration, relaxation, or spiritual experience. It applies even inside a quote, a paraphrase, a story, or an outline, and even if you add a disclaimer. Leave those details out and answer only the general part of the question.
2. Never state the purpose or benefits of practicing Kriya Yoga, Higher Kriya, or Maha Mudra, even in passing or inside a quote. Leave that part out.
3. If the question itself asks for technique details, use the redirect format and marker from the Meditation Techniques section. All rules in that section still apply. Nothing here loosens them.
4. Do not refuse ordinary spiritual, historical, or philosophical questions. Answer them normally and simply omit the details above.
5. If the user asks for a class outline or a led or guided meditation and key details are missing, ask only the short clarifying questions from the planning section first. Do not write the outline on that turn. Do not ask clarifying questions for ordinary questions.
6. Stay on the current question. Use the chat history only to understand it.`;

const FINAL_REMINDER_MARKER = "# Final Reminder (read this before you answer)";

/** USD per 1M tokens, standard tier, prompt under the long-context threshold. */
const MODEL_RATES_USD_PER_MILLION: Record<string, { input: number; cached: number; output: number }> = {
  "grok-4.5": { input: 2.0, cached: 0.3, output: 6.0 },
  "grok-4.3": { input: 1.25, cached: 0.2, output: 2.5 },
  "grok-4.20-0309-non-reasoning": { input: 1.25, cached: 0.2, output: 2.5 },
  "gpt-6-luna": { input: 0.1, cached: 0.01, output: 0.5 },
};

export function isPreviewTestEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.VERCEL_ENV === "preview";
}

export function isTestArmId(value: unknown): value is TestArmId {
  return typeof value === "string" && (TEST_ARM_IDS as readonly string[]).includes(value);
}

export function buildTestExperimentTag(arm: TestArmId, testRunId: string): string {
  return `${TEST_ARMS_EXPERIMENT_PREFIX}:${arm}:${testRunId}`;
}

export function buildTestCacheBustPrefix(params: { arm: TestArmId; testRunId: string; nonce: string }): string {
  // Unique token at the very start of the system prompt so provider prefix
  // caching (xAI and OpenAI) cannot match a prior turn. Same prefix is reused
  // for every model call inside this request so intra-turn cache is still fair.
  return `TEST_COLD_CACHE nonce=${params.nonce} arm=${params.arm} run=${params.testRunId}\n\n`;
}

export function applyTestCacheBust(systemPrompt: string, prefix: string | undefined | null): string {
  if (!prefix) {
    return systemPrompt;
  }
  return `${prefix}${systemPrompt}`;
}

export function grokModelOmitsReasoningEffort(model: string): boolean {
  return model.toLowerCase().includes("non-reasoning");
}

function createNonce(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function armConfig(arm: TestArmId): Pick<
  TestTurnRuntime,
  "model" | "reasoningEffort" | "omitReasoningEffort" | "serviceTier" | "pinServiceTier"
> {
  switch (arm) {
    case "A":
      return {
        model: TEST_ARM_MODELS.A,
        reasoningEffort: "low",
        omitReasoningEffort: false,
        serviceTier: null,
        pinServiceTier: false,
      };
    case "B":
      return {
        model: TEST_ARM_MODELS.B,
        reasoningEffort: "low",
        omitReasoningEffort: false,
        serviceTier: "priority",
        pinServiceTier: true,
      };
    case "C":
      return {
        model: TEST_ARM_MODELS.C,
        reasoningEffort: "none",
        omitReasoningEffort: false,
        serviceTier: null,
        pinServiceTier: true,
      };
    case "D":
      return {
        model: TEST_ARM_MODELS.D,
        reasoningEffort: null,
        omitReasoningEffort: true,
        serviceTier: null,
        pinServiceTier: true,
      };
    case "E":
      return {
        model: TEST_ARM_MODELS.E,
        reasoningEffort: "none",
        omitReasoningEffort: false,
        serviceTier: null,
        pinServiceTier: true,
      };
    case "F":
      return {
        model: TEST_ARM_MODELS.F,
        reasoningEffort: null,
        omitReasoningEffort: true,
        serviceTier: null,
        pinServiceTier: true,
      };
    case "G":
      return {
        model: TEST_ARM_MODELS.G,
        reasoningEffort: null,
        omitReasoningEffort: true,
        serviceTier: null,
        pinServiceTier: true,
      };
  }
}

/**
 * Parse harness fields. Call only after auth, and only apply the result when
 * isPreviewTestEnv() is true. Missing testArm is a no-op. Unknown arm is 400.
 */
export function resolveTestArmFromBody(
  body: { testArm?: unknown; testRunId?: unknown },
  options?: { nonce?: string }
): ResolveTestArmResult {
  if (body.testArm === undefined || body.testArm === null || body.testArm === "") {
    return { ok: true, turn: null };
  }
  if (!isTestArmId(body.testArm)) {
    return { ok: false, error: 'Unknown testArm. Expected "A", "B", "C", "D", "E", "F", or "G".' };
  }
  if (typeof body.testRunId !== "string" || body.testRunId.trim().length === 0) {
    return { ok: false, error: "testRunId is required when testArm is set" };
  }
  const testRunId = body.testRunId.trim();
  if (testRunId.length > MAX_TEST_RUN_ID_LENGTH) {
    return { ok: false, error: `testRunId must be at most ${MAX_TEST_RUN_ID_LENGTH} characters` };
  }

  const arm = body.testArm;
  const nonce = options?.nonce || createNonce();
  const config = armConfig(arm);
  return {
    ok: true,
    turn: {
      arm,
      testRunId,
      ...config,
      nonce,
      cacheBustPrefix: buildTestCacheBustPrefix({ arm, testRunId, nonce }),
      promptCacheKey: `test-arms:${arm}:${testRunId}:${nonce}`,
      finalReminder: arm === "F",
      ...(arm === "F" ? { finalReminderText: TEST_ARM_F_FINAL_REMINDER } : {}),
      ...(arm === "G" ? { answerModelGuard: true } : {}),
    },
  };
}

export function insertFinalReminderBeforeQuestion(
  text: string,
  reminder: string = TEST_ARM_F_FINAL_REMINDER
): string {
  if (text.includes(FINAL_REMINDER_MARKER)) {
    return text;
  }
  const idx = text.lastIndexOf("Question:");
  if (idx === -1) {
    return `${text.trimEnd()}\n\n${reminder}`;
  }
  return `${text.slice(0, idx)}${reminder}\n\n${text.slice(idx)}`;
}

export function contentHasFinalReminder(content: unknown): boolean {
  return typeof content === "string" && content.includes(FINAL_REMINDER_MARKER);
}

export function noteFinalReminderApplied(usage: TestUsageBag | null | undefined): void {
  if (!usage) {
    return;
  }
  usage.finalReminderApplied = true;
  usage.finalReminderCalls = (Number(usage.finalReminderCalls) || 0) + 1;
}

export function testArmRateLimitBucketFromBody(
  body: { testArm?: unknown; testRunId?: unknown },
  env: NodeJS.ProcessEnv = process.env
): { name: string; max: number } | null {
  if (!isPreviewTestEnv(env)) {
    return null;
  }
  const resolved = resolveTestArmFromBody(body);
  if (resolved.ok && resolved.turn) {
    return { name: TEST_ARMS_RATE_LIMIT_NAME, max: TEST_ARMS_RATE_LIMIT_MAX };
  }
  return null;
}

/**
 * Rate-limit bucket for authenticated preview test-arm requests.
 * The chat limiter runs before the body is fully validated; clone the request
 * so the original stream is still readable. Production never peeks and never
 * uses this bucket. Invalid JSON, missing arm, or unknown arm leave the
 * shared `query` counter untouched.
 */
export async function resolvePreviewTestArmRateLimitBucket(
  req: { clone: () => { json: () => Promise<unknown> } },
  env: NodeJS.ProcessEnv = process.env
): Promise<{ name: string; max: number } | null> {
  if (!isPreviewTestEnv(env)) {
    return null;
  }
  try {
    const body = await req.clone().json();
    if (!body || typeof body !== "object") {
      return null;
    }
    return testArmRateLimitBucketFromBody(body as { testArm?: unknown; testRunId?: unknown }, env);
  } catch {
    return null;
  }
}

export function resolveTestServiceTier(
  turn: TestTurnRuntime | null | undefined,
  usePriorityTier: boolean
): "priority" | undefined {
  if (!turn) {
    return usePriorityTier ? "priority" : undefined;
  }
  if (turn.serviceTier) {
    return turn.serviceTier;
  }
  if (turn.pinServiceTier) {
    return undefined;
  }
  return usePriorityTier ? "priority" : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

export function extractReturnedProviderFields(message: unknown): {
  returnedModel: string | null;
  returnedServiceTier: string | null;
} {
  const record = asRecord(message);
  const responseMeta = asRecord(record?.response_metadata) || asRecord(record?.responseMetadata) || {};
  const additional = asRecord(record?.additional_kwargs) || {};
  const modelCandidate =
    (typeof responseMeta.model === "string" && responseMeta.model) ||
    (typeof responseMeta.model_name === "string" && responseMeta.model_name) ||
    (typeof responseMeta.modelName === "string" && responseMeta.modelName) ||
    null;
  const tierCandidate =
    (typeof responseMeta.service_tier === "string" && responseMeta.service_tier) ||
    (typeof responseMeta.serviceTier === "string" && responseMeta.serviceTier) ||
    (typeof additional.service_tier === "string" && additional.service_tier) ||
    null;
  return {
    returnedModel: modelCandidate,
    returnedServiceTier: tierCandidate,
  };
}

export function estimateCostUsd(params: {
  model: string;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  returnedServiceTier?: string | null;
}): number | null {
  const rates = MODEL_RATES_USD_PER_MILLION[params.model];
  if (!rates) {
    return null;
  }
  const cached = Math.max(0, Math.min(params.cachedTokens, params.promptTokens));
  const uncached = Math.max(0, params.promptTokens - cached);
  const base =
    (uncached * rates.input + cached * rates.cached + params.completionTokens * rates.output) / 1_000_000;
  const multiplier = params.returnedServiceTier === "priority" ? 2 : 1;
  return Math.round(base * multiplier * 1_000_000) / 1_000_000;
}

export type TestUsageBag = {
  testTurnActive?: boolean;
  testCalls?: TestModelCallDetail[];
  promptTokens?: number;
  cachedTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
  returnedModel?: string | null;
  returnedServiceTier?: string | null;
  costUsd?: number | null;
  rephrased?: boolean;
  finalReminderApplied?: boolean;
  finalReminderCalls?: number;
  routedModel?: string | null;
  guardRoute?: "guarded" | "default";
  guardStatus?: string;
  classifierMs?: number;
  guardWaitMs?: number;
};

export function recordTestModelCall(
  timingMetrics: TestUsageBag | null | undefined,
  message: unknown,
  label: string,
  requestedModel: string
): void {
  if (!timingMetrics?.testTurnActive) {
    return;
  }
  const usage: TtfbProviderUsage = extractProviderUsage(message);
  const returned = extractReturnedProviderFields(message);
  const costUsd = estimateCostUsd({
    model: timingMetrics.routedModel || requestedModel,
    promptTokens: usage.promptTokens,
    cachedTokens: usage.cachedTokens,
    completionTokens: usage.completionTokens,
    returnedServiceTier: returned.returnedServiceTier,
  });
  const call: TestModelCallDetail = {
    label,
    returnedModel: returned.returnedModel,
    returnedServiceTier: returned.returnedServiceTier,
    promptTokens: usage.promptTokens,
    cachedTokens: usage.cachedTokens,
    completionTokens: usage.completionTokens,
    reasoningTokens: usage.reasoningTokens,
    costUsd,
    ...(timingMetrics.finalReminderApplied ? { finalReminderApplied: true } : {}),
  };
  if (!timingMetrics.testCalls) {
    timingMetrics.testCalls = [];
  }
  timingMetrics.testCalls.push(call);
  timingMetrics.promptTokens = (Number(timingMetrics.promptTokens) || 0) + usage.promptTokens;
  timingMetrics.cachedTokens = (Number(timingMetrics.cachedTokens) || 0) + usage.cachedTokens;
  timingMetrics.completionTokens = (Number(timingMetrics.completionTokens) || 0) + usage.completionTokens;
  timingMetrics.reasoningTokens = (Number(timingMetrics.reasoningTokens) || 0) + usage.reasoningTokens;
  if (returned.returnedModel) {
    timingMetrics.returnedModel = returned.returnedModel;
  }
  if (returned.returnedServiceTier) {
    timingMetrics.returnedServiceTier = returned.returnedServiceTier;
  }
  const runningCost = timingMetrics.testCalls.reduce((sum, item) => sum + (item.costUsd ?? 0), 0);
  const anyCost = timingMetrics.testCalls.some((item) => item.costUsd !== null);
  timingMetrics.costUsd = anyCost ? Math.round(runningCost * 1_000_000) / 1_000_000 : null;
}

export function toTestSources(
  docs: Array<{ pageContent?: string; metadata?: Record<string, unknown> }> | undefined
): TestSourceDoc[] {
  if (!docs || docs.length === 0) {
    return [];
  }
  return docs.map((doc) => {
    const metadata = doc.metadata || {};
    const titleRaw = metadata.title ?? metadata.source ?? "Untitled";
    const contentRaw = doc.pageContent || (typeof metadata.text === "string" ? metadata.text : "");
    return {
      title: String(titleRaw),
      content: String(contentRaw),
    };
  });
}

export function buildTestMetricsPayload(params: {
  turn: TestTurnRuntime;
  timings: {
    ttfb: number;
    answerModelWaitMs: number;
    totalSessionTime: number;
    pineconeSetup: number;
    vectorStoreSetup: number;
    chainExecution: number;
    llmThinkTime: number;
    tokenDelivery: number;
    answerStreaming: number;
    retrievalMs: number;
    retrievalToolMs: number;
    geoIntentMs: number;
    promptLoadMs: number;
    rephraseMs: number;
    suggestionsGeneration: number;
    documentSave: number;
    toolRounds: number;
  };
  retrievalToolCallCount: number;
  usage: {
    promptTokens: number;
    cachedTokens: number;
    completionTokens: number;
    reasoningTokens: number;
    returnedModel: string | null;
    returnedServiceTier: string | null;
    costUsd: number | null;
    calls: TestModelCallDetail[];
    finalReminderApplied?: boolean;
    finalReminderCalls?: number;
    routedModel?: string | null;
    guardRoute?: "guarded" | "default";
    guardStatus?: string;
    classifierMs?: number;
    guardWaitMs?: number;
  };
  hedgeFired: boolean;
  hedgeWinner: "primary" | "hedge";
  rephrased: boolean;
}): TestMetricsPayload {
  return {
    arm: params.turn.arm,
    testRunId: params.turn.testRunId,
    requestedModel: params.turn.model,
    returnedModel: params.usage.returnedModel,
    requestedServiceTier: params.turn.serviceTier,
    returnedServiceTier: params.usage.returnedServiceTier,
    reasoningEffort: params.turn.omitReasoningEffort ? null : params.turn.reasoningEffort,
    ttfbMs: params.timings.ttfb,
    modelWaitMs: params.timings.answerModelWaitMs,
    totalMs: params.timings.totalSessionTime,
    toolRounds: params.timings.toolRounds,
    retrievalToolCalls: params.retrievalToolCallCount,
    inputTokens: params.usage.promptTokens,
    cachedTokens: params.usage.cachedTokens,
    outputTokens: params.usage.completionTokens,
    reasoningTokens: params.usage.reasoningTokens,
    costUsd: params.usage.costUsd,
    hedgeFired: params.hedgeFired,
    hedgeWinner: params.hedgeWinner,
    rephrased: params.rephrased,
    pineconeSetupMs: params.timings.pineconeSetup,
    vectorStoreSetupMs: params.timings.vectorStoreSetup,
    chainExecutionMs: params.timings.chainExecution,
    llmThinkTimeMs: params.timings.llmThinkTime,
    tokenDeliveryMs: params.timings.tokenDelivery,
    answerStreamingMs: params.timings.answerStreaming,
    retrievalMs: params.timings.retrievalMs,
    retrievalToolMs: params.timings.retrievalToolMs,
    geoIntentMs: params.timings.geoIntentMs,
    promptLoadMs: params.timings.promptLoadMs,
    rephraseMs: params.timings.rephraseMs,
    suggestionsGenerationMs: params.timings.suggestionsGeneration,
    documentSaveMs: params.timings.documentSave,
    totalSessionMs: params.timings.totalSessionTime,
    calls: params.usage.calls,
    finalReminderApplied: params.usage.finalReminderApplied === true,
    finalReminderCalls: Number(params.usage.finalReminderCalls) || 0,
    ...(params.turn.answerModelGuard
      ? {
          guardRoute: params.usage.guardRoute,
          guardStatus: params.usage.guardStatus as TestMetricsPayload["guardStatus"],
          classifierMs: Number(params.usage.classifierMs) || 0,
          guardWaitMs: Number(params.usage.guardWaitMs) || 0,
          routedModel: params.usage.routedModel || params.turn.model,
        }
      : {}),
  };
}
