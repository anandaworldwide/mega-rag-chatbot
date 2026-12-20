/**
 * Safe LLM API key identity for logs and ops alerts.
 * Never returns the full key, the prefix, or more than the last 4 characters.
 */

export type LlmApiKeyIdentity = {
  envVar: string;
  suffix: string;
};

const MIN_KEY_LENGTH_FOR_SUFFIX = 8;

/** Maps an inferred chat provider label to the env var used by /api/chat/v1. */
export function resolveLlmApiKeyEnvVar(provider: string): string {
  const lower = provider.toLowerCase();
  if (lower.includes("xai") || lower.includes("grok")) {
    return "XAI_API_KEY";
  }
  if (lower.includes("anthropic") || lower.includes("claude")) {
    return "ANTHROPIC_API_KEY";
  }
  return "OPENAI_API_KEY";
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

export function getLlmApiKeyIdentity(provider: string): LlmApiKeyIdentity {
  const envVar = resolveLlmApiKeyEnvVar(provider);
  return {
    envVar,
    suffix: formatLlmApiKeySuffix(process.env[envVar]),
  };
}

export function formatLlmApiKeyIdentityLine(identity: LlmApiKeyIdentity): string {
  return `API key env var: ${identity.envVar} (${identity.suffix})`;
}
