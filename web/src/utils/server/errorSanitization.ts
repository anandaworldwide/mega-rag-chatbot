/**
 * Error Sanitization Utilities
 *
 * Prevents information leakage in production by:
 * - Removing stack traces from user-facing errors
 * - Sanitizing error messages to remove API keys, tokens, and sensitive data
 * - Providing safe error messages for production vs development
 */

import { isDevelopment } from "@/utils/env";
import { quotaOpsAlert } from "@/utils/server/chatOpsAlertCopy";
import {
  formatLlmApiKeyIdentityLine,
  getLlmApiKeyIdentity,
  inferLlmProviderFromModelName,
} from "@/utils/server/llmApiKeyIdentity";

/** User-facing copy for LLM auth/quota and infra outages — do not claim Ops email was sent. */
export const CHATBOT_UNAVAILABLE_USER_MESSAGE = "The chatbot is temporarily unavailable. Please try again later.";

/** User-facing copy when the LLM provider is at capacity. */
export const LLM_CAPACITY_USER_MESSAGE = "The AI service is busy right now. Please try again in a minute.";

type ProviderErrorFields = {
  message: string;
  code?: string;
  type?: string;
  status?: number;
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object") {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value;
    }
  }
  return undefined;
}

function firstNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string" && /^\d+$/.test(value.trim())) {
      return Number(value.trim());
    }
  }
  return undefined;
}

/**
 * Reads code, type, status, and text from common LLM SDK error shapes.
 * xAI can put these fields on the error, on error.error, or only in the message.
 */
export function getLlmProviderErrorFields(error: unknown): ProviderErrorFields {
  const rec = asRecord(error);
  const nested = asRecord(rec?.error);
  const cause = asRecord(rec?.cause);
  const message = [
    error instanceof Error ? error.message : undefined,
    typeof rec?.message === "string" ? rec.message : undefined,
    typeof nested?.message === "string" ? nested.message : undefined,
    typeof cause?.message === "string" ? cause.message : undefined,
  ]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ");

  return {
    message: message || String(error ?? ""),
    code: firstString(nested?.code, rec?.code, cause?.code),
    type: firstString(nested?.type, rec?.type, cause?.type),
    status: firstNumber(rec?.status, rec?.statusCode, nested?.status, cause?.status),
  };
}

/**
 * True when the provider reports capacity, overload, or resource-exhausted.
 * xAI often sends this on HTTP 200 SSE with no HTTP status.
 */
export function isLlmProviderCapacityError(error: unknown): boolean {
  const { message, code, type, status } = getLlmProviderErrorFields(error);
  const lower = message.toLowerCase();
  const codeLower = (code ?? "").toLowerCase();
  const typeLower = (type ?? "").toLowerCase();

  if (codeLower === "resource-exhausted") {
    return true;
  }
  if (typeLower === "server_error" && lower.includes("capacity")) {
    return true;
  }
  if (lower.includes("at capacity") || lower.includes("high demand")) {
    return true;
  }
  if (status === 503 || status === 529) {
    return true;
  }
  return false;
}

/**
 * True when the LLM SDK reports an HTTP 5xx status.
 * OpenAI `APIError` always sets `.status` from the HTTP response. LangChain
 * mutates that same object, so the status stays on the error or its cause.
 * Do not match bare numbers in the message. That can hit token counts or ids.
 * xAI capacity on HTTP 200 has no status and is handled by
 * `isLlmProviderCapacityError`.
 */
export function isLlmProviderHttpServerError(error: unknown): boolean {
  const { status } = getLlmProviderErrorFields(error);
  return typeof status === "number" && status >= 500 && status <= 599;
}

/**
 * Patterns that indicate sensitive information in error messages
 */
