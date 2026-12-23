/** @jest-environment node */

import {
  attachLlmCallModel,
  formatLlmApiKeyIdentityLine,
  formatLlmApiKeySuffix,
  getLlmApiKeyIdentity,
  inferLlmProviderFromModelName,
  readLlmCallModel,
  resolveLlmApiKeyEnvVar,
  UNKNOWN_LLM_API_KEY_ENV,
} from "@/utils/server/llmApiKeyIdentity";

function restoreEnv(name: string, value: string | undefined) {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

describe("formatLlmApiKeySuffix", () => {
  test("returns last 4 characters with ellipsis for keys of length 8 or more", () => {
    const key = "xai-secret-prefix-value-1234";
    expect(formatLlmApiKeySuffix(key)).toBe("...1234");
    expect(formatLlmApiKeySuffix(key)).not.toContain("xai-secret");
    expect(formatLlmApiKeySuffix(key)).not.toContain("prefix");
    expect(formatLlmApiKeySuffix(key).replace("...", "")).toHaveLength(4);
    expect(key.includes(formatLlmApiKeySuffix(key))).toBe(false);
  });

  test("returns unset for missing, empty, or whitespace values", () => {
    expect(formatLlmApiKeySuffix(undefined)).toBe("unset");
    expect(formatLlmApiKeySuffix(null)).toBe("unset");
    expect(formatLlmApiKeySuffix("")).toBe("unset");
    expect(formatLlmApiKeySuffix("   ")).toBe("unset");
  });

  test("returns short for trimmed values under 8 characters and does not echo them", () => {
    expect(formatLlmApiKeySuffix("1234567")).toBe("short");
    expect(formatLlmApiKeySuffix("abc")).toBe("short");
    expect(formatLlmApiKeySuffix("  abcd  ")).toBe("short");
    expect(formatLlmApiKeySuffix("1234567")).not.toContain("1234567");
  });

  test("uses last 4 of an 8-character key and does not return the prefix", () => {
    expect(formatLlmApiKeySuffix("abcdEFGH")).toBe("...EFGH");
    expect(formatLlmApiKeySuffix("abcdEFGH")).not.toContain("abcd");
  });
});

describe("inferLlmProviderFromModelName", () => {
  test("maps Grok, Claude, and GPT model ids", () => {
    expect(inferLlmProviderFromModelName("grok-4")).toBe("xAI (Grok)");
    expect(inferLlmProviderFromModelName("claude-sonnet-4")).toBe("Anthropic");
    expect(inferLlmProviderFromModelName("gpt-4.1-mini")).toBe("OpenAI");
  });

  test("returns undefined when the model id is missing or unknown", () => {
    expect(inferLlmProviderFromModelName(undefined)).toBeUndefined();
    expect(inferLlmProviderFromModelName("")).toBeUndefined();
    expect(inferLlmProviderFromModelName("mystery-local-model")).toBeUndefined();
  });
});

describe("resolveLlmApiKeyEnvVar", () => {
  test("maps chat providers used by /api/chat/v1", () => {
    expect(resolveLlmApiKeyEnvVar("xAI (Grok)")).toBe("XAI_API_KEY");
    expect(resolveLlmApiKeyEnvVar("OpenAI")).toBe("OPENAI_API_KEY");
    expect(resolveLlmApiKeyEnvVar("Anthropic")).toBe("ANTHROPIC_API_KEY");
  });

  test("uses the model when the provider label has no name", () => {
    expect(resolveLlmApiKeyEnvVar("unknown", "grok-4")).toBe("XAI_API_KEY");
    expect(resolveLlmApiKeyEnvVar("unknown", "claude-sonnet-4")).toBe("ANTHROPIC_API_KEY");
    expect(resolveLlmApiKeyEnvVar("unknown", "gpt-4.1-mini")).toBe("OPENAI_API_KEY");
  });

  test("returns unknown and does not guess OPENAI_API_KEY", () => {
    expect(resolveLlmApiKeyEnvVar("LLM provider")).toBe(UNKNOWN_LLM_API_KEY_ENV);
    expect(resolveLlmApiKeyEnvVar("unknown")).toBe(UNKNOWN_LLM_API_KEY_ENV);
    expect(resolveLlmApiKeyEnvVar("unknown", "mystery-local-model")).toBe(UNKNOWN_LLM_API_KEY_ENV);
  });
});

describe("getLlmApiKeyIdentity", () => {
  const original = {
    XAI_API_KEY: process.env.XAI_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  };

  afterEach(() => {
    restoreEnv("XAI_API_KEY", original.XAI_API_KEY);
    restoreEnv("OPENAI_API_KEY", original.OPENAI_API_KEY);
    restoreEnv("ANTHROPIC_API_KEY", original.ANTHROPIC_API_KEY);
  });

  test("reads the xAI key suffix from XAI_API_KEY", () => {
    process.env.XAI_API_KEY = "xai-test-key-value-9876";
    expect(getLlmApiKeyIdentity("xAI (Grok)")).toEqual({
      envVar: "XAI_API_KEY",
      suffix: "...9876",
    });
  });

  test("reads the OpenAI key suffix from OPENAI_API_KEY", () => {
    process.env.OPENAI_API_KEY = "sk-test-openai-key-4321";
    expect(getLlmApiKeyIdentity("OpenAI")).toEqual({
      envVar: "OPENAI_API_KEY",
      suffix: "...4321",
    });
  });

  test("formatLlmApiKeyIdentityLine keeps env var name and suffix", () => {
    const line = formatLlmApiKeyIdentityLine({ envVar: "XAI_API_KEY", suffix: "...1234" });
    expect(line).toBe("API key env var: XAI_API_KEY (...1234)");
  });

  test("does not read OPENAI_API_KEY when the provider is unknown", () => {
    process.env.OPENAI_API_KEY = "sk-should-not-be-read-9999";
    expect(getLlmApiKeyIdentity("unknown")).toEqual({
      envVar: UNKNOWN_LLM_API_KEY_ENV,
      suffix: "unset",
    });
    expect(formatLlmApiKeyIdentityLine(getLlmApiKeyIdentity("unknown"))).toBe("API key env var: unknown (unset)");
  });
});

describe("attachLlmCallModel", () => {
  test("stores and reads the model on an Error object", () => {
    const error = attachLlmCallModel(new Error("401 Incorrect API key provided"), "grok-4");
    expect(readLlmCallModel(error)).toBe("grok-4");
  });

  test("returns undefined when the model was not attached", () => {
    expect(readLlmCallModel(new Error("401 Incorrect API key provided"))).toBeUndefined();
    expect(readLlmCallModel("plain string")).toBeUndefined();
  });
});
