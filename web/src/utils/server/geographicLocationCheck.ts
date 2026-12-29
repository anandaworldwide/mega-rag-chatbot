/**
 * Narrow location-only check.
 * It tells real geographic queries from metaphorical or spiritual language.
 * The check starts before retrieval and fails safe on timeout or parse errors.
 */

import { OpenAI } from "openai";
import { OPENAI_FAST_MODEL } from "@/utils/server/llmModelIds";

/** Fast OpenAI model for this check. */
export const GEOGRAPHIC_LOCATION_CHECK_MODEL = OPENAI_FAST_MODEL;

/** Default wait limit in milliseconds. */
export const GEOGRAPHIC_LOCATION_CHECK_TIMEOUT_MS = 2500;

export const GEOGRAPHIC_LOCATION_CHECK_PROMPT = `You classify one user turn for a library chatbot.
You do not answer the question.
You only return one JSON object.

Return exactly this JSON object and nothing else:
{"location": boolean}

Set location to true when the user asks for a physical center, group, address, city, region, country presence, or a nearby place.
Set location to false for spiritual or metaphorical language such as path, nearness, place, direction, center within, or distance from God.
Treat the same meaning the same way in every language.
If you are not sure, set location to false.`;

export type GeographicLocationCheckStatus = "ok" | "timeout" | "error" | "unparseable";

export type GeographicLocationCheckResult = {
  isGeographicLocation: boolean;
  status: GeographicLocationCheckStatus;
};

export type GeographicLocationCheckInvoker = (prompt: string, question: string) => Promise<string>;

type SiteConfigLike = {
  enableGeographicLocationCheck?: boolean;
} | null;

/**
 * True when site config turns this check on.
 * This helper reads site config only. It does not read env vars.
 */
export function isGeographicLocationCheckEnabled(siteConfig?: SiteConfigLike): boolean {
  return siteConfig?.enableGeographicLocationCheck === true;
}

/**
 * Parse a structured location flag from model output.
 * It requires a boolean `location` field. It does not class English prefixes.
 */
export function parseGeographicLocationCheckOutput(raw: string): boolean | null {
  const text = extractJsonObjectText(raw);
  if (!text) {
    return null;
  }

  try {
    const parsed = JSON.parse(text) as { location?: unknown };
    if (typeof parsed.location !== "boolean") {
      return null;
    }
    return parsed.location;
  } catch {
    return null;
  }
}

/**
 * Start retrieval at once and wait for the location check with it.
 * Callers must start `locationCheckPromise` before this function.
 * A retrieval error is ignored when the check confirms a location query.
 * A retrieval error is rethrown when the check is not a location query.
 */
export async function runLocationCheckWithRetrieval<T>(
  locationCheckPromise: Promise<GeographicLocationCheckResult>,
  retrieve: () => Promise<T>
): Promise<{ location: GeographicLocationCheckResult; retrieved: T }> {
  const retrievedPromise = retrieve();
  const [locationOutcome, retrievedOutcome] = await Promise.allSettled([
    locationCheckPromise,
    retrievedPromise,
  ]);

  const location: GeographicLocationCheckResult =
    locationOutcome.status === "fulfilled"
      ? locationOutcome.value
      : { isGeographicLocation: false, status: "error" };

  if (location.isGeographicLocation) {
    if (retrievedOutcome.status === "rejected") {
      console.warn(
        "Library retrieval failed for a confirmed location query. Geo path continues:",
        retrievedOutcome.reason
      );
      return { location, retrieved: [] as T };
    }
    return { location, retrieved: retrievedOutcome.value };
  }

  if (retrievedOutcome.status === "rejected") {
    throw retrievedOutcome.reason;
  }
  return { location, retrieved: retrievedOutcome.value };
}

/**
 * Classify one user turn as a real geographic request or not.
 * Timeout, throw, and unparseable output all return location=false.
 */
export async function classifyGeographicLocation(
  question: string,
  options?: {
    invokeModel?: GeographicLocationCheckInvoker;
    timeoutMs?: number;
  }
): Promise<GeographicLocationCheckResult> {
  const trimmed = question.trim();
  if (!trimmed) {
    return { isGeographicLocation: false, status: "unparseable" };
  }

  const timeoutMs = options?.timeoutMs ?? GEOGRAPHIC_LOCATION_CHECK_TIMEOUT_MS;
  const invokeModel = options?.invokeModel ?? defaultInvokeGeographicLocationCheck;

  try {
    const raw = await withTimeout(invokeModel(GEOGRAPHIC_LOCATION_CHECK_PROMPT, trimmed), timeoutMs);
    const parsed = parseGeographicLocationCheckOutput(raw);
    if (parsed === null) {
      return { isGeographicLocation: false, status: "unparseable" };
    }
    return { isGeographicLocation: parsed, status: "ok" };
  } catch (error) {
    if (error instanceof Error && error.message === "GEOGRAPHIC_LOCATION_CHECK_TIMEOUT") {
      return { isGeographicLocation: false, status: "timeout" };
    }
    console.warn("Geographic location check failed; chat continues without geo tools:", error);
    return { isGeographicLocation: false, status: "error" };
  }
}

async function defaultInvokeGeographicLocationCheck(prompt: string, question: string): Promise<string> {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is required for the geographic location check");
  }

  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const completion = await client.chat.completions.create({
    model: GEOGRAPHIC_LOCATION_CHECK_MODEL,
    temperature: 0,
    max_completion_tokens: 120,
    reasoning_effort: "none",
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: prompt },
      { role: "user", content: question },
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
      reject(new Error("GEOGRAPHIC_LOCATION_CHECK_TIMEOUT"));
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
