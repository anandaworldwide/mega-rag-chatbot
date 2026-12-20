/** @jest-environment node */

import {
  classifyLlmProviderChatFailure,
  CHATBOT_UNAVAILABLE_USER_MESSAGE,
  containsSensitiveInfo,
  getSafeErrorMessage,
  inferLlmProviderFromError,
  isLlmProviderAuthError,
  isLlmProviderCapacityError,
  isLlmProviderHttpServerError,
  isLlmProviderQuotaError,
  isLlmProviderRateLimitError,
  LLM_CAPACITY_USER_MESSAGE,
  sanitizeErrorForLogging,
  sanitizeErrorMessage,
} from "@/utils/server/errorSanitization";
import { isDevelopment } from "@/utils/env";

function restoreEnv(name: string, value: string | undefined) {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

jest.mock("@/utils/env", () => ({
  isDevelopment: jest.fn(() => false),
}));

const mockIsDevelopment = isDevelopment as jest.MockedFunction<typeof isDevelopment>;

describe("errorSanitization LLM provider auth errors", () => {
  test("detects xAI incorrect API key 400", () => {
    const error = new Error('400 "Incorrect API key provided. You can obtain an API key from https://console.x.ai."');
    expect(isLlmProviderAuthError(error)).toBe(true);
    expect(inferLlmProviderFromError(error)).toBe("xAI (Grok)");
  });

  test("detects missing XAI_API_KEY configuration", () => {
    const error = new Error("XAI_API_KEY is required for Grok models but is not set");
    expect(isLlmProviderAuthError(error)).toBe(true);
    expect(inferLlmProviderFromError(error)).toBe("xAI (Grok)");
  });

  test("detects OpenAI invalid_api_key", () => {
    const error = new Error("OpenAI 401 Incorrect API key provided: invalid_api_key");
    expect(isLlmProviderAuthError(error)).toBe(true);
    expect(inferLlmProviderFromError(error)).toBe("OpenAI");
  });

  test("does not treat unrelated errors as auth failures", () => {
    expect(isLlmProviderAuthError(new Error("Pinecone index not found"))).toBe(false);
    expect(isLlmProviderAuthError(new Error("Network timeout"))).toBe(false);
    expect(isLlmProviderAuthError(new Error("authentication_error: session expired"))).toBe(false);
  });

  test("detects Anthropic authentication_error only with API-key cue", () => {
    expect(isLlmProviderAuthError(new Error("authentication_error: invalid x-api-key"))).toBe(true);
    expect(isLlmProviderAuthError(new Error("Anthropic authentication_error"))).toBe(true);
  });

  test("provider-neutral auth text uses the model, else unknown", () => {
    const error = new Error("401 Incorrect API key provided");
    expect(inferLlmProviderFromError(error)).toBe("unknown");
    expect(inferLlmProviderFromError(error, "grok-4")).toBe("xAI (Grok)");
    expect(inferLlmProviderFromError(error, "claude-sonnet-4")).toBe("Anthropic");
    expect(inferLlmProviderFromError(error, "gpt-4.1-mini")).toBe("OpenAI");
    expect(inferLlmProviderFromError(error, "mystery-local-model")).toBe("unknown");
  });

  test("getSafeErrorMessage never returns raw API key errors", () => {
    const error = new Error('400 "Incorrect API key provided. You can obtain an API key from https://console.x.ai."');
    expect(getSafeErrorMessage(error)).toBe(CHATBOT_UNAVAILABLE_USER_MESSAGE);
  });
});

describe("errorSanitization LLM provider quota errors", () => {
  test("detects xAI credits / spending limit 403", () => {
    const error = new Error(
      '403 "Your team 9bd216ec-d39a-4422-81a3-5a0f430a2d56 has either used all available credits or reached its monthly spending limit. To continue making API requests, please purchase more credits or raise your spending limit."'
    );
    expect(isLlmProviderQuotaError(error)).toBe(true);
    expect(isLlmProviderAuthError(error)).toBe(false);
    expect(inferLlmProviderFromError(error)).toBe("xAI (Grok)");
  });

  test("getSafeErrorMessage never returns raw quota / team id errors", () => {
    const error = new Error(
      '403 "Your team 9bd216ec-d39a-4422-81a3-5a0f430a2d56 has either used all available credits or reached its monthly spending limit."'
    );
    expect(getSafeErrorMessage(error)).toBe(CHATBOT_UNAVAILABLE_USER_MESSAGE);
  });

  test("does not treat unrelated 403s as quota failures", () => {
    expect(isLlmProviderQuotaError(new Error('403 "Forbidden"'))).toBe(false);
  });

  test("detects nested xAI 403 credit text when the top message is only Forbidden", () => {
    const error = Object.assign(new Error("403 Forbidden"), {
      status: 403,
      error: {
        message:
          "Your team 9bd216ec-d39a-4422-81a3-5a0f430a2d56 has either used all available credits or reached its monthly spending limit.",
      },
    });
    expect(isLlmProviderQuotaError(error)).toBe(true);
    expect(classifyLlmProviderChatFailure(error)?.kind).toBe("quota");
    expect(classifyLlmProviderChatFailure(error)?.userMessage).toBe(CHATBOT_UNAVAILABLE_USER_MESSAGE);
  });

  test("detects rate limit / 429 as rate-limit class", () => {
    expect(isLlmProviderRateLimitError(new Error("429 Too Many Requests"))).toBe(true);
    expect(isLlmProviderRateLimitError(new Error("OpenAI rate_limit exceeded"))).toBe(true);
  });

  test("provider-neutral quota text uses the model, else unknown", () => {
    const error = new Error("429 You exceeded your current quota");
    expect(inferLlmProviderFromError(error)).toBe("unknown");
    expect(inferLlmProviderFromError(error, "grok-4")).toBe("xAI (Grok)");
    expect(inferLlmProviderFromError(error, "mystery-local-model")).toBe("unknown");
  });
});

describe("isLlmProviderCapacityError", () => {
  test("matches resource-exhausted code with no HTTP status", () => {
    const error = Object.assign(new Error("provider busy"), { code: "resource-exhausted" });
    expect(isLlmProviderCapacityError(error)).toBe(true);
    expect((error as { status?: number }).status).toBeUndefined();
  });

  test("matches nested xAI SSE payload with server_error and capacity text", () => {
    const error = Object.assign(new Error("The model is currently at capacity due to high demand"), {
      error: { code: "resource-exhausted", type: "server_error" },
    });
    expect(isLlmProviderCapacityError(error)).toBe(true);
  });

  test("matches at capacity / high demand text", () => {
    expect(isLlmProviderCapacityError(new Error("The model is currently at capacity"))).toBe(true);
    expect(isLlmProviderCapacityError(new Error("Unavailable due to high demand"))).toBe(true);
  });

  test("matches HTTP 503 and 529", () => {
    const unavailable = Object.assign(new Error("Service Unavailable"), { status: 503 });
    const overloaded = Object.assign(new Error("Overloaded"), { status: 529 });
    expect(isLlmProviderCapacityError(unavailable)).toBe(true);
    expect(isLlmProviderCapacityError(overloaded)).toBe(true);
  });

  test("does not treat auth or quota errors as capacity", () => {
    expect(isLlmProviderCapacityError(new Error('400 "Incorrect API key provided."'))).toBe(false);
    expect(
      isLlmProviderCapacityError(
        new Error("Your team 9bd216ec-d39a-4422-81a3-5a0f430a2d56 has used all available credits")
      )
    ).toBe(false);
  });
});

describe("isLlmProviderHttpServerError", () => {
  test("matches numeric HTTP 5xx status only", () => {
    expect(isLlmProviderHttpServerError(Object.assign(new Error("upstream"), { status: 500 }))).toBe(true);
    expect(isLlmProviderHttpServerError(Object.assign(new Error("bad gateway"), { status: 502 }))).toBe(true);
    expect(isLlmProviderHttpServerError(Object.assign(new Error("gateway timeout"), { status: 504 }))).toBe(true);
    expect(isLlmProviderHttpServerError(Object.assign(new Error("unavailable"), { status: 503 }))).toBe(true);
  });

  test("reads status from a wrapped cause", () => {
    const cause = Object.assign(new Error("Internal Server Error"), { status: 500 });
    expect(isLlmProviderHttpServerError(Object.assign(new Error("ChatOpenAI failed"), { cause }))).toBe(true);
  });

  test("does not match 5xx-like numbers in text when status is missing", () => {
    expect(isLlmProviderHttpServerError(new Error("used 500 tokens"))).toBe(false);
    expect(isLlmProviderHttpServerError(new Error("status 503"))).toBe(false);
    expect(isLlmProviderHttpServerError(new Error("HTTP 502 Bad Gateway"))).toBe(false);
    expect(isLlmProviderHttpServerError(new Error("id 504"))).toBe(false);
  });

  test("does not match 4xx status", () => {
    expect(isLlmProviderHttpServerError(Object.assign(new Error("bad request"), { status: 400 }))).toBe(false);
    expect(isLlmProviderHttpServerError(Object.assign(new Error("rate limited"), { status: 429 }))).toBe(false);
  });
});

describe("classifyLlmProviderChatFailure", () => {
  test("classifies auth failures with generic user message and ops plan", () => {
    const error = new Error('400 "Incorrect API key provided. You can obtain an API key from https://console.x.ai."');
    const plan = classifyLlmProviderChatFailure(error);
    expect(plan).toEqual(
      expect.objectContaining({
        kind: "auth",
        userMessage: CHATBOT_UNAVAILABLE_USER_MESSAGE,
        provider: "xAI (Grok)",
        errorType: "llm_provider_auth_failure",
        throttleKey: "llm_provider_auth_failure",
      })
    );
    expect(plan?.opsSubject).toContain("API Key");
    expect(plan?.opsBody).toContain("console.x.ai");
  });

  test("classifies quota failures before bare messaging leaks", () => {
    const error = new Error(
      '403 "Your team 9bd216ec-d39a-4422-81a3-5a0f430a2d56 has either used all available credits or reached its monthly spending limit."'
    );
    const plan = classifyLlmProviderChatFailure(error);
    expect(plan).toEqual(
      expect.objectContaining({
        kind: "quota",
        userMessage: CHATBOT_UNAVAILABLE_USER_MESSAGE,
        provider: "xAI (Grok)",
        errorType: "llm_provider_quota_failure",
        throttleKey: "llm_provider_quota_failure",
      })
    );
  });

  test("quota ops email names failure type, site, UTC, next step, team id, and key suffix", () => {
    const prev = {
      SITE_ID: process.env.SITE_ID,
      VERCEL_URL: process.env.VERCEL_URL,
      VERCEL_PROJECT_PRODUCTION_URL: process.env.VERCEL_PROJECT_PRODUCTION_URL,
      NEXT_PUBLIC_BASE_URL: process.env.NEXT_PUBLIC_BASE_URL,
      XAI_API_KEY: process.env.XAI_API_KEY,
    };
    process.env.SITE_ID = "test-public";
    process.env.VERCEL_PROJECT_PRODUCTION_URL = "https://chat.example.test";
    delete process.env.NEXT_PUBLIC_BASE_URL;
    delete process.env.VERCEL_URL;
    process.env.XAI_API_KEY = "xai-quota-test-key-1234";
    try {
      const question = "How do I meditate?";
      const secret = "sk-live-super-secret-quota-key-1234567890";
      const teamId = "9bd216ec-d39a-4422-81a3-5a0f430a2d56";
      const error = new Error(
        `403 "Your team ${teamId} has either used all available credits or reached its monthly spending limit." question=${question} ${secret}`
      );
      const plan = classifyLlmProviderChatFailure(error);
      expect(plan?.opsSubject).toBe("provider credit or quota exhausted (xAI (Grok))");
      expect(plan?.opsBody).toContain("Failure type: provider credit or quota exhausted (xAI (Grok))");
      expect(plan?.opsBody).toContain("Site: test-public (chat.example.test)");
      expect(plan?.opsBody).toMatch(/Time \(UTC\): \d{4}-\d{2}-\d{2}T/);
      expect(plan?.opsBody).toContain("Next step: Add credits or raise the spending limit for xAI (Grok).");
      expect(plan?.opsBody).toContain(`Your team ${teamId}`);
      expect(plan?.opsBody).toContain("API key env var: XAI_API_KEY (...1234)");
      expect(plan?.apiKeyEnv).toBe("XAI_API_KEY");
      expect(plan?.apiKeySuffix).toBe("...1234");
      expect(plan?.opsBody).not.toContain(question);
      expect(plan?.opsBody).not.toContain(secret);
      expect(plan?.opsBody).not.toContain("xai-quota-test-key-1234");
      expect(plan?.opsSubject).not.toContain(question);
    } finally {
      restoreEnv("SITE_ID", prev.SITE_ID);
      restoreEnv("VERCEL_URL", prev.VERCEL_URL);
      restoreEnv("VERCEL_PROJECT_PRODUCTION_URL", prev.VERCEL_PROJECT_PRODUCTION_URL);
      restoreEnv("NEXT_PUBLIC_BASE_URL", prev.NEXT_PUBLIC_BASE_URL);
      restoreEnv("XAI_API_KEY", prev.XAI_API_KEY);
    }
  });

  test("auth ops email names xAI env var and last 4 characters", () => {
    const prev = process.env.XAI_API_KEY;
    process.env.XAI_API_KEY = "xai-auth-test-key-9876";
    try {
      const error = new Error('400 "Incorrect API key provided. You can obtain an API key from https://console.x.ai."');
      const plan = classifyLlmProviderChatFailure(error);
      expect(plan?.apiKeyEnv).toBe("XAI_API_KEY");
      expect(plan?.apiKeySuffix).toBe("...9876");
      expect(plan?.opsBody).toContain("API key env var: XAI_API_KEY (...9876)");
      expect(plan?.opsBody).toContain("console.x.ai");
      expect(plan?.opsBody).not.toContain("xai-auth-test-key-9876");
    } finally {
      restoreEnv("XAI_API_KEY", prev);
    }
  });

  test("Grok model with provider-neutral 401 uses XAI_API_KEY, not OPENAI_API_KEY", () => {
    const prevXai = process.env.XAI_API_KEY;
    const prevOpenAi = process.env.OPENAI_API_KEY;
    process.env.XAI_API_KEY = "xai-grok-neutral-key-2468";
    process.env.OPENAI_API_KEY = "sk-should-not-be-used-9999";
    try {
      const plan = classifyLlmProviderChatFailure(new Error("401 Incorrect API key provided"), "grok-4");
      expect(plan?.provider).toBe("xAI (Grok)");
      expect(plan?.apiKeyEnv).toBe("XAI_API_KEY");
      expect(plan?.apiKeySuffix).toBe("...2468");
      expect(plan?.opsBody).toContain("API key env var: XAI_API_KEY (...2468)");
      expect(plan?.opsBody).not.toMatch(/API key env var: OPENAI_API_KEY/);
      expect(plan?.opsBody).not.toContain("sk-should-not-be-used-9999");
      expect(plan?.opsBody).not.toContain("...9999");
    } finally {
      restoreEnv("XAI_API_KEY", prevXai);
      restoreEnv("OPENAI_API_KEY", prevOpenAi);
    }
  });

  test("unknown model with provider-neutral 401 uses unknown and does not read OPENAI_API_KEY", () => {
    const prevOpenAi = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "sk-should-not-be-read-9999";
    try {
      const plan = classifyLlmProviderChatFailure(new Error("401 Incorrect API key provided"), "mystery-local-model");
      expect(plan?.provider).toBe("unknown");
      expect(plan?.apiKeyEnv).toBe("unknown");
      expect(plan?.apiKeySuffix).toBe("unset");
      expect(plan?.opsSubject).toContain("unknown");
      expect(plan?.opsBody).toContain("API key env var: unknown (unset)");
      expect(plan?.opsBody).not.toMatch(/API key env var: OPENAI_API_KEY/);
      expect(plan?.opsBody).not.toContain("sk-should-not-be-read-9999");
      expect(plan?.opsBody).not.toContain("...9999");
    } finally {
      restoreEnv("OPENAI_API_KEY", prevOpenAi);
    }
  });

  test("Anthropic model with x-api-key auth error uses ANTHROPIC_API_KEY", () => {
    const prev = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "sk-ant-test-key-value-7777";
    try {
      const plan = classifyLlmProviderChatFailure(
        new Error("authentication_error: invalid x-api-key"),
        "claude-sonnet-4"
      );
      expect(plan?.provider).toBe("Anthropic");
      expect(plan?.apiKeyEnv).toBe("ANTHROPIC_API_KEY");
      expect(plan?.apiKeySuffix).toBe("...7777");
      expect(plan?.opsBody).toContain("API key env var: ANTHROPIC_API_KEY (...7777)");
      expect(plan?.opsBody).not.toContain("sk-ant-test-key-value-7777");
    } finally {
      restoreEnv("ANTHROPIC_API_KEY", prev);
    }
  });

  test("auth ops email names OpenAI env var and last 4 characters", () => {
    const prev = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "sk-openai-auth-key-4321";
    try {
      const error = new Error("OpenAI 401 Incorrect API key provided: invalid_api_key");
      const plan = classifyLlmProviderChatFailure(error);
      expect(plan?.provider).toBe("OpenAI");
      expect(plan?.apiKeyEnv).toBe("OPENAI_API_KEY");
      expect(plan?.apiKeySuffix).toBe("...4321");
      expect(plan?.opsBody).toContain("API key env var: OPENAI_API_KEY (...4321)");
      expect(plan?.opsBody).not.toContain("sk-openai-auth-key-4321");
    } finally {
      restoreEnv("OPENAI_API_KEY", prev);
    }
  });

  test("ops copy uses unset and short when the key is missing or too small", () => {
    const prevXai = process.env.XAI_API_KEY;
    const prevOpenAi = process.env.OPENAI_API_KEY;
    try {
      delete process.env.XAI_API_KEY;
      const xaiPlan = classifyLlmProviderChatFailure(
        new Error('400 "Incorrect API key provided. You can obtain an API key from https://console.x.ai."')
      );
      expect(xaiPlan?.apiKeySuffix).toBe("unset");
      expect(xaiPlan?.opsBody).toContain("API key env var: XAI_API_KEY (unset)");

      process.env.OPENAI_API_KEY = "tiny";
      const openaiPlan = classifyLlmProviderChatFailure(
        new Error("OpenAI 401 Incorrect API key provided: invalid_api_key")
      );
      expect(openaiPlan?.apiKeySuffix).toBe("short");
      expect(openaiPlan?.opsBody).toContain("API key env var: OPENAI_API_KEY (short)");
      expect(openaiPlan?.opsBody).not.toContain("tiny");
    } finally {
      restoreEnv("XAI_API_KEY", prevXai);
      restoreEnv("OPENAI_API_KEY", prevOpenAi);
    }
  });

  test("classifies 429 as quota/rate-limit with generic user message", () => {
    const plan = classifyLlmProviderChatFailure(new Error("429 rate_limit exceeded"));
    expect(plan).toEqual(
      expect.objectContaining({
        kind: "quota",
        userMessage: CHATBOT_UNAVAILABLE_USER_MESSAGE,
        errorType: "llm_provider_quota_failure",
      })
    );
  });

  test("returns null for unrelated errors", () => {
    expect(classifyLlmProviderChatFailure(new Error("Pinecone timeout"))).toBeNull();
  });

  test("classifies resource-exhausted with no status as capacity", () => {
    const error = Object.assign(new Error("busy"), { code: "resource-exhausted" });
    const plan = classifyLlmProviderChatFailure(error);
    expect(plan).toEqual(
      expect.objectContaining({
        kind: "capacity",
        userMessage: LLM_CAPACITY_USER_MESSAGE,
        errorType: "llm_capacity",
      })
    );
  });

  test("classifies 503 capacity separately from auth and quota", () => {
    const error = Object.assign(new Error("Service Unavailable"), { status: 503 });
    expect(classifyLlmProviderChatFailure(error)?.kind).toBe("capacity");
    expect(classifyLlmProviderChatFailure(new Error('400 "Incorrect API key provided."'))?.kind).toBe("auth");
    expect(
      classifyLlmProviderChatFailure(
        new Error("Your team 9bd216ec-d39a-4422-81a3-5a0f430a2d56 has used all available credits")
      )?.kind
    ).toBe("quota");
  });
});

describe("getSafeErrorMessage production provider text", () => {
  beforeEach(() => {
    mockIsDevelopment.mockReturnValue(false);
  });

  test("returns the busy message for capacity errors", () => {
    const error = Object.assign(new Error("The model is currently at capacity due to high demand"), {
      code: "resource-exhausted",
    });
    expect(getSafeErrorMessage(error)).toBe(LLM_CAPACITY_USER_MESSAGE);
    expect(getSafeErrorMessage(error)).not.toContain("high demand");
  });

  test("does not return raw unknown provider text in production", () => {
    const error = Object.assign(new Error("xAI mystery failure xyz-secret-trace"), {
      type: "server_error",
      status: 500,
    });
    const safe = getSafeErrorMessage(error, "An error occurred. Please try again later.");
    expect(safe).toBe("An error occurred. Please try again later.");
    expect(safe).not.toContain("mystery");
    expect(safe).not.toContain("xyz-secret-trace");
  });
});

describe("sanitizeErrorMessage / containsSensitiveInfo", () => {
  test("redacts API keys, JWTs, Mongo URIs, and AWS access keys", () => {
    const message =
      "fail sk-abcdefghijklmnopqrstuvwxyz0123456789 token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig mongodb://user:pass@host/db AKIAIOSFODNN7EXAMPLE";
    const sanitized = sanitizeErrorMessage(message);
    expect(sanitized).not.toMatch(/sk-[a-zA-Z0-9]{32,}/);
    expect(sanitized).not.toContain("mongodb://user:pass@host/db");
    expect(sanitized).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(sanitized).toMatch(/\[redacted\]|\[connection-string-redacted\]/);
  });

  test("containsSensitiveInfo is stable across repeated calls", () => {
    const message = "secret key sk-abcdefghijklmnopqrstuvwxyz0123456789 leaked";
    expect(containsSensitiveInfo(message)).toBe(true);
    expect(containsSensitiveInfo(message)).toBe(true);
    expect(containsSensitiveInfo("benign timeout")).toBe(false);
    expect(containsSensitiveInfo("benign timeout")).toBe(false);
  });

  test("sanitizeErrorForLogging strips sensitive values from Error and non-Error throwables", () => {
    const fromError = sanitizeErrorForLogging(new Error("OpenAI key sk-abcdefghijklmnopqrstuvwxyz0123456789 failed"));
    expect(fromError.message).not.toMatch(/sk-[a-zA-Z0-9]{32,}/);
    const fromString = sanitizeErrorForLogging("postgres://u:p@localhost/db boom");
    expect(fromString.message).toContain("[connection-string-redacted]");
  });

  test("keeps Your team UUID and safe key suffix while redacting other secrets", () => {
    const teamId = "9bd216ec-d39a-4422-81a3-5a0f430a2d56";
    const pineconeKey = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const openaiKey = "sk-abcdefghijklmnopqrstuvwxyz0123456789abcd";
    const bearer = `Bearer ${"t".repeat(24)}`;
    const message =
      `Your team ${teamId} failed index=${pineconeKey} ${openaiKey} ${bearer} ` +
      `API key env var: XAI_API_KEY (...1234)`;
    const sanitized = sanitizeErrorMessage(message);
    expect(sanitized).toContain(`Your team ${teamId}`);
    expect(sanitized).toContain("API key env var: XAI_API_KEY (...1234)");
    expect(sanitized).not.toContain(pineconeKey);
    expect(sanitized).not.toContain(openaiKey);
    expect(sanitized).not.toContain("t".repeat(24));
  });

  test("keeps Your team UUID with case-insensitive prefix matching", () => {
    const teamId = "9bd216ec-d39a-4422-81a3-5a0f430a2d56";
    expect(sanitizeErrorMessage(`YOUR TEAM ${teamId} reached its spending limit`)).toContain(`YOUR TEAM ${teamId}`);
  });

  test("still redacts a UUID that is not immediately after Your team", () => {
    const otherId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const sanitized = sanitizeErrorMessage(`team id ${otherId} is a Pinecone key`);
    expect(sanitized).not.toContain(otherId);
    expect(sanitized).toContain("[redacted]");
  });

  test("redacts notYour team UUID and keeps a word-bounded Your team UUID", () => {
    const teamId = "9bd216ec-d39a-4422-81a3-5a0f430a2d56";
    const glued = sanitizeErrorMessage(`notYour team ${teamId} reached its spending limit`);
    expect(glued).not.toContain(teamId);
    expect(glued).toContain("[redacted]");

    const bounded = sanitizeErrorMessage(`Your team ${teamId} reached its spending limit`);
    expect(bounded).toContain(`Your team ${teamId}`);
  });
});
