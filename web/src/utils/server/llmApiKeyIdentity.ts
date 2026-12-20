/**
 * Safe LLM API key identity for logs and ops alerts.
 * Never returns the full key, the prefix, or more than the last 4 characters.
 * Do not import llmProvider here. That module loads LangChain and breaks node tests
 * that import errorSanitization without a browser ReadableStream.
 */

export type LlmApiKeyIdentity = {
  envVar: string;
  suffix: string;
};

export const UNKNOWN_LLM_API_KEY_ENV = "unknown";

const MIN_KEY_LENGTH_FOR_SUFFIX = 8;
const LLM_CALL_MODEL_KEY = "llmCallModel";

function envVarFromHint(hint: string): string | undefined {
  const trimmed = hint.trim();
  if (!trimmed) {
    return undefined;
  }
  const lower = trimmed.toLowerCase();
  // Prefix checks match llmProvider isGrokModel / isAnthropicModel without importing it.
  if (lower.startsWith("grok") || lower.includes("xai") || lower.includes("grok")) {
    return "XAI_API_KEY";
  }
  if (lower.startsWith("claude") || lower.includes("anthropic") || lower.includes("claude")) {
    return "ANTHROPIC_API_KEY";
  }
  if (lower.includes("openai") || lower.includes("gpt")) {
    return "OPENAI_API_KEY";
  }
  return undefined;
}

export function inferLlmProviderFromModelName(modelName: string | undefined): string | undefined {
  if (!modelName || !modelName.trim()) {
    return undefined;
  }
  const envVar = envVarFromHint(modelName);
  if (envVar === "XAI_API_KEY") {
    return "xAI (Grok)";
  }
  if (envVar === "ANTHROPIC_API_KEY") {
    return "Anthropic";
  }
  if (envVar === "OPENAI_API_KEY") {
    return "OpenAI";
  }
  return undefined;
}

/** Maps a provider label or model id to the env var used by /api/chat/v1. */
export function resolveLlmApiKeyEnvVar(provider: string, modelName?: string): string {
  return envVarFromHint(provider) ?? envVarFromHint(modelName ?? "") ?? UNKNOWN_LLM_API_KEY_ENV;
}

/**
 * Formats a secret for diagnostics.
 * Missing or blank -> "unset". Length under 8 -> "short". Otherwise "...xxxx".
 */
export function formatLlmApiKeySuffix(value: string | undefined | null): string {
  if (value == null) {
    return "unset";
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return "unset";
  }
  if (trimmed.length < MIN_KEY_LENGTH_FOR_SUFFIX) {
    return "short";
  }
  return `...${trimmed.slice(-4)}`;
}

export function getLlmApiKeyIdentity(provider: string, modelName?: string): LlmApiKeyIdentity {
  const envVar = resolveLlmApiKeyEnvVar(provider, modelName);
  if (envVar === UNKNOWN_LLM_API_KEY_ENV) {
    return { envVar: UNKNOWN_LLM_API_KEY_ENV, suffix: "unset" };
  }
  return {
    envVar,
    suffix: formatLlmApiKeySuffix(process.env[envVar]),
  };
}

export function formatLlmApiKeyIdentityLine(identity: LlmApiKeyIdentity): string {
  return `API key env var: ${identity.envVar} (${identity.suffix})`;
}

export function attachLlmCallModel<T>(error: T, model: string): T {
  if (error && typeof error === "object") {
    (error as Record<string, unknown>)[LLM_CALL_MODEL_KEY] = model;
  }
  return error;
}

export function readLlmCallModel(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !(LLM_CALL_MODEL_KEY in error)) {
    return undefined;
  }
  const value = (error as Record<string, unknown>)[LLM_CALL_MODEL_KEY];
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  return undefined;
}
