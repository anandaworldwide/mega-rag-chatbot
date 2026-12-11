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
 *     A safe remainder may be appended only as new text.
 */

import { isQuoteAttributionLine, stripQuotedTitlesFromAttributionLines } from "@/utils/server/quoteAttribution";
import {
  isForcedRetryAnswerTooThin,
  isIncompleteRetrievalAnswer,
  stripLeadingRetrievalNarration,
} from "@/utils/server/tools/retrievalTools";

/** Hold all follow-up text until the raw prefix has this many words. */
export const FOLLOW_UP_STREAM_PREFIX_WORD_COUNT = 80;

/**
 * Complete forms that must never go to the client during the stream.
 * A suffix that can still grow into one of these is held.
 */
const STREAM_HOLD_TRIGGERS = [
  "search_more_sources",
  "get_adjacent_chunks",
  "<function_call",
  "<parameter",
  "<tool_call",
  "<search_more_sources",
  "<get_adjacent_chunks",
  '{"name',
  '{ "name',
  "```",
];

const MAX_TRIGGER_PREFIX = Math.max(...STREAM_HOLD_TRIGGERS.map((trigger) => trigger.length));

const CONFIRMED_TOOL_NAME = /\b(?:search_more_sources|get_adjacent_chunks)\b/i;
const CONFIRMED_TOOL_TAG =
  /<(?:function_call|parameter|tool_call|search_more_sources|get_adjacent_chunks)\b/i;
const CONFIRMED_TOOL_JSON_NAME =
  /\{\s*"name"\s*:\s*"(?:search_more_sources|get_adjacent_chunks)"/i;
const CONFIRMED_TOOL_FENCE = /```[\s\S]*?(?:search_more_sources|get_adjacent_chunks)/i;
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

function findFirstHoldTriggerIndex(text: string): number {
  let first = -1;
  const lower = text.toLowerCase();
  for (const trigger of STREAM_HOLD_TRIGGERS) {
    const index = lower.indexOf(trigger.toLowerCase());
    if (index !== -1 && (first === -1 || index < first)) {
      first = index;
    }
  }
  return first;
}

function findConfirmedToolIndex(text: string): number {
  const patterns = [CONFIRMED_TOOL_NAME, CONFIRMED_TOOL_TAG, CONFIRMED_TOOL_JSON_NAME, CONFIRMED_TOOL_FENCE];
  let first = -1;
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    const match = pattern.exec(text);
    if (match && typeof match.index === "number" && (first === -1 || match.index < first)) {
      first = match.index;
    }
  }
  return first;
}

function sliceBeforeStreamHold(text: string): string {
  const confirmedAt = findConfirmedToolIndex(text);
  const holdAt = findFirstHoldTriggerIndex(text);
  let end = text.length;
  if (confirmedAt !== -1) {
    end = Math.min(end, confirmedAt);
  }
  if (holdAt !== -1) {
    end = Math.min(end, holdAt);
  }
  return text.slice(0, end);
}

function isTriggerPrefix(suffix: string): boolean {
  if (!suffix) {
    return false;
  }
  const lower = suffix.toLowerCase();
  return STREAM_HOLD_TRIGGERS.some(
    (trigger) => trigger.toLowerCase().startsWith(lower) && suffix.length <= trigger.length
  );
}

/**
 * Hold a short tail that can still grow into a Z1 trigger.
 * This matches the TechniqueRefusalStreamFilter prefix hold pattern.
 */
export function longestToolTriggerPrefixHold(buffer: string): { emit: string; hold: string } {
  const max = Math.min(buffer.length, MAX_TRIGGER_PREFIX);
  for (let length = max; length > 0; length -= 1) {
    const suffix = buffer.slice(-length);
    if (isTriggerPrefix(suffix)) {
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
    const fullChecksPass =
      !isIncompleteRetrievalAnswer(stripped) && !isForcedRetryAnswerTooThin(stripped);
    if (fullChecksPass && !containsConfirmedToolShapedText(rest)) {
      this.emitted += rest;
      return { emit: rest, usedFullHoldEnd: false, leakStopped: false };
    }
    if (containsConfirmedToolShapedText(rest)) {
      this.leakStopped = true;
      return { emit: "", usedFullHoldEnd: false, leakStopped: true };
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
    const holdAt = findFirstHoldTriggerIndex(unsent);
    let toSend = unsent;
    if (confirmedAt !== -1) {
      toSend = unsent.slice(0, confirmedAt);
      this.leakStopped = true;
    } else if (holdAt !== -1) {
      toSend = unsent.slice(0, holdAt);
    }
    const { emit } = longestToolTriggerPrefixHold(toSend);
    this.emitted += emit;
    return emit;
  }
}
