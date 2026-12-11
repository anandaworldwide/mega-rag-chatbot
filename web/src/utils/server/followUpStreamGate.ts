/**
 * Gated prefix and guarded tail for a retrieval follow-up answer stream.
 *
 * Stream mode runs only when the caller sets streamFollowUp and the follow-up
 * model has no tools bound. Without the flag, the server keeps the full hold.
 *
 * Zero-leak rules:
 * Z1. Do not send tool-shaped text. Not even for a short time.
 * Z2. Do not remove or replace text that was already sent.
 * Z3. If tool-shaped text appears after release, stop. Do not send that text.
 *     After a late leak, append a safe end as new text.
 */

import { isQuoteAttributionLine, stripQuotedTitlesFromAttributionLines } from "@/utils/server/quoteAttribution";
import { TOOL_DEFINITIONS } from "@/utils/server/tools";
import {
  isForcedRetryAnswerTooThin,
  isIncompleteRetrievalAnswer,
  RETRIEVAL_TOOL_DEFINITIONS,
  stripLeadingRetrievalNarration,
} from "@/utils/server/tools/retrievalTools";

/** Hold all follow-up text until the raw prefix has this many words. */
export const FOLLOW_UP_STREAM_PREFIX_WORD_COUNT = 80;

/** Straight and curly quotes used in JSON and model tool payloads. */
const QUOTE_CLASS = `["'\u201C\u201D\u2018\u2019]`;

