/**
 * Measure-only tool-decision router helpers.
 * These helpers do not change the chat answer path.
 */

import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { ChatOpenAI } from "@langchain/openai";

export const ROUTER_MEASURE_MODEL = "gpt-4.1-mini";
export const ROUTER_MEASURE_SUCCESSOR_MODEL = "gpt-6-luna";
export const ROUTER_MEASURE_ALLOWED_MODELS = [ROUTER_MEASURE_MODEL, ROUTER_MEASURE_SUCCESSOR_MODEL] as const;
export type RouterMeasureModelId = (typeof ROUTER_MEASURE_ALLOWED_MODELS)[number];

export const ROUTER_MEASURE_PROMPT_VERSIONS = ["v1", "v2"] as const;
export type RouterMeasurePromptVersion = (typeof ROUTER_MEASURE_PROMPT_VERSIONS)[number];
export const ROUTER_MEASURE_DEFAULT_PROMPT_VERSION: RouterMeasurePromptVersion = "v1";

export const ROUTER_MEASURE_PRIOR_ANSWER_MAX_CHARS = 300;
export const ROUTER_MEASURE_TEXT_MAX_CHARS = 4000;
export const ROUTER_MEASURE_RATE_LIMIT_NAME = "router-measure";
export const ROUTER_MEASURE_RATE_LIMIT_MAX = 1000;
export const ROUTER_MEASURE_RATE_LIMIT_WINDOW_MS = 24 * 60 * 60 * 1000;

export const ROUTER_MEASURE_SYSTEM_PROMPT_V1 = `You classify one user turn sent to a spiritual library chatbot.
You do not answer the question. You only return one JSON object.

Input: the current user turn, and for a follow-up the last prior user turn and a short part of the prior answer.

Return exactly this JSON object and nothing else:
{
  "expand_sources": boolean,
  "location": boolean,
  "technique_request": boolean,
  "list_request": boolean,
  "metaphor_nearness": boolean,
  "language": string,
  "confidence": number,
  "reason": string
}

Definitions:
- expand_sources: true when the user asks for more, other, or different sources, or says the answer did not cover the topic. Also true when the user asks for more detail from the library on the same topic.
- location: true when the user looks for a physical place, center, group, class, event, or retreat, or asks where or how to find or reach one. False for spiritual nearness.
- technique_request: true when the user asks how to do or practice a technique, for steps, or for instructions (for example how to meditate, how to do a breathing or energization practice).
- list_request: true when the user asks for a list, a set of items, several examples, or "all" items of one type.
- metaphor_nearness: true when a nearness word (near, close, closer) refers to God, the Self, a teacher, truth, or another spiritual idea, and not to a physical place.
- language: the ISO 639-1 code of the current user turn (en, es, fr, pt, it, de, hi, or other).
- confidence: a number from 0 to 1 for the flags as a whole.
- reason: at most 12 words, in English.

Rules:
- Judge the current turn together with the prior turn when the current turn is short or uses words such as "more", "that", or "it".
- A question can have more than one flag true.
- If the turn is a physical place request, location is true and metaphor_nearness is false.
- Treat the same meaning the same way in every language.
- If you are not sure, set the flag to false and lower the confidence.`;

export const ROUTER_MEASURE_SYSTEM_PROMPT = ROUTER_MEASURE_SYSTEM_PROMPT_V1;

export const ROUTER_MEASURE_SYSTEM_PROMPT_V2 = `You classify one user turn sent to a spiritual library chatbot.
You do not answer the question. You only return one JSON object.

Input: the current user turn, and for a follow-up the last prior user turn and a short part of the prior answer.

Return exactly this JSON object and nothing else:
{
  "expand_sources": boolean,
  "location": boolean,
  "technique_request": boolean,
  "list_request": boolean,
  "metaphor_nearness": boolean,
  "language": string,
  "confidence": number,
  "reason": string
}

Definitions:
- expand_sources: true when the user asks for more, other, different, or wider sources on the current topic or the prior topic. Also true when the user asks for more references, other library items of that type, more library material on that topic, a complete source set, or more depth after a thin prior answer.
- location: true when the user looks for a physical place, center, group, class, event, or retreat, or asks where or how to find or reach one. False for spiritual nearness.
- technique_request: true only when the user asks how to do or practice a skill, including steps, method, how to start, or how to improve. False for meaning, cause, a person, a story, or a place. Apply this rule the same way in every language.
- list_request: true when the user asks for a list, a set of items, several examples, or "all" items of one type.
- metaphor_nearness: true when a nearness word (near, close, closer) refers to God, the Self, a teacher, truth, or another spiritual idea, and not to a physical place.
- language: the ISO 639-1 code of the current user turn (en, es, fr, pt, it, de, hi, or other).
- confidence: a number from 0 to 1 for the flags as a whole.
- reason: at most 12 words, in English.

Rules:
- Judge the current turn together with the prior turn when the current turn is short or uses words such as "more", "that", or "it".
- A question can have more than one flag true.
- If the turn is a physical place request, location is true and metaphor_nearness is false.
- Treat the same meaning the same way in every language.
- If you are not sure, set the flag to false and lower the confidence.`;

export type RouterMeasureCallOptions = {
  promptVersion: RouterMeasurePromptVersion;
  model: RouterMeasureModelId;
};

export type RouterMeasureInput = {
  current: string;
  priorUser: string | null;
  priorAnswer: string | null;
};

export type RouterMeasureParseResult =
  | { parseOk: true; router: unknown }
  | { parseOk: false; rawLength: number };

