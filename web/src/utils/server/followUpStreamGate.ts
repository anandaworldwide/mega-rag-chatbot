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
import {
  isForcedRetryAnswerTooThin,
  isIncompleteRetrievalAnswer,
  stripLeadingRetrievalNarration,
} from "@/utils/server/tools/retrievalTools";

/** Hold all follow-up text until the raw prefix has this many words. */
export const FOLLOW_UP_STREAM_PREFIX_WORD_COUNT = 80;

const TOOL_NAMES = ["search_more_sources", "get_adjacent_chunks"] as const;
const MAX_HOLD_PREFIX = Math.max(...TOOL_NAMES.map((name) => name.length), 8);

const CONFIRMED_TOOL_NAME = /\b(?:search_more_sources|get_adjacent_chunks)\b/i;
const CONFIRMED_TOOL_TAG =
  /<(?:function_call|parameter|tool_call|search_more_sources|get_adjacent_chunks)\b/i;
const CONFIRMED_TOOL_JSON_NAME =
  /\{\s*"name"\s*:\s*"(?:search_more_sources|get_adjacent_chunks)"/i;
const CONFIRMED_TOOL_FENCE = /```[\s\S]*?(?:search_more_sources|get_adjacent_chunks)/i;
const BRACE_THEN_QUOTE = /\{\s*"/;
const BRACKET_THEN_BRACE = /\[\s*\{/;
const TAG_START = /<[A-Za-z/]/;
const CODE_FENCE = /```/;
const INCOMPLETE_MARKDOWN_PREFIX = /^(?:\s*>\s*)*(?:(?:[-*+]|\d+[.)])\s*)?$/;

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
    trimmed.startsWith("```")
  );
}

/**
 * True when the text contains a confirmed tool-shaped leak.
 * A harmless code fence that names no tool is not a leak.
 */
export function containsConfirmedToolShapedText(text: string): boolean {
  if (!text) {
    return false;
  }
  return (
    CONFIRMED_TOOL_NAME.test(text) ||
    CONFIRMED_TOOL_TAG.test(text) ||
    CONFIRMED_TOOL_JSON_NAME.test(text) ||
    CONFIRMED_TOOL_FENCE.test(text)
  );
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

function findConfirmedToolIndex(text: string): number {
  return minIndex(
    firstMatchIndex(text, CONFIRMED_TOOL_NAME),
    firstMatchIndex(text, CONFIRMED_TOOL_TAG),
    firstMatchIndex(text, CONFIRMED_TOOL_JSON_NAME),
    firstMatchIndex(text, CONFIRMED_TOOL_FENCE)
  );
}

function findToolNameIndex(text: string): number {
  let first = -1;
  const lower = text.toLowerCase();
  for (const name of TOOL_NAMES) {
    const index = lower.indexOf(name);
    if (index !== -1 && (first === -1 || index < first)) {
      first = index;
    }
  }
  return first;
}

/**
 * First index of a stream hold: brace then quote, bracket then brace,
 * tag start, code fence, or a tool name.
 */
function findStreamHoldIndex(text: string): number {
  return minIndex(
    firstMatchIndex(text, BRACE_THEN_QUOTE),
    firstMatchIndex(text, BRACKET_THEN_BRACE),
    firstMatchIndex(text, TAG_START),
    firstMatchIndex(text, CODE_FENCE),
    findToolNameIndex(text)
  );
}

function restFailsEndChecks(rest: string): boolean {
  if (!rest.trim()) {
    return false;
  }
  if (containsConfirmedToolShapedText(rest)) {
    return true;
  }
  return (
    BRACE_THEN_QUOTE.test(rest) ||
    BRACKET_THEN_BRACE.test(rest) ||
    TAG_START.test(rest) ||
    CODE_FENCE.test(rest)
  );
}

function sliceBeforeStreamHold(text: string): string {
  const cut = minIndex(findConfirmedToolIndex(text), findStreamHoldIndex(text));
  if (cut === -1) {
    return text;
  }
  return text.slice(0, cut);
}

function isHoldPrefix(suffix: string): boolean {
  if (!suffix) {
    return false;
  }
  if (/^`{1,2}$/.test(suffix)) {
    return true;
  }
  if (/^\{[\s]*$/.test(suffix)) {
    return true;
  }
  if (/^\[[\s]*$/.test(suffix)) {
    return true;
  }
  if (suffix === "<") {
    return true;
  }
  const lower = suffix.toLowerCase();
  return TOOL_NAMES.some((name) => name.startsWith(lower) && lower.length < name.length);
}

/**
 * Hold a short tail that can still grow into a Z1 trigger.
 * This matches the TechniqueRefusalStreamFilter prefix hold pattern.
 */
export function longestToolTriggerPrefixHold(buffer: string): { emit: string; hold: string } {
  const max = Math.min(buffer.length, MAX_HOLD_PREFIX);
  for (let length = max; length > 0; length -= 1) {
    const suffix = buffer.slice(-length);
    if (isHoldPrefix(suffix)) {
      return { emit: buffer.slice(0, -length), hold: suffix };
    }
  }
  return { emit: buffer, hold: "" };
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
    if (this.leakStopped || restFailsEndChecks(rest)) {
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
    const safe = sliceBeforeStreamHold(this.raw);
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
    const confirmedAt = findConfirmedToolIndex(unsent);
    const holdAt = findStreamHoldIndex(unsent);
    const cut = minIndex(confirmedAt, holdAt);
    if (confirmedAt !== -1) {
      this.leakStopped = true;
    }
    const toSend = cut === -1 ? unsent : unsent.slice(0, cut);
    const { emit } = longestToolTriggerPrefixHold(toSend);
    this.emitted += emit;
    return emit;
  }
}
