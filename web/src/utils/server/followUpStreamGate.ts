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

const TOOL_CALL_KEYS = ["tool_calls", "function", "name", "arguments", "parameters"] as const;

function isQuoteChar(ch: string | undefined): boolean {
  return ch === '"' || ch === "'" || ch === "\u201C" || ch === "\u201D" || ch === "\u2018" || ch === "\u2019";
}

function isSpaceChar(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
}

function isLetterChar(ch: string | undefined): boolean {
  if (!ch) {
    return false;
  }
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isIdentStart(ch: string | undefined): boolean {
  if (!ch) {
    return false;
  }
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || ch === "_";
}

function isIdentChar(ch: string | undefined): boolean {
  if (!ch) {
    return false;
  }
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    ch === "_"
  );
}

function isWordChar(ch: string | undefined): boolean {
  return isIdentChar(ch);
}

function skipSpaceForward(text: string, index: number): number {
  let i = index;
  while (i < text.length && isSpaceChar(text[i])) {
    i += 1;
  }
  return i;
}

function skipSpaceBack(text: string, index: number): number {
  let i = index;
  while (i >= 0 && isSpaceChar(text[i])) {
    i -= 1;
  }
  return i;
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
  namesLower: string[];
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
  return {
    names,
    namesLower: names.map((name) => name.toLowerCase()),
    maxHoldPrefix: Math.max(...names.map((name) => name.length), 64),
  };
}

const DEFAULT_PATTERNS = compileToolShapePatterns(FALLBACK_TOOL_NAMES);
const SCAN_OVERLAP = 64;

export function countFollowUpWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function startsWithFence(text: string): boolean {
  return text.startsWith("```") || text.startsWith("~~~");
}

/**
 * True when the trimmed text starts with a shape that must use the full hold.
 */
export function trimmedStartsWithFullHoldShape(text: string): boolean {
  const trimmed = text.trimStart();
  return trimmed.startsWith("{") || trimmed.startsWith("[") || trimmed.startsWith("<") || startsWithFence(trimmed);
}

function minIndex(...indexes: number[]): number {
  const found = indexes.filter((index) => index !== -1);
  if (found.length === 0) {
    return -1;
  }
  return Math.min(...found);
}

function findFenceIndex(text: string): number {
  return minIndex(text.indexOf("```"), text.indexOf("~~~"));
}

function findToolNameIndex(text: string, patterns: ToolShapePatterns): number {
  let first = -1;
  const lower = text.toLowerCase();
  for (const name of patterns.namesLower) {
    const index = lower.indexOf(name);
    if (index !== -1 && (first === -1 || index < first)) {
      first = index;
    }
  }
  return first;
}

function findConfirmedFenceIndex(text: string, patterns: ToolShapePatterns): number {
  const fenceAt = findFenceIndex(text);
  if (fenceAt === -1) {
    return -1;
  }
  const rest = text.slice(fenceAt + 3);
  return findToolNameIndex(rest, patterns) === -1 ? -1 : fenceAt;
}

function findBraceThenQuote(text: string): number {
  let from = 0;
  while (from < text.length) {
    const brace = text.indexOf("{", from);
    if (brace === -1) {
      return -1;
    }
    const next = skipSpaceForward(text, brace + 1);
    if (next < text.length && isQuoteChar(text[next])) {
      return brace;
    }
    from = brace + 1;
  }
  return -1;
}

function findBracketThenBrace(text: string): number {
  let from = 0;
  while (from < text.length) {
    const bracket = text.indexOf("[", from);
    if (bracket === -1) {
      return -1;
    }
    const next = skipSpaceForward(text, bracket + 1);
    if (next < text.length && text[next] === "{") {
      return bracket;
    }
    from = bracket + 1;
  }
  return -1;
}

function isHttpUrlAt(text: string, ltIndex: number): boolean {
  const rest = text.slice(ltIndex + 1).toLowerCase();
  if (rest.startsWith("https://") || rest.startsWith("http://")) {
    return true;
  }
  if ("https://".startsWith(rest) || "http://".startsWith(rest)) {
    return true;
  }
  return false;
}

function findTagStartIndex(text: string): number {
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== "<") {
      continue;
    }
    const next = text[i + 1];
    if (next === "|" || next === "/") {
      return i;
    }
    if (isHttpUrlAt(text, i)) {
      continue;
    }
    if (isLetterChar(next)) {
      const prev = i > 0 ? text[i - 1] : "";
      if (isWordChar(prev)) {
        continue;
      }
      return i;
    }
  }
  return -1;
}

function isLineStart(text: string, index: number): boolean {
  if (index <= 0) {
    return true;
  }
  let i = index - 1;
  while (i >= 0 && (text[i] === " " || text[i] === "\t")) {
    i -= 1;
  }
  return i < 0 || text[i] === "\n" || text[i] === "\r";
}