const TAG_START = /<(?:[A-Za-z/]|\|)/;
const CODE_FENCE = /(?:`{3,}|~{3,})/;
const BRACE_THEN_QUOTE = new RegExp(`\\{\\s*${QUOTE_CLASS}`);
const BRACKET_THEN_BRACE = /\[\s*\{/;
const JSON_KEY = new RegExp(`${QUOTE_CLASS}[A-Za-z_]\\w*${QUOTE_CLASS}\\s*:`);
const JSON_KEY_PREFIX = new RegExp(`^${QUOTE_CLASS}(?:[A-Za-z_]\\w*${QUOTE_CLASS}?)?\\s*:?\\s*$`);
const LONE_QUOTE = new RegExp(`^${QUOTE_CLASS}$`);
const INCOMPLETE_MARKDOWN_PREFIX = /^(?:\s*>\s*)*(?:(?:[-*+]|\d+[.)])\s*)?$/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Read function names from OpenAI-style tool definition objects.
 * Empty or unknown input yields an empty list.
 */
export function namesFromToolDefinitions(defs: readonly unknown[] | undefined): string[] {
  if (!Array.isArray(defs) || defs.length === 0) {
    return [];
  }
  const names: string[] = [];
  const seen = new Set<string>();
  for (const def of defs) {
    if (!def || typeof def !== "object") {
      continue;
    }
    const rec = def as { function?: { name?: unknown }; name?: unknown };
    const fromFunction = rec.function && typeof rec.function.name === "string" ? rec.function.name : "";
    const fromName = typeof rec.name === "string" ? rec.name : "";
    const name = fromFunction || fromName;
    if (!name || seen.has(name)) {
      continue;
    }
    seen.add(name);
    names.push(name);
  }
  return names;
}

const FALLBACK_TOOL_NAMES = namesFromToolDefinitions([...RETRIEVAL_TOOL_DEFINITIONS, ...TOOL_DEFINITIONS]);

type ToolShapePatterns = {
  names: string[];
  confirmedName: RegExp;
  confirmedTag: RegExp;
  confirmedJsonName: RegExp;
  confirmedFence: RegExp;
  maxHoldPrefix: number;
};

function uniqueNames(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    if (!name || seen.has(name)) {
      continue;
    }
    seen.add(name);
    out.push(name);
  }
  return out;
}

function compileToolShapePatterns(toolNames: string[]): ToolShapePatterns {
  const names = uniqueNames(toolNames.length > 0 ? toolNames : FALLBACK_TOOL_NAMES);
  const alt = names.map(escapeRegExp).join("|");
  return {
    names,
    confirmedName: new RegExp(`\\b(?:${alt})\\b`, "i"),
    confirmedTag: new RegExp(`<(?:function_call|parameter|tool_call|${alt})\\b`, "i"),
    confirmedJsonName: new RegExp(
      `\\{\\s*${QUOTE_CLASS}name${QUOTE_CLASS}\\s*:\\s*${QUOTE_CLASS}(?:${alt})${QUOTE_CLASS}`,
      "i"
    ),
    confirmedFence: new RegExp(`(?:\`{3,}|~{3,})[\\s\\S]*?(?:${alt})`, "i"),
    maxHoldPrefix: Math.max(...names.map((name) => name.length), 64),
  };
}

const DEFAULT_PATTERNS = compileToolShapePatterns(FALLBACK_TOOL_NAMES);

export function countFollowUpWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/**
 * True when the trimmed text starts with a shape that must use the full hold.
 */
export function trimmedStartsWithFullHoldShape(text: string): boolean {
  const trimmed = text.trimStart();
  return (
    trimmed.startsWith("{") ||
    trimmed.startsWith("[") ||
    trimmed.startsWith("<") ||
    /^(?:`{3,}|~{3,})/.test(trimmed)
  );
}

function containsConfirmedWith(text: string, patterns: ToolShapePatterns): boolean {
  if (!text) {
    return false;
  }
  return (
    patterns.confirmedName.test(text) ||
    patterns.confirmedTag.test(text) ||
    patterns.confirmedJsonName.test(text) ||
    patterns.confirmedFence.test(text)
  );
}

/**
 * True when the text contains a confirmed tool-shaped leak.
 * A harmless code fence that names no tool is not a leak.
 */
export function containsConfirmedToolShapedText(text: string): boolean {
  return containsConfirmedWith(text, DEFAULT_PATTERNS);
}

function firstMatchIndex(text: string, pattern: RegExp): number {
  pattern.lastIndex = 0;
  const match = pattern.exec(text);
  return match && typeof match.index === "number" ? match.index : -1;
}

function minIndex(...indexes: number[]): number {
  const found = indexes.filter((index) => index !== -1);
  if (found.length === 0) {
    return -1;
  }
  return Math.min(...found);
}

function findConfirmedToolIndex(text: string, patterns: ToolShapePatterns): number {
  return minIndex(
    firstMatchIndex(text, patterns.confirmedName),
    firstMatchIndex(text, patterns.confirmedTag),
    firstMatchIndex(text, patterns.confirmedJsonName),
    firstMatchIndex(text, patterns.confirmedFence)
  );
}

function findToolNameIndex(text: string, patterns: ToolShapePatterns): number {
  let first = -1;
  const lower = text.toLowerCase();
  for (const name of patterns.names) {
    const index = lower.indexOf(name.toLowerCase());
    if (index !== -1 && (first === -1 || index < first)) {
      first = index;
    }
  }
  return first;
}

/**
 * First index of a stream hold: brace then quote, bracket then brace,
 * tag start, code fence, JSON key, or a tool name.
 */
function findStreamHoldIndex(text: string, patterns: ToolShapePatterns): number {
  return minIndex(
    firstMatchIndex(text, BRACE_THEN_QUOTE),
    firstMatchIndex(text, BRACKET_THEN_BRACE),
    firstMatchIndex(text, TAG_START),
    firstMatchIndex(text, CODE_FENCE),
    firstMatchIndex(text, JSON_KEY),
    findToolNameIndex(text, patterns)
  );
}

function restFailsEndChecks(rest: string, patterns: ToolShapePatterns): boolean {
  if (!rest.trim()) {
    return false;
  }
  if (containsConfirmedWith(rest, patterns)) {
    return true;
  }
  return (
    BRACE_THEN_QUOTE.test(rest) ||
    BRACKET_THEN_BRACE.test(rest) ||
    TAG_START.test(rest) ||
    CODE_FENCE.test(rest) ||
    JSON_KEY.test(rest)
  );
}

function sliceBeforeStreamHold(text: string, patterns: ToolShapePatterns): string {
  const cut = minIndex(findConfirmedToolIndex(text, patterns), findStreamHoldIndex(text, patterns));
  if (cut === -1) {
    return text;
  }
  return text.slice(0, cut);
}

function isHoldPrefix(suffix: string, patterns: ToolShapePatterns): boolean {
  if (!suffix) {
    return false;
  }
  if (/^`{1,2}$/.test(suffix)) {
    return true;
  }
  if (/^~{1,2}$/.test(suffix)) {
    return true;
  }
  if (/^\{[\s]*$/.test(suffix)) {
    return true;
  }
  if (/^\[[\s]*$/.test(suffix)) {
    return true;
  }
  if (suffix === "<" || suffix === "<|") {
    return true;
  }
  if (LONE_QUOTE.test(suffix) || JSON_KEY_PREFIX.test(suffix)) {
    return true;
  }
  const lower = suffix.toLowerCase();
  return patterns.names.some((name) => name.toLowerCase().startsWith(lower) && lower.length < name.length);
}

function longestHold(buffer: string, patterns: ToolShapePatterns): { emit: string; hold: string } {
  const max = Math.min(buffer.length, patterns.maxHoldPrefix);
  for (let length = max; length > 0; length -= 1) {
    const suffix = buffer.slice(-length);
    if (isHoldPrefix(suffix, patterns)) {
      return { emit: buffer.slice(0, -length), hold: suffix };
    }
  }
  return { emit: buffer, hold: "" };
}

/**
 * Hold a short tail that can still grow into a Z1 trigger.
 * This matches the TechniqueRefusalStreamFilter prefix hold pattern.
 */
export function longestToolTriggerPrefixHold(buffer: string): { emit: string; hold: string } {
  return longestHold(buffer, DEFAULT_PATTERNS);
}

/**
 * True when the current line is an attribution line, or can still become one.
 * Hold that line until a newline arrives.
 */
export function couldBeAttributionLine(line: string): boolean {
  if (isQuoteAttributionLine(line)) {
    return true;
  }
  if (INCOMPLETE_MARKDOWN_PREFIX.test(line)) {
    return true;
  }
  return false;
}

function displayCandidate(raw: string, leakStopped: boolean, emitted: string): string {
  if (leakStopped) {
    return emitted;
  }
  const stripped = stripLeadingRetrievalNarration(raw);
  const lastNewline = stripped.lastIndexOf("\n");
  const complete = lastNewline === -1 ? "" : stripped.slice(0, lastNewline + 1);
  const lastLine = lastNewline === -1 ? stripped : stripped.slice(lastNewline + 1);
  const completeStripped = stripQuotedTitlesFromAttributionLines(complete);
  if (couldBeAttributionLine(lastLine)) {
    return completeStripped;
  }
  return completeStripped + stripQuotedTitlesFromAttributionLines(lastLine);
}

export type FollowUpStreamFinish = {
  emit: string;
  usedFullHoldEnd: boolean;
  leakStopped: boolean;
};

/**
 * Hold a follow-up stream until the prefix gate opens.
 * After release, scan each unsent slice for Z1 triggers and attribution lines.
 */
export class FollowUpStreamGate {
  private raw = "";
  private emitted = "";
  private released = false;
  private fullHold = false;
  private leakStopped = false;
  private readonly patterns: ToolShapePatterns;

  constructor(toolNames?: string[]) {
    this.patterns = compileToolShapePatterns([...(toolNames ?? []), ...FALLBACK_TOOL_NAMES]);
  }

  hasReleased(): boolean {
    return this.released;
  }

  usedFullHold(): boolean {
    return this.fullHold;
  }

  stoppedForLeak(): boolean {
    return this.leakStopped;
  }

  rawText(): string {
    return this.raw;
  }

  emittedText(): string {
    return this.emitted;
  }

  /**
   * Add one model chunk.
   * Return the next safe slice to send, or an empty string.
   */
  push(chunk: string): string {
    if (!chunk) {
      return "";
    }
    this.raw += chunk;
    if (this.fullHold || this.leakStopped) {
      return "";
    }
    if (trimmedStartsWithFullHoldShape(this.raw)) {
      this.fullHold = true;
      return "";
    }
    if (!this.released) {
      if (!this.prefixGateOpen()) {
        return "";
      }
      this.released = true;
    }
    return this.releaseNextSlice();
  }

  /**
   * Flush held text at the end of the model stream.
   * If the gate never opened, the caller must use the full-hold end path.
   */
  finish(): FollowUpStreamFinish {
    if (this.fullHold || !this.released) {
      return { emit: "", usedFullHoldEnd: true, leakStopped: this.leakStopped };
    }
    const stripped = stripLeadingRetrievalNarration(this.raw);
    const flushed = stripQuotedTitlesFromAttributionLines(stripped);
    if (!flushed.startsWith(this.emitted)) {
      return { emit: "", usedFullHoldEnd: false, leakStopped: this.leakStopped };
    }
    const rest = flushed.slice(this.emitted.length);
    if (this.leakStopped || restFailsEndChecks(rest, this.patterns)) {
      this.leakStopped = true;
      return { emit: "", usedFullHoldEnd: false, leakStopped: true };
    }
    const fullChecksPass =
      !isIncompleteRetrievalAnswer(stripped) && !isForcedRetryAnswerTooThin(stripped);
    if (fullChecksPass) {
      this.emitted += rest;
      return { emit: rest, usedFullHoldEnd: false, leakStopped: false };
    }
    return { emit: "", usedFullHoldEnd: false, leakStopped: this.leakStopped };
  }

  private prefixGateOpen(): boolean {
    const safe = sliceBeforeStreamHold(this.raw, this.patterns);
    if (countFollowUpWords(safe) < FOLLOW_UP_STREAM_PREFIX_WORD_COUNT) {
      return false;
    }
    const stripped = stripLeadingRetrievalNarration(safe);
    if (isIncompleteRetrievalAnswer(stripped)) {
      return false;
    }
    if (isForcedRetryAnswerTooThin(stripped)) {
      return false;
    }
    return true;
  }

  private releaseNextSlice(): string {
    const candidate = displayCandidate(this.raw, this.leakStopped, this.emitted);
    if (!candidate.startsWith(this.emitted)) {
      return "";
    }
    const unsent = candidate.slice(this.emitted.length);
    const confirmedAt = findConfirmedToolIndex(unsent, this.patterns);
    const holdAt = findStreamHoldIndex(unsent, this.patterns);
    const cut = minIndex(confirmedAt, holdAt);
    if (confirmedAt !== -1) {
      this.leakStopped = true;
    }
    const toSend = cut === -1 ? unsent : unsent.slice(0, cut);
    const { emit } = longestHold(toSend, this.patterns);
    this.emitted += emit;
    return emit;
  }
}
