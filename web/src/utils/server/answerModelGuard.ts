/**
 * Optional answer-model guard. Off unless site config enables it or a preview
 * test arm turns it on. Classifier contract must match the offline tuner.
 */

import fs from "fs/promises";
import path from "path";
import { OpenAI } from "openai";
import { OPENAI_FAST_MODEL } from "@/utils/server/llmModelIds";
import type { GuardClassifierStatus, GuardRoute } from "@/types/testArmMetrics";
import type { SiteConfig } from "@/types/siteConfig";

export const ANSWER_MODEL_GUARD_CLASSIFIER_MODEL = OPENAI_FAST_MODEL;
export const ANSWER_MODEL_GUARD_TIMEOUT_MS = 3000;
export const ANSWER_MODEL_GUARD_MAX_COMPLETION_TOKENS = 20;
export const ANSWER_MODEL_GUARD_CLASSIFIER_FILE = "answer-model-guard-classifier-v1.txt";
export const ANSWER_MODEL_GUARD_REMINDER_FILE = "answer-model-guard-reminder.txt";

const HISTORY_MESSAGE_CHAR_LIMIT = 600;
const QUESTION_CHAR_LIMIT = 1500;
const HISTORY_MESSAGE_COUNT = 4;

export type AnswerModelGuardConfig = {
  enabled?: boolean;
  guardedModel: string;
  defaultModel: string;
  classifierInstructionsFile: string;
  finalReminderFile: string;
};

export type AnswerModelGuardDecision = {
  route: GuardRoute;
  status: GuardClassifierStatus;
  model: string;
  applyFinalReminder: boolean;
  reminderText: string;
  classifierMs: number;
};

export type AnswerModelGuardInvoker = (instructions: string, input: string) => Promise<string>;

type HistoryMessage = { role?: string; content?: string };

export function isAnswerModelGuardActive(
  siteConfig?: Pick<SiteConfig, "answerModelGuard"> | null,
  testTurn?: { answerModelGuard?: boolean } | null
): boolean {
  const cfg = siteConfig?.answerModelGuard;
  if (!cfg) {
    return false;
  }
  return cfg.enabled === true || testTurn?.answerModelGuard === true;
}

export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function formatClassifierHistoryLine(message: HistoryMessage): string {
  const prefix = message.role === "user" ? "User: " : "Assistant: ";
  const text = collapseWhitespace(String(message.content ?? "")).slice(0, HISTORY_MESSAGE_CHAR_LIMIT);
  return `${prefix}${text}`;
}

export function buildClassifierInput(
  question: string,
  history?: HistoryMessage[] | null
): { input: string; emptyQuestion: boolean } {
  const Q = collapseWhitespace(question ?? "").slice(0, QUESTION_CHAR_LIMIT);
  if (!Q) {
    return { input: "", emptyQuestion: true };
  }
  const messages = Array.isArray(history) ? history : [];
  const lastFour = messages.slice(-HISTORY_MESSAGE_COUNT);
  const H =
    lastFour.length === 0 ? "(none)" : lastFour.map((message) => formatClassifierHistoryLine(message)).join("\n");
  return {
    input: `Recent conversation:\n${H}\n\nCurrent question:\n${Q}`,
    emptyQuestion: false,
  };
}

export function parseGuardClassifierOutput(raw: string): boolean | null {
  const text = extractJsonObjectText(raw);
  if (!text) {
    return null;
  }
  try {
    const parsed = JSON.parse(text) as { guard?: unknown };
    if (typeof parsed.guard !== "boolean") {
      return null;
    }
    return parsed.guard;
  } catch {
    return null;
  }
}

export function resolveGuardRoute(guard: boolean | null, status: GuardClassifierStatus): GuardRoute {
  return guard === false && status === "ok" ? "default" : "guarded";
}