function displayOrNone(value: string | null): string {
  if (value === null || value === "") {
    return "none";
  }
  return value;
}

/**
 * Keep the first 300 characters of the prior answer.
 * Use "none" when the prior answer is null or empty.
 */
export function truncatePriorAnswer(priorAnswer: string | null): string {
  if (priorAnswer === null || priorAnswer === "") {
    return "none";
  }
  return priorAnswer.slice(0, ROUTER_MEASURE_PRIOR_ANSWER_MAX_CHARS);
}

/**
 * Build the user message for the measure-only router.
 * The template text stays fixed.
 */
export function buildRouterMeasureUserMessage(input: RouterMeasureInput): string {
  return [
    `Prior user turn: ${displayOrNone(input.priorUser)}`,
    `Prior answer (first 300 characters): ${truncatePriorAnswer(input.priorAnswer)}`,
    `Current user turn: ${input.current}`,
  ].join("\n");
}

function extractTextContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") {
          return part;
        }
        if (part && typeof part === "object" && "text" in part && typeof part.text === "string") {
          return part.text;
        }
        return "";
      })
      .join("");
  }
  return "";
}

/**
 * Parse model JSON. On failure, return the raw string length only.
 */
export function parseRouterMeasureModelText(raw: string): RouterMeasureParseResult {
  try {
    return { parseOk: true, router: JSON.parse(raw) };
  } catch {
    return { parseOk: false, rawLength: raw.length };
  }
}

export function resolveRouterMeasurePromptVersion(value: unknown): RouterMeasurePromptVersion | "invalid" {
  if (value === undefined || value === null) {
    return ROUTER_MEASURE_DEFAULT_PROMPT_VERSION;
  }
  if (value === "v1" || value === "v2") {
    return value;
  }
  return "invalid";
}

export function resolveRouterMeasureModel(value: unknown): RouterMeasureModelId | "invalid" {
  if (value === undefined || value === null) {
    return ROUTER_MEASURE_MODEL;
  }
  if (value === ROUTER_MEASURE_MODEL || value === ROUTER_MEASURE_SUCCESSOR_MODEL) {
    return value;
  }
  return "invalid";
}

export function getRouterMeasureSystemPrompt(version: RouterMeasurePromptVersion): string {
  return version === "v2" ? ROUTER_MEASURE_SYSTEM_PROMPT_V2 : ROUTER_MEASURE_SYSTEM_PROMPT_V1;
}

/**
 * Temperature for gpt-6-luna. Set to undefined to omit temperature for luna only.
 * Keep 0 while reasoning_effort is none.
 */
const ROUTER_MEASURE_LUNA_TEMPERATURE: number | undefined = 0;

export function buildRouterMeasureChatModel(modelId: RouterMeasureModelId) {
  if (modelId === ROUTER_MEASURE_SUCCESSOR_MODEL) {
    // gpt-6-luna is not in ChatOpenAI 1.4.7 isReasoningModel, so maxTokens would
    // be sent as max_tokens and the API would return 400. maxTokens -1 omits that
    // field. max_completion_tokens goes in modelKwargs.
    return new ChatOpenAI({
      model: modelId,
      ...(ROUTER_MEASURE_LUNA_TEMPERATURE !== undefined
        ? { temperature: ROUTER_MEASURE_LUNA_TEMPERATURE }
        : {}),
      timeout: 10000,
      maxTokens: -1,
      modelKwargs: {
        max_completion_tokens: 300,
        reasoning_effort: "none",
      },
    }).withConfig({
      response_format: { type: "json_object" },
    });
  }

  return new ChatOpenAI({
    model: modelId,
    temperature: 0,
    timeout: 10000,
    maxTokens: 300,
  }).withConfig({
    response_format: { type: "json_object" },
  });
}

/**
 * Call an allowlisted OpenAI model through ChatOpenAI. This uses OPENAI_API_KEY.
 * Rewrite and title code use the same client class and the same key.
 */
export async function invokeRouterMeasureModel(
  userMessage: string,
  options?: Partial<RouterMeasureCallOptions>
): Promise<string> {
  const promptVersion = options?.promptVersion ?? ROUTER_MEASURE_DEFAULT_PROMPT_VERSION;
  const modelId = options?.model ?? ROUTER_MEASURE_MODEL;
  const model = buildRouterMeasureChatModel(modelId);

  const response = await model.invoke([
    new SystemMessage(getRouterMeasureSystemPrompt(promptVersion)),
    new HumanMessage(userMessage),
  ]);

  return extractTextContent(response?.content);
}

const ROUTER_FLAG_KEYS = [
  "expand_sources",
  "location",
  "technique_request",
  "list_request",
  "metaphor_nearness",
] as const;

/**
 * Build log fields. Do not include question text, prior text, or reason.
 */
export function buildRouterMeasureLogFields(args: {
  parseOk: boolean;
  latencyMs: number;
  router: unknown;
  rawLength?: number;
}): Record<string, boolean | number> {
  const fields: Record<string, boolean | number> = {
    parseOk: args.parseOk,
    latencyMs: args.latencyMs,
  };

  if (!args.parseOk) {
    if (typeof args.rawLength === "number") {
      fields.rawLength = args.rawLength;
    }
    return fields;
  }

  if (args.router && typeof args.router === "object" && !Array.isArray(args.router)) {
    const record = args.router as Record<string, unknown>;
    for (const key of ROUTER_FLAG_KEYS) {
      fields[key] = record[key] === true;
    }
  }

  return fields;
}
