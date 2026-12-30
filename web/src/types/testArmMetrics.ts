export type TestArmId = "A" | "B" | "C" | "D" | "E" | "F" | "G";

export type GuardRoute = "guarded" | "default";

export type GuardClassifierStatus = "ok" | "timeout" | "error" | "unparseable" | "empty";

export type GrokReasoningEffortOverride = "none" | "low";

export type TestModelCallDetail = {
  label: string;
  returnedModel: string | null;
  returnedServiceTier: string | null;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  costUsd: number | null;
  finalReminderApplied?: boolean;
};

export type TestSourceDoc = {
  title: string;
  content: string;
};

export type TestMetricsPayload = {
  arm: TestArmId;
  testRunId: string;
  requestedModel: string;
  returnedModel: string | null;
  requestedServiceTier: "priority" | null;
  returnedServiceTier: string | null;
  reasoningEffort: GrokReasoningEffortOverride | "none" | null;
  ttfbMs: number;
  modelWaitMs: number;
  totalMs: number;
  toolRounds: number;
  retrievalToolCalls: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  costUsd: number | null;
  hedgeFired: boolean;
  hedgeWinner: "primary" | "hedge";
  rephrased: boolean;
  pineconeSetupMs: number;
  vectorStoreSetupMs: number;
  chainExecutionMs: number;
  llmThinkTimeMs: number;
  tokenDeliveryMs: number;
  answerStreamingMs: number;
  retrievalMs: number;
  retrievalToolMs: number;
  geoIntentMs: number;
  promptLoadMs: number;
  rephraseMs: number;
  suggestionsGenerationMs: number;
  documentSaveMs: number;
  totalSessionMs: number;
  calls: TestModelCallDetail[];
  finalReminderApplied: boolean;
  finalReminderCalls: number;
  guardRoute?: GuardRoute;
  guardStatus?: GuardClassifierStatus;
  classifierMs?: number;
  guardWaitMs?: number;
  routedModel?: string;
};
