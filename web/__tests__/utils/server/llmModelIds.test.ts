/** @jest-environment node */

import { grokSupportsReasoningEffort, isGrokModel } from "@/utils/server/llmModelIds";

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
});