export async function loadAnswerModelGuardTextFile(fileName: string): Promise<string> {
  const promptsDir = process.env.SITE_PROMPTS_DIR || path.join(process.cwd(), "site-config/prompts");
  const raw = await fs.readFile(path.join(promptsDir, fileName), "utf8");
  return raw.replace(/\s*\/\/ pragma: allowlist secret/g, "").replace(/^\n/, "");
}

export function startAnswerModelGuard(params: {
  siteConfig?: SiteConfig | null;
  testTurn?: { answerModelGuard?: boolean } | null;
  question: string;
  history?: HistoryMessage[] | null;
  invokeModel?: AnswerModelGuardInvoker;
}): Promise<AnswerModelGuardDecision> | null {
  if (!isAnswerModelGuardActive(params.siteConfig, params.testTurn)) {
    return null;
  }
  const cfg = params.siteConfig?.answerModelGuard;
  if (!cfg) {
    return null;
  }
  return (async () => {
    const [instructions, reminderText] = await Promise.all([
      loadAnswerModelGuardTextFile(cfg.classifierInstructionsFile),
      loadAnswerModelGuardTextFile(cfg.finalReminderFile),
    ]);
    return classifyAnswerModelGuard({
      question: params.question,
      history: params.history,
      instructions,
      guardedModel: cfg.guardedModel,
      defaultModel: cfg.defaultModel,
      reminderText,
      invokeModel: params.invokeModel,
    });
  })();
}

export async function classifyAnswerModelGuard(params: {
  question: string;
  history?: HistoryMessage[] | null;
  instructions: string;
  guardedModel: string;
  defaultModel: string;
  reminderText: string;
  invokeModel?: AnswerModelGuardInvoker;
  timeoutMs?: number;
}): Promise<AnswerModelGuardDecision> {
  const started = Date.now();
  const elapsed = () => Date.now() - started;
  const guarded = (status: GuardClassifierStatus): AnswerModelGuardDecision => ({
    route: "guarded",
    status,
    model: params.guardedModel,
    applyFinalReminder: false,
    reminderText: params.reminderText,
    classifierMs: elapsed(),
  });

  const { input, emptyQuestion } = buildClassifierInput(params.question, params.history);
  if (emptyQuestion) {
    return guarded("empty");
  }

  const timeoutMs = params.timeoutMs ?? ANSWER_MODEL_GUARD_TIMEOUT_MS;
  const invokeModel = params.invokeModel ?? defaultInvokeGuardClassifier;

  try {
    const raw = await withTimeout(invokeModel(params.instructions, input), timeoutMs);
    const parsed = parseGuardClassifierOutput(raw);
    if (parsed === null) {
      return guarded("unparseable");
    }
    const status: GuardClassifierStatus = "ok";
    const route = resolveGuardRoute(parsed, status);
    return {
      route,
      status,
      model: route === "default" ? params.defaultModel : params.guardedModel,
      applyFinalReminder: route === "default",
      reminderText: params.reminderText,
      classifierMs: elapsed(),
    };
  } catch (error) {
    if (error instanceof Error && error.message === "ANSWER_MODEL_GUARD_TIMEOUT") {
      return guarded("timeout");
    }
    console.warn("Answer model guard classifier failed; using guarded model:", error);
    return guarded("error");
  }
}

async function defaultInvokeGuardClassifier(instructions: string, input: string): Promise<string> {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is required for the answer model guard classifier");
  }
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const completion = await client.chat.completions.create({
    model: ANSWER_MODEL_GUARD_CLASSIFIER_MODEL,
    temperature: 0,
    max_completion_tokens: ANSWER_MODEL_GUARD_MAX_COMPLETION_TOKENS,
    reasoning_effort: "none",
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: instructions },
      { role: "user", content: input },
    ],
  });
  return completion.choices[0]?.message?.content?.trim() || "";
}

function extractJsonObjectText(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] || trimmed).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) {
    return null;
  }
  return candidate.slice(start, end + 1);
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("ANSWER_MODEL_GUARD_TIMEOUT"));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}
