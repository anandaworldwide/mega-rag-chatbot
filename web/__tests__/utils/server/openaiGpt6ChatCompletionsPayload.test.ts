/** @jest-environment node */

import { ChatOpenAI } from "@langchain/openai";
import {
  isOpenAiGpt6Model,
  OPENAI_FAST_MODEL,
  openaiGpt6ChatCompletionsKwargs,
} from "@/utils/server/llmModelIds";
import { getChatModel } from "@/utils/server/llmProvider";

describe("gpt-6-luna Chat Completions payload", () => {
  test("helper marks gpt-6 models and builds kwargs without max_tokens", () => {
    expect(OPENAI_FAST_MODEL).toBe("gpt-6-luna");
    expect(isOpenAiGpt6Model("gpt-6-luna")).toBe(true);
    expect(isOpenAiGpt6Model("GPT-6-luna")).toBe(true);
    expect(isOpenAiGpt6Model("gpt-4o")).toBe(false);
    expect(openaiGpt6ChatCompletionsKwargs()).toEqual({ reasoning_effort: "none" });
    expect(openaiGpt6ChatCompletionsKwargs(40)).toEqual({
      reasoning_effort: "none",
      max_completion_tokens: 40,
    });
  });

  test("installed ChatOpenAI maps gpt-6-luna kwargs to max_completion_tokens", () => {
    const model = getChatModel({
      model: OPENAI_FAST_MODEL,
      temperature: 0.3,
      streaming: false,
      maxTokens: 128,
    }) as ChatOpenAI;
    const params = model.invocationParams({});
    expect(params.model).toBe("gpt-6-luna");
    expect(params.temperature).toBe(0.3);
    expect(params.reasoning_effort).toBe("none");
    expect(params.max_completion_tokens).toBe(128);
    expect(params.max_tokens).toBeUndefined();
  });

  test("gpt-4o still uses max_tokens and does not send reasoning_effort", () => {
    const model = getChatModel({
      model: "gpt-4o",
      temperature: 0.4,
      streaming: false,
      maxTokens: 50,
    }) as ChatOpenAI;
    const params = model.invocationParams({});
    expect(params.model).toBe("gpt-4o");
    expect(params.max_tokens).toBe(50);
    expect(params.max_completion_tokens).toBeUndefined();
    expect(params.reasoning_effort).toBeUndefined();
  });

  test("named function tool_choice stays Chat Completions shape for gpt-6-luna", () => {
    const model = getChatModel({
      model: OPENAI_FAST_MODEL,
      temperature: 0.3,
      streaming: false,
    }) as ChatOpenAI;
    const toolChoice = {
      type: "function" as const,
      function: { name: "get_user_location" },
    };
    const params = model.invocationParams({
      tools: [
        {
          type: "function",
          function: {
            name: "get_user_location",
            description: "Get user location",
            parameters: { type: "object", properties: {} },
          },
        },
      ],
      tool_choice: toolChoice,
    });
    expect(params.tool_choice).toEqual(toolChoice);
  });
});
