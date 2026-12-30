/**
 * Pure model-id checks.
 * Keep this file free of LangChain and other Node-only imports.
 */

/** Fast OpenAI helper and geo-handoff model. Replaces gpt-4.1-mini. */
export const OPENAI_FAST_MODEL = "gpt-6-luna";

export type OpenAiGpt6ChatCompletionsKwargs = {
  reasoning_effort: "none";
  max_completion_tokens?: number;
};

export function isAnthropicModel(model: string): boolean {
  return model.toLowerCase().startsWith("claude");
}

export function isGrokModel(model: string): boolean {
  return model.toLowerCase().startsWith("grok");
}

export function isOpenAiGpt6Model(model: string): boolean {
  return model.toLowerCase().startsWith("gpt-6");
}

/** USD per 1M tokens. Standard context under 200k tokens. */
export type ModelTokenRatesUsdPerMillion = {
  input: number;
  cached: number;
  output: number;
};

export type GrokModelCapabilities = {
  supportsReasoningEffort: boolean;
  tokenRatesUsdPerMillion?: ModelTokenRatesUsdPerMillion;
};

/**
 * Grok request and cost data keyed by model id.
 * getChatModel reads supportsReasoningEffort for every Grok answer call.
 */
export const GROK_MODEL_CAPABILITIES: Record<string, GrokModelCapabilities> = {
  "grok-4.5": {
    supportsReasoningEffort: true,
  },
  "grok-4.20-0309-non-reasoning": {
    supportsReasoningEffort: false,
    // Official xAI rates. Checked 2026-12-30 on docs.grok.com.
    tokenRatesUsdPerMillion: { input: 1.25, cached: 0.2, output: 2.5 },
  },
};

/**
 * Returns true when the Grok Chat Completions API accepts reasoning_effort.
 * Known ids use GROK_MODEL_CAPABILITIES. Other non-reasoning ids omit the field.
 */
export function grokSupportsReasoningEffort(model: string): boolean {
  const normalized = model.toLowerCase();
  const capabilities = GROK_MODEL_CAPABILITIES[normalized];
  if (capabilities) {
    return capabilities.supportsReasoningEffort;
  }
  if (normalized.includes("non-reasoning")) {
    return false;
  }
  return true;
}

export function getModelTokenRatesUsdPerMillion(model: string): ModelTokenRatesUsdPerMillion | undefined {
  return GROK_MODEL_CAPABILITIES[model.toLowerCase()]?.tokenRatesUsdPerMillion;
}

/**
 * Estimates USD cost from token counts and stored rates.
 * Returns null when the model has no rates.
 */
export function estimateModelCostUsd(params: {
  model: string;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
}): number | null {
  const rates = getModelTokenRatesUsdPerMillion(params.model);
  if (!rates) {
    return null;
  }
  const cached = Math.max(0, Math.min(params.cachedTokens, params.promptTokens));
  const uncached = Math.max(0, params.promptTokens - cached);
  const usd = (uncached * rates.input + cached * rates.cached + params.completionTokens * rates.output) / 1_000_000;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

/**
 * Chat Completions extras for gpt-6 models.
 * @langchain/openai 1.4.7 does not treat gpt-6 as a reasoning model.
 * Native `reasoning` and `maxCompletionTokens` fields then send `max_tokens`
 * or drop `reasoning_effort`. Pass these keys through `modelKwargs`.
 * Chat Completions function tools need `reasoning_effort: "none"`.
 * Temperature is valid only at that effort.
 */
export function openaiGpt6ChatCompletionsKwargs(
  maxCompletionTokens?: number
): OpenAiGpt6ChatCompletionsKwargs {
  return {
    reasoning_effort: "none",
    ...(typeof maxCompletionTokens === "number" ? { max_completion_tokens: maxCompletionTokens } : {}),
  };
}
