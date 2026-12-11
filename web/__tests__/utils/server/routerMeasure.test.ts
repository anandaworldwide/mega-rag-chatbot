/** @jest-environment node */

import { ChatOpenAI } from "@langchain/openai";
import {
  ROUTER_MEASURE_MODEL,
  ROUTER_MEASURE_PRIOR_ANSWER_MAX_CHARS,
  ROUTER_MEASURE_SYSTEM_PROMPT,
  buildRouterMeasureLogFields,
  buildRouterMeasureUserMessage,
  invokeRouterMeasureModel,
  parseRouterMeasureModelText,
  truncatePriorAnswer,
} from "@/utils/server/routerMeasure";

jest.mock("@langchain/openai", () => ({
  ChatOpenAI: jest.fn(),
}));

const mockChatOpenAI = ChatOpenAI as jest.MockedClass<typeof ChatOpenAI>;

describe("routerMeasure helpers", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("keeps the router system prompt text unchanged", () => {
    expect(ROUTER_MEASURE_SYSTEM_PROMPT).toContain("You classify one user turn sent to a spiritual library chatbot.");
    expect(ROUTER_MEASURE_SYSTEM_PROMPT).toContain("If you are not sure, set the flag to false and lower the confidence.");
    expect(ROUTER_MEASURE_SYSTEM_PROMPT).not.toContain("You answer the question");
  });

  it("builds the user message and truncates priorAnswer to 300 characters", () => {
    const priorAnswer = `${"a".repeat(300)}EXTRA`;
    const message = buildRouterMeasureUserMessage({
      current: "Tell me more",
      priorUser: "What is meditation?",
      priorAnswer,
    });

    expect(truncatePriorAnswer(priorAnswer)).toHaveLength(ROUTER_MEASURE_PRIOR_ANSWER_MAX_CHARS);
    expect(message).toBe(
      [
        "Prior user turn: What is meditation?",
        `Prior answer (first 300 characters): ${"a".repeat(300)}`,
        "Current user turn: Tell me more",
      ].join("\n")
    );
    expect(message).not.toContain("EXTRA");
  });

  it('uses "none" when prior turns are null', () => {
    const message = buildRouterMeasureUserMessage({
      current: "Where is the nearest center?",
      priorUser: null,
      priorAnswer: null,
    });

    expect(message).toBe(
      [
        "Prior user turn: none",
        "Prior answer (first 300 characters): none",
        "Current user turn: Where is the nearest center?",
      ].join("\n")
    );
  });

  it("returns parseOk false and the raw string length when JSON parse fails", () => {
    const raw = "not-json {";
    const result = parseRouterMeasureModelText(raw);

    expect(result).toEqual({ parseOk: false, rawLength: raw.length });
    expect(result.parseOk).toBe(false);
    if (!result.parseOk) {
      expect(JSON.stringify(result)).not.toContain(raw);
    }
  });

  it("returns parseOk true and the parsed object when JSON is valid", () => {
    const result = parseRouterMeasureModelText(
      JSON.stringify({
        expand_sources: true,
        location: false,
        reason: "user asked for more sources",
      })
    );

    expect(result.parseOk).toBe(true);
    if (result.parseOk) {
      expect(result.router).toEqual({
        expand_sources: true,
        location: false,
        reason: "user asked for more sources",
      });
    }
  });

  it("logs flag booleans and does not log reason text", () => {
    const fields = buildRouterMeasureLogFields({
      parseOk: true,
      latencyMs: 42,
      router: {
        expand_sources: true,
        location: false,
        technique_request: true,
        list_request: false,
        metaphor_nearness: false,
        language: "en",
        confidence: 0.9,
        reason: "do not log this reason",
      },
    });

    expect(fields).toEqual({
      parseOk: true,
      latencyMs: 42,
      expand_sources: true,
      location: false,
      technique_request: true,
      list_request: false,
      metaphor_nearness: false,
    });
    expect(JSON.stringify(fields)).not.toContain("do not log this reason");
    expect(fields).not.toHaveProperty("language");
    expect(fields).not.toHaveProperty("reason");
  });

  it("calls gpt-4.1-mini at temperature 0 with JSON response format", async () => {
    const mockInvoke = jest.fn().mockResolvedValue({
      content: JSON.stringify({ expand_sources: false }),
    });
    const mockWithConfig = jest.fn().mockReturnValue({ invoke: mockInvoke });
    mockChatOpenAI.mockImplementation(
      () =>
        ({
          withConfig: mockWithConfig,
        }) as unknown as ChatOpenAI
    );

    await invokeRouterMeasureModel("Current user turn: hello");

    expect(mockChatOpenAI).toHaveBeenCalledWith(
      expect.objectContaining({
        model: ROUTER_MEASURE_MODEL,
        temperature: 0,
      })
    );
    expect(mockWithConfig).toHaveBeenCalledWith({
      response_format: { type: "json_object" },
    });
  });
});
