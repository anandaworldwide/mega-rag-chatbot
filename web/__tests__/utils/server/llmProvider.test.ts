/** @jest-environment node */

jest.mock("@langchain/openai", () => ({
  ChatOpenAI: jest.fn().mockImplementation((opts) => ({ provider: "openai", opts })),
}));

jest.mock("@langchain/anthropic", () => ({
  ChatAnthropic: jest.fn().mockImplementation((opts) => ({ provider: "anthropic", opts })),
}));

import { ChatOpenAI } from "@langchain/openai";
import { ChatAnthropic } from "@langchain/anthropic";
import {
  anthropicSupportsSamplingTemperature,
  getChatModel,
  grokSupportsReasoningEffort,
  isAnthropicModel,
  isGrokModel,
  resolveGrokReasoningEffort,
} from "@/utils/server/llmProvider";

describe("llmProvider", () => {
  const originalAnthropicKey = process.env.ANTHROPIC_API_KEY;
  const originalXaiKey = process.env.XAI_API_KEY;
  const originalGrokEffort = process.env.GROK_REASONING_EFFORT;

  afterEach(() => {
    process.env.ANTHROPIC_API_KEY = originalAnthropicKey;
    process.env.XAI_API_KEY = originalXaiKey;
    process.env.GROK_REASONING_EFFORT = originalGrokEffort;
    jest.clearAllMocks();
  });

  test("isAnthropicModel detects Claude model ids", () => {
    expect(isAnthropicModel("claude-fable-5")).toBe(true);
    expect(isAnthropicModel("Claude-Sonnet-5")).toBe(true);
    expect(isAnthropicModel("gpt-4o")).toBe(false);
    expect(isAnthropicModel("grok-4.5")).toBe(false);
  });

  test("isGrokModel detects Grok model ids", () => {
    expect(isGrokModel("grok-4.5")).toBe(true);
    expect(isGrokModel("grok-4.20-0309-non-reasoning")).toBe(true);
    expect(isGrokModel("Grok-Build")).toBe(true);
    expect(isGrokModel("gpt-4o")).toBe(false);
  });

  test("grokSupportsReasoningEffort is false for grok-4.20-0309-non-reasoning", () => {
    expect(grokSupportsReasoningEffort("grok-4.20-0309-non-reasoning")).toBe(false);
    expect(grokSupportsReasoningEffort("grok-4.5")).toBe(true);
  });

  test("anthropicSupportsSamplingTemperature is false for Fable/Mythos/Opus 4.7+", () => {
    expect(anthropicSupportsSamplingTemperature("claude-fable-5")).toBe(false);
    expect(anthropicSupportsSamplingTemperature("claude-mythos-5")).toBe(false);
    expect(anthropicSupportsSamplingTemperature("claude-opus-4-8")).toBe(false);
    expect(anthropicSupportsSamplingTemperature("claude-sonnet-5")).toBe(true);
  });

  test("getChatModel returns ChatOpenAI for GPT models", () => {
    const model = getChatModel({ model: "gpt-4o", temperature: 0.4, streaming: true });
    expect(ChatOpenAI).toHaveBeenCalled();
    expect(model).toEqual(
      expect.objectContaining({
        provider: "openai",
        opts: expect.objectContaining({ model: "gpt-4o", temperature: 0.4, streaming: true }),
      })
    );
    expect((ChatOpenAI as unknown as jest.Mock).mock.calls[0][0].modelKwargs).toBeUndefined();
  });

  test("getChatModel passes gpt-6-luna extras through modelKwargs", () => {
    getChatModel({ model: "gpt-6-luna", temperature: 0.3, streaming: true, maxTokens: 128 });
    expect(ChatOpenAI).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "gpt-6-luna",
        temperature: 0.3,
        streaming: true,
        modelKwargs: { reasoning_effort: "none", max_completion_tokens: 128 },
      })
    );
    const call = (ChatOpenAI as unknown as jest.Mock).mock.calls[0][0];
    expect(call.maxTokens).toBeUndefined();
    expect(call.maxCompletionTokens).toBeUndefined();
  });

  test("getChatModel routes Grok to xAI with low reasoning effort by default", () => {
    process.env.XAI_API_KEY = "xai-test-key";
    delete process.env.GROK_REASONING_EFFORT;
    getChatModel({ model: "grok-4.5", temperature: 0.3, streaming: true });
    expect(ChatOpenAI).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "grok-4.5",
        temperature: 0.3,
        streaming: true,
        apiKey: "xai-test-key",
        configuration: { baseURL: "https://api.x.ai/v1" },
        modelKwargs: { reasoning_effort: "low" },
      })
    );
  });

  test("getChatModel passes x-grok-conv-id when promptCacheKey is set", () => {
    process.env.XAI_API_KEY = "xai-test-key";
    getChatModel({
      model: "grok-4.5",
      temperature: 0.3,
      streaming: true,
      promptCacheKey: "ananda-public",
    });
    expect(ChatOpenAI).toHaveBeenCalledWith(
      expect.objectContaining({
        configuration: {
          baseURL: "https://api.x.ai/v1",
          defaultHeaders: { "x-grok-conv-id": "ananda-public" },
        },
      })
    );
  });

  test("resolveGrokReasoningEffort respects GROK_REASONING_EFFORT env", () => {
    process.env.GROK_REASONING_EFFORT = "medium";
    expect(resolveGrokReasoningEffort()).toBe("medium");
  });

  test("getChatModel adds service_tier priority for Grok through modelKwargs", () => {
    process.env.XAI_API_KEY = "xai-test-key";
    getChatModel({
      model: "grok-4.5",
      temperature: 0.3,
      streaming: true,
      serviceTier: "priority",
    });
    expect(ChatOpenAI).toHaveBeenCalledWith(
      expect.objectContaining({
        modelKwargs: { reasoning_effort: "low", service_tier: "priority" },
      })
    );
  });

  test("getChatModel omits reasoning_effort for grok-4.20-0309-non-reasoning", () => {
    process.env.XAI_API_KEY = "xai-test-key";
    getChatModel({
      model: "grok-4.20-0309-non-reasoning",
      temperature: 0.4,
      streaming: true,
    });
    const call = (ChatOpenAI as unknown as jest.Mock).mock.calls[0][0];
    expect(call.model).toBe("grok-4.20-0309-non-reasoning");
    expect(call.modelKwargs.reasoning_effort).toBeUndefined();
  });

  test("getChatModel keeps service_tier when grok-4.20-0309-non-reasoning omits reasoning_effort", () => {
    process.env.XAI_API_KEY = "xai-test-key";
    getChatModel({
      model: "grok-4.20-0309-non-reasoning",
      temperature: 0.4,
      streaming: true,
      serviceTier: "priority",
    });
    expect(ChatOpenAI).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "grok-4.20-0309-non-reasoning",
        modelKwargs: { service_tier: "priority" },
      })
    );
  });

  test("getChatModel throws when Grok is requested without XAI_API_KEY", () => {
    delete process.env.XAI_API_KEY;
    expect(() => getChatModel({ model: "grok-4.5", temperature: 0.3 })).toThrow(/XAI_API_KEY is required/);
  });

  test("getChatModel omits temperature for Claude Fable 5", () => {
    process.env.ANTHROPIC_API_KEY = "sk-test-anthropic";
    getChatModel({ model: "claude-fable-5", temperature: 0.4, streaming: true });
    expect(ChatAnthropic).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "claude-fable-5",
        streaming: true,
        anthropicApiKey: "sk-test-anthropic",
      })
    );
    const call = (ChatAnthropic as unknown as jest.Mock).mock.calls[0][0];
    expect(call.temperature).toBeUndefined();
  });

  test("getChatModel passes temperature for Claude models that still support sampling", () => {
    process.env.ANTHROPIC_API_KEY = "sk-test-anthropic";
    getChatModel({ model: "claude-sonnet-5", temperature: 0.4, streaming: true });
    expect(ChatAnthropic).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "claude-sonnet-5",
        temperature: 0.4,
        streaming: true,
      })
    );
  });

  test("getChatModel throws when Claude is requested without ANTHROPIC_API_KEY", () => {
    delete process.env.ANTHROPIC_API_KEY;
    expect(() => getChatModel({ model: "claude-fable-5", temperature: 0.4 })).toThrow(
      /ANTHROPIC_API_KEY is required/
    );
  });
});
