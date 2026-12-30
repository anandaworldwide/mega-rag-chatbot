/** @jest-environment node */

import {
  estimateModelCostUsd,
  getModelTokenRatesUsdPerMillion,
  grokSupportsReasoningEffort,
  isGrokModel,
} from "@/utils/server/llmModelIds";

describe("llmModelIds Grok capabilities", () => {
  test("isGrokModel matches grok-4.20-0309-non-reasoning", () => {
    expect(isGrokModel("grok-4.20-0309-non-reasoning")).toBe(true);
    expect(isGrokModel("grok-4.5")).toBe(true);
  });

  test("grokSupportsReasoningEffort is false for models that reject the field", () => {
    expect(grokSupportsReasoningEffort("grok-4.20-0309-non-reasoning")).toBe(false);
    expect(grokSupportsReasoningEffort("grok-4.20-beta-non-reasoning")).toBe(false);
    expect(grokSupportsReasoningEffort("grok-4.5")).toBe(true);
    expect(grokSupportsReasoningEffort("grok-4")).toBe(true);
  });

  test("stores official grok-4.20-0309-non-reasoning rates", () => {
    expect(getModelTokenRatesUsdPerMillion("grok-4.20-0309-non-reasoning")).toEqual({
      input: 1.25,
      cached: 0.2,
      output: 2.5,
    });
    expect(getModelTokenRatesUsdPerMillion("grok-4.5")).toBeUndefined();
  });

  test("estimateModelCostUsd uses stored rates", () => {
    expect(
      estimateModelCostUsd({
        model: "grok-4.20-0309-non-reasoning",
        promptTokens: 1_000_000,
        cachedTokens: 0,
        completionTokens: 0,
      })
    ).toBe(1.25);
    expect(
      estimateModelCostUsd({
        model: "grok-4.20-0309-non-reasoning",
        promptTokens: 1_000_000,
        cachedTokens: 1_000_000,
        completionTokens: 0,
      })
    ).toBe(0.2);
    expect(
      estimateModelCostUsd({
        model: "grok-4.20-0309-non-reasoning",
        promptTokens: 0,
        cachedTokens: 0,
        completionTokens: 1_000_000,
      })
    ).toBe(2.5);
    expect(
      estimateModelCostUsd({
        model: "grok-4.5",
        promptTokens: 1000,
        cachedTokens: 0,
        completionTokens: 100,
      })
    ).toBeNull();
  });
});
