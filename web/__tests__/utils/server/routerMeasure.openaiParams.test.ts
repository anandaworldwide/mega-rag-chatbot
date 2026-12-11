/** @jest-environment node */

import {
  ROUTER_MEASURE_MODEL,
  ROUTER_MEASURE_SUCCESSOR_MODEL,
  buildRouterMeasureChatModel,
} from "@/utils/server/routerMeasure";

function serializedInvocationParams(modelId: typeof ROUTER_MEASURE_MODEL | typeof ROUTER_MEASURE_SUCCESSOR_MODEL) {
  const model = buildRouterMeasureChatModel(modelId);
  const params = model.invocationParams();
  return JSON.parse(JSON.stringify(params)) as Record<string, unknown>;
}

describe("routerMeasure OpenAI request parameters", () => {
  it("sends gpt-4.1-mini params unchanged (max_tokens 300, no max_completion_tokens)", () => {
    const params = serializedInvocationParams(ROUTER_MEASURE_MODEL);

    expect(params.model).toBe(ROUTER_MEASURE_MODEL);
    expect(params.temperature).toBe(0);
    expect(params.max_tokens).toBe(300);
    expect(params).not.toHaveProperty("max_completion_tokens");
    expect(params).not.toHaveProperty("reasoning_effort");
  });

  it("sends gpt-6-luna max_completion_tokens 300 and reasoning_effort none, with no max_tokens", () => {
    const params = serializedInvocationParams(ROUTER_MEASURE_SUCCESSOR_MODEL);

    expect(params.model).toBe(ROUTER_MEASURE_SUCCESSOR_MODEL);
    expect(params.temperature).toBe(0);
    expect(params.max_completion_tokens).toBe(300);
    expect(params.reasoning_effort).toBe("none");
    expect(params).not.toHaveProperty("max_tokens");
  });
});