function openBraceDepth(text: string, end: number): number {
  let depth = 0;
  const limit = Math.min(end, text.length);
  for (let i = 0; i < limit; i += 1) {
    const ch = text[i];
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}" && depth > 0) {
      depth -= 1;
    }
  }
  return depth;
}

function readQuotedIdent(
  text: string,
  index: number
): { ident: string; start: number; end: number } | null {
  if (!isQuoteChar(text[index])) {
    return null;
  }
  if (!isIdentStart(text[index + 1])) {
    return null;
  }
  let j = index + 1;
  while (j < text.length && isIdentChar(text[j])) {
    j += 1;
  }
  if (!isQuoteChar(text[j])) {
    return null;
  }
  return { ident: text.slice(index + 1, j), start: index, end: j + 1 };
}

function findQuotedKeyHold(text: string): number {
  let first = -1;
  for (let i = 0; i < text.length; i += 1) {
    const read = readQuotedIdent(text, i);
    if (!read) {
      continue;
    }
    const afterKey = skipSpaceForward(text, read.end);
    if (text[afterKey] !== ":") {
      continue;
    }
    const identLower = read.ident.toLowerCase();
    let hold = false;
    for (const key of TOOL_CALL_KEYS) {
      if (identLower === key) {
        hold = true;
        break;
      }
    }
    if (!hold) {
      const before = skipSpaceBack(text, read.start - 1);
      if (before >= 0 && (text[before] === "{" || text[before] === ",")) {
        hold = true;
      } else if (isLineStart(text, read.start) && openBraceDepth(text, read.start) > 0) {
        hold = true;
      }
    }
    if (hold && (first === -1 || read.start < first)) {
      first = read.start;
    }
  }
  return first;
}

const CONFIRMED_TAGS = ["function_call", "parameter", "tool_call"];

function findConfirmedTagIndex(text: string, patterns: ToolShapePatterns): number {
  const lower = text.toLowerCase();
  const tags = CONFIRMED_TAGS.concat(patterns.namesLower);
  let first = -1;
  for (const tag of tags) {
    const needle = `<${tag}`;
    let from = 0;
    while (from < lower.length) {
      const index = lower.indexOf(needle, from);
      if (index === -1) {
        break;
      }
      const after = index + needle.length;
      const next = lower[after];
      if (!next || !isIdentChar(next)) {
        if (first === -1 || index < first) {
          first = index;
        }
        break;
      }
      from = index + 1;
    }
  }
  return first;
}

function findConfirmedJsonNameIndex(text: string, patterns: ToolShapePatterns): number {
  let from = 0;
  while (from < text.length) {
    const brace = text.indexOf("{", from);
    if (brace === -1) {
      return -1;
    }
    let i = skipSpaceForward(text, brace + 1);
    if (!isQuoteChar(text[i])) {
      from = brace + 1;
      continue;
    }
    if (text.slice(i + 1, i + 5).toLowerCase() !== "name" || !isQuoteChar(text[i + 5])) {
      from = brace + 1;
      continue;
    }
    i = skipSpaceForward(text, i + 6);
    if (text[i] !== ":") {
      from = brace + 1;
      continue;
    }
    i = skipSpaceForward(text, i + 1);
    if (!isQuoteChar(text[i])) {
      from = brace + 1;
      continue;
    }
    i += 1;
    const restLower = text.slice(i).toLowerCase();
    for (const name of patterns.namesLower) {
      if (restLower.startsWith(name) && isQuoteChar(text[i + name.length])) {
        return brace;
      }
    }
    from = brace + 1;
  }
  return -1;
}

function containsConfirmedWith(text: string, patterns: ToolShapePatterns): boolean {
  if (!text) {
    return false;
  }
  return findConfirmedToolIndex(text, patterns) !== -1;
}

/**
 * True when the text contains a confirmed tool-shaped leak.
 * A harmless code fence that names no tool is not a leak.
 */
export function containsConfirmedToolShapedText(text: string): boolean {
  return containsConfirmedWith(text, DEFAULT_PATTERNS);
}

function findConfirmedToolIndex(text: string, patterns: ToolShapePatterns): number {
  return minIndex(
    findToolNameIndex(text, patterns),
    findConfirmedTagIndex(text, patterns),
    findConfirmedJsonNameIndex(text, patterns),
    findConfirmedFenceIndex(text, patterns)
  );
}

/**
 * First index of a stream hold: brace then quote, bracket then brace,
 * tag start, code fence, JSON key, or a tool name.
 */
function findStreamHoldIndex(text: string, patterns: ToolShapePatterns): number {
  return minIndex(
    findBraceThenQuote(text),
    findBracketThenBrace(text),
    findTagStartIndex(text),
    findFenceIndex(text),
    findQuotedKeyHold(text),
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
    findBraceThenQuote(rest) !== -1 ||
    findBracketThenBrace(rest) !== -1 ||
    findTagStartIndex(rest) !== -1 ||
    findFenceIndex(rest) !== -1 ||
    findQuotedKeyHold(rest) !== -1
  );
}