const SENSITIVE_PATTERNS = [
  // API keys and tokens
  /api[_-]?key["\s:=]+([a-zA-Z0-9_-]{20,})/gi,
  /token["\s:=]+([a-zA-Z0-9_-]{20,})/gi,
  /secret["\s:=]+([a-zA-Z0-9_-]{20,})/gi,
  /password["\s:=]+([^\s"']+)/gi,
  /bearer\s+([a-zA-Z0-9_-]{20,})/gi,

  // Pinecone API keys (UUID format). "Your team <uuid>" is kept in sanitizeErrorMessage.
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,

  // OpenAI API keys (sk- prefix)
  /sk-[a-zA-Z0-9]{32,}/gi,

  // AWS credentials
  /AKIA[0-9A-Z]{16}/gi,
  /aws[_-]?access[_-]?key[_-]?id["\s:=]+([A-Z0-9]{20,})/gi,
  /aws[_-]?secret[_-]?access[_-]?key["\s:=]+([A-Za-z0-9/+=]{40,})/gi,

  // JWT tokens
  /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,

  // Database connection strings
  /mongodb:\/\/[^\s"']+/gi,
  /postgres:\/\/[^\s"']+/gi,
  /mysql:\/\/[^\s"']+/gi,

  // Email addresses (sometimes sensitive)
  /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,

  // File paths (may reveal server structure)
  /\/[a-zA-Z0-9_/-]+\.(key|pem|crt|env|config)/gi,
];

/**
 * True when the error is an LLM provider API-key / auth failure (xAI, OpenAI, Anthropic, etc.).
 * These must never be shown raw to chat users.
 * Requires API-key / provider cues — bare "authentication_error" alone is not enough
 * (avoids misclassifying unrelated auth failures).
 */
export function isLlmProviderAuthError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const lower = message.toLowerCase();
  return (
    lower.includes("incorrect api key") ||
    lower.includes("invalid api key") ||
    lower.includes("invalid_api_key") ||
    lower.includes("console.x.ai") ||
    /openai[_ ]?api[_ ]?key.*(missing|required|invalid|incorrect)/i.test(message) ||
    /anthropic[_ ]?api[_ ]?key.*(missing|required|invalid|incorrect)/i.test(message) ||
    /xai[_ ]?api[_ ]?key.*(missing|required|invalid|incorrect)/i.test(message) ||
    (/\b(401|403)\b/.test(message) && lower.includes("api key")) ||
    // Anthropic-style auth errors: require both authentication_error and an API-key cue
    (lower.includes("authentication_error") &&
      (lower.includes("api key") ||
        lower.includes("api_key") ||
        lower.includes("api-key") ||
        lower.includes("x-api-key") ||
        lower.includes("anthropic")))
  );
}

/**
 * True when the provider reports credits exhausted, spending limits, or billing/quota blocks.
 * Includes xAI 403 spending-limit messages that mention team UUIDs (never show those to users).
 */
export function isLlmProviderQuotaError(error: unknown): boolean {
  const { message } = getLlmProviderErrorFields(error);
  const lower = message.toLowerCase();
  return (
    lower.includes("used all available credits") ||
    lower.includes("purchase more credits") ||
    lower.includes("spending limit") ||
    lower.includes("monthly spending") ||
    lower.includes("insufficient_quota") ||
    lower.includes("insufficient credits") ||
    lower.includes("credit balance") ||
    lower.includes("exceeded your current quota") ||
    (lower.includes("billing") && (lower.includes("hard limit") || lower.includes("quota"))) ||
    (/\b403\b/.test(message) && (lower.includes("credit") || lower.includes("spending") || lower.includes("quota")))
  );
}

/** HTTP 429 / rate-limit style provider blocks (often billed as quota exhaustion). */
export function isLlmProviderRateLimitError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const lower = message.toLowerCase();
  return (
    /\b429\b/.test(message) ||
    lower.includes("rate_limit") ||
    lower.includes("rate limit") ||
    lower.includes("too many requests")
  );
}

/** True when the error looks like an LLM provider SDK or API failure. */
export function looksLikeLlmProviderError(error: unknown): boolean {
  if (
    isLlmProviderAuthError(error) ||
    isLlmProviderQuotaError(error) ||
    isLlmProviderRateLimitError(error) ||
    isLlmProviderCapacityError(error)
  ) {
    return true;
  }

  const { message, code, type, status } = getLlmProviderErrorFields(error);
  if (code || type === "server_error" || type === "api_error") {
    return true;
  }
  if (typeof status === "number") {
    return true;
  }
  const lower = message.toLowerCase();
  return (
    lower.includes("openai") ||
    lower.includes("x.ai") ||
    lower.includes("xai") ||
    lower.includes("anthropic") ||
    lower.includes("grok") ||
    lower.includes("server_error") ||
    lower.includes("apierror") ||
    lower.includes("chat completion")
  );
}

export type LlmChatFailureKind = "auth" | "quota" | "capacity";

export type LlmChatFailurePlan = {
  kind: LlmChatFailureKind;
  userMessage: string;
  provider: string;
  apiKeyEnv: string;
  apiKeySuffix: string;
  errorType: "llm_provider_auth_failure" | "llm_provider_quota_failure" | "llm_capacity";
  opsSubject: string;
  opsBody: string;
  throttleKey: string;
};

const XAI_TEAM_UUID_RE = /Your team [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const STANDALONE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_PATTERN_SOURCE = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const XAI_TEAM_PREFIX = "Your team ";

function extractXaiTeamPhrase(error: unknown): string | undefined {
  const { message } = getLlmProviderErrorFields(error);
  const match = message.match(XAI_TEAM_UUID_RE);
  if (!match || match.index === undefined) {
    return undefined;
  }
  if (match.index > 0 && /[A-Za-z0-9_]/.test(message[match.index - 1])) {
    return undefined;
  }
  return match[0];
}

function llmFailureKeyFields(provider: string): {
  identity: ReturnType<typeof getLlmApiKeyIdentity>;
  apiKeyEnv: string;
  apiKeySuffix: string;
} {
  const identity = getLlmApiKeyIdentity(provider);
  return {
    identity,
    apiKeyEnv: identity.envVar,
    apiKeySuffix: identity.suffix,
  };
}

function isUuidSensitivePattern(pattern: RegExp): boolean {
  return pattern.source === UUID_PATTERN_SOURCE;
}

function isPreservedXaiTeamUuid(match: string, offset: number, input: string): boolean {
  if (!STANDALONE_UUID_RE.test(match)) {
    return false;
  }
  const prefixStart = offset - XAI_TEAM_PREFIX.length;
  if (prefixStart < 0) {
    return false;
  }
  const prefix = input.slice(prefixStart, offset);
  if (prefix.toLowerCase() !== XAI_TEAM_PREFIX.toLowerCase()) {
    return false;
  }
  if (prefixStart === 0) {
    return true;
  }
  return !/[A-Za-z0-9_]/.test(input[prefixStart - 1]);
}

/**
 * Classifies LLM provider auth / quota / rate-limit failures for chat SSE handling.
 * Auth is checked before quota so credential errors are not mislabeled as billing.
 */
export function classifyLlmProviderChatFailure(error: unknown, modelName?: string): LlmChatFailurePlan | null {
  if (isLlmProviderAuthError(error)) {
    const provider = inferLlmProviderFromError(error, modelName);
    const { identity, apiKeyEnv, apiKeySuffix } = llmFailureKeyFields(provider);
    const detail = sanitizeErrorMessage(error instanceof Error ? error.message : String(error));
    const teamPhrase = extractXaiTeamPhrase(error);
    return {
      kind: "auth",
      userMessage: CHATBOT_UNAVAILABLE_USER_MESSAGE,
      provider,
      apiKeyEnv,
      apiKeySuffix,
      errorType: "llm_provider_auth_failure",
      opsSubject: `CRITICAL: ${provider} API Key / Auth Failure`,
      opsBody: `${provider} rejected the API key or authentication during chat request processing.

This prevents the system from generating AI responses for affected model arms.

IMMEDIATE ACTION REQUIRED:
1. Verify the provider API key env var for this site (e.g. XAI_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY)
2. Confirm the key is active and has access to the configured model
3. Rotate the key if it was revoked or leaked

${formatLlmApiKeyIdentityLine(identity)}
${teamPhrase ? `${teamPhrase}\n` : ""}
Error details: ${detail}`,
      throttleKey: "llm_provider_auth_failure",
    };
  }

  if (isLlmProviderCapacityError(error)) {
    const provider = inferLlmProviderFromError(error, modelName);
    const { identity, apiKeyEnv, apiKeySuffix } = llmFailureKeyFields(provider);
    const detail = sanitizeErrorMessage(error instanceof Error ? error.message : String(error));
    return {
      kind: "capacity",
      userMessage: LLM_CAPACITY_USER_MESSAGE,
      provider,
      apiKeyEnv,
      apiKeySuffix,
      errorType: "llm_capacity",
      opsSubject: `WARNING: ${provider} Capacity / High Demand`,
      opsBody: `${provider} reported capacity or high demand during chat request processing.

The user can retry. No OpenAI fallback is configured.

${formatLlmApiKeyIdentityLine(identity)}

Error details: ${detail}`,
      throttleKey: "llm_capacity",
    };
  }

  if (isLlmProviderQuotaError(error) || isLlmProviderRateLimitError(error)) {
    const provider = inferLlmProviderFromError(error, modelName);
    const { identity, apiKeyEnv, apiKeySuffix } = llmFailureKeyFields(provider);
    const ops = quotaOpsAlert(provider, undefined, {
      identity,
      teamPhrase: extractXaiTeamPhrase(error),
    });
    return {
      kind: "quota",
      userMessage: CHATBOT_UNAVAILABLE_USER_MESSAGE,
      provider,
      apiKeyEnv,
      apiKeySuffix,
      errorType: "llm_provider_quota_failure",
      opsSubject: ops.subject,
      opsBody: ops.body,
      throttleKey: "llm_provider_quota_failure",
    };
  }

  return null;
}

/** Best-effort provider label for ops alerts (not shown to users). */
export function inferLlmProviderFromError(error: unknown, modelName?: string): string {
  const message = (error instanceof Error ? error.message : String(error ?? "")).toLowerCase();
  if (message.includes("x.ai") || message.includes("xai") || message.includes("grok")) {
    return "xAI (Grok)";
  }
  if (message.includes("anthropic") || message.includes("claude")) {
    return "Anthropic";
  }
  if (message.includes("openai") || message.includes("gpt-")) {
    return "OpenAI";
  }
  // xAI credit errors often say "Your team <uuid>" with no provider name; Grok is the usual source.
  if (isLlmProviderQuotaError(error) && /(?:^|[^a-z0-9_])your team [0-9a-f-]{36}/i.test(message)) {
    return "xAI (Grok)";
  }
  return inferLlmProviderFromModelName(modelName) ?? "unknown";
}

/**
 * Sanitizes an error message to remove sensitive information
 * @param errorMessage - The error message to sanitize
 * @returns Sanitized error message safe for user-facing output
 */
export function sanitizeErrorMessage(errorMessage: string): string {
  if (!errorMessage || typeof errorMessage !== "string") {
    return "An error occurred";
  }

  let sanitized = errorMessage;

  // Remove sensitive patterns
  for (const pattern of SENSITIVE_PATTERNS) {
    sanitized = sanitized.replace(pattern, (match: string, ...args: unknown[]) => {
      const offset = args[args.length - 2];
      const input = args[args.length - 1];
      if (
        isUuidSensitivePattern(pattern) &&
        typeof offset === "number" &&
        typeof input === "string" &&
        isPreservedXaiTeamUuid(match, offset, input)
      ) {
        return match;
      }
      // URIs often contain `@` credentials; check :// before email.
      if (match.includes("://")) {
        return "[connection-string-redacted]";
      }
      if (match.includes("@")) {
        return "[email-redacted]";
      }
      if (match.length > 20) {
        return "[redacted]";
      }
      return match.substring(0, 4) + "...";
    });
  }

  // Remove common error stack trace indicators
  sanitized = sanitized.replace(/at\s+[^\n]+/g, "");
  sanitized = sanitized.replace(/Error:\s*/g, "");
  sanitized = sanitized.replace(/\s+/g, " ").trim();

  return sanitized || "An error occurred";
}

/**
 * Creates a safe error response for production
 * @param error - The error object
 * @param defaultMessage - Default message if error cannot be safely displayed
 * @returns Safe error message for user-facing output
 */
export function getSafeErrorMessage(
  error: unknown,
  defaultMessage: string = "An error occurred. Please try again later."
): string {
  if (isLlmProviderCapacityError(error)) {
    return LLM_CAPACITY_USER_MESSAGE;
  }

  // Never surface provider credential, quota, or rate-limit failures to end users (dev or prod).
  if (isLlmProviderAuthError(error) || isLlmProviderQuotaError(error) || isLlmProviderRateLimitError(error)) {
    return CHATBOT_UNAVAILABLE_USER_MESSAGE;
  }

  if (isDevelopment()) {
    // In development, show full error details for debugging
    if (error instanceof Error) {
      return error.message || defaultMessage;
    }
    return String(error) || defaultMessage;
  }

  // Production: never return raw provider text, even after sanitization.
  if (looksLikeLlmProviderError(error)) {
    return defaultMessage;
  }

  // In production, sanitize error messages
  if (error instanceof Error) {
    const sanitized = sanitizeErrorMessage(error.message);
    // Only return sanitized message if it's meaningful, otherwise use default
    if (sanitized && sanitized.length > 0 && sanitized !== "An error occurred") {
      return sanitized;
    }
  }

  return defaultMessage;
}

/**
 * Sanitizes error details for logging (removes sensitive info but keeps useful context)
 * @param error - The error object
 * @returns Sanitized error object safe for logging
 */
export function sanitizeErrorForLogging(error: unknown): {
  message: string;
  name?: string;
  code?: string;
  type?: string;
} {
  if (error instanceof Error) {
    return {
      message: sanitizeErrorMessage(error.message),
      name: error.name,
      code: (error as any).code,
      type: error.constructor.name,
    };
  }

  return {
    message: sanitizeErrorMessage(String(error)),
  };
}

/**
 * Checks if an error message contains sensitive information
 * @param errorMessage - The error message to check
 * @returns True if sensitive patterns are detected
 */
export function containsSensitiveInfo(errorMessage: string): boolean {
  if (!errorMessage || typeof errorMessage !== "string") {
    return false;
  }

  return SENSITIVE_PATTERNS.some((pattern) => new RegExp(pattern.source, pattern.flags).test(errorMessage));
}
