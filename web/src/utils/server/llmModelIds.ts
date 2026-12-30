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

export type GrokModelCapabilities = {
  supportsReasoningEffort: boolean;
};

/**
 * Grok request data keyed by model id.
 * getChatModel reads supportsReasoningEffort for every Grok answer call.
 */
export const GROK_MODEL_CAPABILITIES: Record<string, GrokModelCapabilities> = {
  "grok-4.5": {
    supportsReasoningEffort: true,
  },
  "grok-4.20-0309-non-reasoning": {
    supportsReasoningEffort: false,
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