function isToolCallKeyPrefix(suffix: string): boolean {
  if (!suffix) {
    return false;
  }
  if (suffix.length === 1 && isQuoteChar(suffix[0])) {
    return true;
  }
  if (!isQuoteChar(suffix[0])) {
    return false;
  }
  let j = 1;
  while (j < suffix.length && isIdentChar(suffix[j])) {
    j += 1;
  }
  const ident = suffix.slice(1, j).toLowerCase();
  let couldBeKey = ident.length === 0;
  for (const key of TOOL_CALL_KEYS) {
    if (key.startsWith(ident)) {
      couldBeKey = true;
      break;
    }
  }
  if (!couldBeKey) {
    return false;
  }
  if (j === suffix.length) {
    return true;
  }
  if (!isQuoteChar(suffix[j])) {
    return false;
  }
  j += 1;
  j = skipSpaceForward(suffix, j);
  if (j === suffix.length) {
    return true;
  }
  if (suffix[j] !== ":") {
    return false;
  }
  j = skipSpaceForward(suffix, j + 1);
  return j === suffix.length;
}

function isCommaKeyPrefix(suffix: string): boolean {
  if (!suffix || suffix[0] !== ",") {
    return false;
  }
  const next = skipSpaceForward(suffix, 1);
  if (next === suffix.length) {
    return true;
  }
  return isToolCallKeyPrefix(suffix.slice(next));
}

function isBraceOnlyPrefix(suffix: string): boolean {
  if (!suffix || suffix[0] !== "{") {
    return false;
  }
  return skipSpaceForward(suffix, 1) === suffix.length;
}

function isBracketOnlyPrefix(suffix: string): boolean {
  if (!suffix || suffix[0] !== "[") {
    return false;
  }
  return skipSpaceForward(suffix, 1) === suffix.length;
}

function isHoldPrefix(suffix: string, patterns: ToolShapePatterns): boolean {
  if (!suffix) {
    return false;
  }
  if (suffix === "`" || suffix === "``") {
    return true;
  }
  if (suffix === "~" || suffix === "~~") {
    return true;
  }
  if (isBraceOnlyPrefix(suffix) || isBracketOnlyPrefix(suffix)) {
    return true;
  }
  if (suffix === "<" || suffix === "<|") {
    return true;
  }
  if (isToolCallKeyPrefix(suffix) || isCommaKeyPrefix(suffix)) {
    return true;
  }
  const lower = suffix.toLowerCase();
  return patterns.namesLower.some((name) => name.startsWith(lower) && lower.length < name.length);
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

function isIncompleteMarkdownPrefix(line: string): boolean {
  let i = 0;
  while (i < line.length && (line[i] === " " || line[i] === "\t")) {
    i += 1;
  }
  while (i < line.length && line[i] === ">") {
    i += 1;
    if (i < line.length && (line[i] === " " || line[i] === "\t")) {
      i += 1;
    }
    while (i < line.length && (line[i] === " " || line[i] === "\t")) {
      i += 1;
    }
  }
  if (i === line.length) {
    return true;
  }
  if (line[i] === "-" || line[i] === "*" || line[i] === "+") {
    i += 1;
    return i === line.length || ((line[i] === " " || line[i] === "\t") && skipSpaceForward(line, i) === line.length);
  }
  if (line[i] >= "0" && line[i] <= "9") {
    while (i < line.length && line[i] >= "0" && line[i] <= "9") {
      i += 1;
    }
    if (line[i] === "." || line[i] === ")") {
      i += 1;
      return i === line.length || ((line[i] === " " || line[i] === "\t") && skipSpaceForward(line, i) === line.length);
    }
  }
  return false;
}

/**
 * True when the current line is an attribution line, or can still become one.
 * Hold that line until a newline arrives.
 */
export function couldBeAttributionLine(line: string): boolean {
  if (isQuoteAttributionLine(line)) {
    return true;
  }
  if (isIncompleteMarkdownPrefix(line)) {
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
  private rawScannedTo = 0;
  private cachedRawHold = -1;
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

  private firstHoldInRaw(): number {
    if (this.cachedRawHold !== -1) {
      return this.cachedRawHold;
    }
    const from = Math.max(0, this.rawScannedTo - SCAN_OVERLAP);
    const slice = this.raw.slice(from);
    const rel = minIndex(findConfirmedToolIndex(slice, this.patterns), findStreamHoldIndex(slice, this.patterns));
    this.rawScannedTo = this.raw.length;
    if (rel === -1) {
      return -1;
    }
    this.cachedRawHold = from + rel;
    return this.cachedRawHold;
  }

  private prefixGateOpen(): boolean {
    const cut = this.firstHoldInRaw();
    const safe = cut === -1 ? this.raw : this.raw.slice(0, cut);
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
