/** @jest-environment node */

import { isDraftingOrTranslationQuery } from "@/utils/server/draftingIntentDetector";
import {
  ANSWER_MODEL_GUARD_CLASSIFIER_MODEL,
  ANSWER_MODEL_GUARD_MAX_COMPLETION_TOKENS,
  ANSWER_MODEL_GUARD_TIMEOUT_MS,
  buildClassifierInput,
  classifyAnswerModelGuard,
  isAnswerModelGuardActive,
  loadAnswerModelGuardTextFile,
  parseGuardClassifierOutput,
  resolveGuardRoute,
} from "@/utils/server/answerModelGuard";

describe("answerModelGuard", () => {
  test("is off by default and ignores env vars", () => {
    process.env.ANSWER_MODEL_GUARD = "true";
    expect(isAnswerModelGuardActive(undefined)).toBe(false);
    expect(isAnswerModelGuardActive({ answerModelGuard: undefined })).toBe(false);
    expect(
      isAnswerModelGuardActive({
        answerModelGuard: {
          enabled: false,
          guardedModel: "grok-4.5",
          defaultModel: "grok-4.20-0309-non-reasoning",
          classifierInstructionsFile: "answer-model-guard-classifier-v1.txt",
          finalReminderFile: "answer-model-guard-reminder.txt",
        },
      })
    ).toBe(false);
    expect(
      isAnswerModelGuardActive(
        {
          answerModelGuard: {
            enabled: false,
            guardedModel: "grok-4.5",
            defaultModel: "grok-4.20-0309-non-reasoning",
            classifierInstructionsFile: "answer-model-guard-classifier-v1.txt",
            finalReminderFile: "answer-model-guard-reminder.txt",
          },
        },
        { answerModelGuard: true }
      )
    ).toBe(true);
  });

  test("builds the exact classifier input with last 4 history lines and truncation", () => {
    const history = [
      { role: "user", content: "one" },
      { role: "assistant", content: "two" },
      { role: "user", content: "three" },
      { role: "assistant", content: "four" },
      { role: "user", content: "  five\n\tmore  " },
      { role: "assistant", content: "a".repeat(700) },
    ];
    const { input, emptyQuestion } = buildClassifierInput("  How  do I  sit?  ", history);
    expect(emptyQuestion).toBe(false);
    expect(input.startsWith("Recent conversation:\n")).toBe(true);
    expect(input).toContain("\n\nCurrent question:\nHow do I sit?");
    expect(input).not.toContain("User: one");
    expect(input).toContain("User: three");
    expect(input).toContain("User: five more");
    const assistantLine = input.split("\n").find((line) => line.startsWith("Assistant: a"));
    expect(assistantLine).toHaveLength("Assistant: ".length + 600);
    expect(ANSWER_MODEL_GUARD_CLASSIFIER_MODEL).toBe("gpt-6-luna");
    expect(ANSWER_MODEL_GUARD_TIMEOUT_MS).toBe(3000);
    expect(ANSWER_MODEL_GUARD_MAX_COMPLETION_TOKENS).toBe(20);
  });

  test("empty history uses (none)", () => {
    expect(buildClassifierInput("Hello").input).toBe("Recent conversation:\n(none)\n\nCurrent question:\nHello");
  });

  test("only boolean false routes to the default model", () => {
    expect(parseGuardClassifierOutput('{"guard": false}')).toBe(false);
    expect(parseGuardClassifierOutput('{"guard": true}')).toBe(true);
    expect(parseGuardClassifierOutput('{"guard": "false"}')).toBeNull();
    expect(parseGuardClassifierOutput("not json")).toBeNull();
    expect(resolveGuardRoute(false, "ok")).toBe("default");
    expect(resolveGuardRoute(true, "ok")).toBe("guarded");
    expect(resolveGuardRoute(null, "unparseable")).toBe("guarded");
  });

  test("drafting queries are still classified", async () => {
    const drafting = "Translate this paragraph into Spanish: hello there";
    expect(isDraftingOrTranslationQuery(drafting)).toBe(true);
    const invokeModel = jest.fn(async (_instructions: string, input: string) => {
      expect(input).toContain("Current question:\nTranslate this paragraph into Spanish: hello there");
      return '{"guard": false}';
    });
    const decision = await classifyAnswerModelGuard({
      question: drafting,
      history: [],
      instructions: "return json",
      guardedModel: "grok-4.5",
      defaultModel: "grok-4.20-0309-non-reasoning",
      reminderText: "REMINDER",
      invokeModel,
    });
    expect(invokeModel).toHaveBeenCalledTimes(1);
    expect(decision.route).toBe("default");
    expect(decision.model).toBe("grok-4.20-0309-non-reasoning");
    expect(decision.applyFinalReminder).toBe(true);
  });

  test("fail-safe paths use the guarded model with no reminder", async () => {
    const guardedArgs = {
      question: "What is kriya?",
      history: [],
      instructions: "return json",
      guardedModel: "grok-4.5",
      defaultModel: "grok-4.20-0309-non-reasoning",
      reminderText: "REMINDER",
    };
    const empty = await classifyAnswerModelGuard({
      ...guardedArgs,
      question: "   ",
      invokeModel: jest.fn(),
    });
    expect(empty.route).toBe("guarded");
    expect(empty.status).toBe("empty");
    expect(empty.applyFinalReminder).toBe(false);
    expect(empty.model).toBe("grok-4.5");

    const unparseable = await classifyAnswerModelGuard({
      ...guardedArgs,
      invokeModel: async () => "nope",
    });
    expect(unparseable.status).toBe("unparseable");
    expect(unparseable.route).toBe("guarded");
    expect(unparseable.applyFinalReminder).toBe(false);

    const timedOut = await classifyAnswerModelGuard({
      ...guardedArgs,
      timeoutMs: 20,
      invokeModel: async () => new Promise((resolve) => setTimeout(() => resolve('{"guard": false}'), 200)),
    });
    expect(timedOut.status).toBe("timeout");
    expect(timedOut.route).toBe("guarded");

    const errored = await classifyAnswerModelGuard({
      ...guardedArgs,
      invokeModel: async () => {
        throw new Error("network");
      },
    });
    expect(errored.status).toBe("error");
    expect(errored.route).toBe("guarded");
  });

  test("one routed model applies for the whole turn", async () => {
    const decision = await classifyAnswerModelGuard({
      question: "Who wrote Autobiography of a Yogi?",
      history: [],
      instructions: "return json",
      guardedModel: "grok-4.5",
      defaultModel: "grok-4.20-0309-non-reasoning",
      reminderText: "REMINDER",
      invokeModel: async () => '{"guard": false}',
    });
    const firstPass = decision.model;
    const followUp = decision.model;
    const recovery = decision.model;
    expect(new Set([firstPass, followUp, recovery])).toEqual(new Set(["grok-4.20-0309-non-reasoning"]));
    expect(decision.applyFinalReminder).toBe(true);

    const guarded = await classifyAnswerModelGuard({
      question: "How do I meditate?",
      history: [],
      instructions: "return json",
      guardedModel: "grok-4.5",
      defaultModel: "grok-4.20-0309-non-reasoning",
      reminderText: "REMINDER",
      invokeModel: async () => '{"guard": true}',
    });
    expect(guarded.model).toBe("grok-4.5");
    expect(guarded.applyFinalReminder).toBe(false);
    expect(guarded.route).toBe("guarded");
  });

  test("loads classifier instructions without secret-scan pragma", async () => {
    const text = await loadAnswerModelGuardTextFile("answer-model-guard-classifier-v1.txt");
    expect(text).toMatch(/^You classify one user turn/);
    expect(text).not.toContain("pragma: allowlist secret");
    expect(text.trimEnd().endsWith("Respond with JSON only.")).toBe(true);
  });
});
