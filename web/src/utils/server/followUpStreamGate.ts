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

import {
  attributionLineCleanupSettled,
  isQuoteAttributionLine,
  stripQuotedTitlesFromAttributionLines,
} from "@/utils/server/quoteAttribution";
import { TOOL_DEFINITIONS } from "@/utils/server/tools";
import {
  FIRST_PASS_NO_BREAK_CHAR_LIMIT,
  LEADING_NARRATION_WORD_LIMIT,
  firstPassNarrationStableText,
  isForcedRetryAnswerTooThin,
  isIncompleteRetrievalAnswer,
  RETRIEVAL_TOOL_DEFINITIONS,
  stripLeadingRetrievalNarration,
} from "@/utils/server/tools/retrievalTools";

/** Hold all follow-up text until the raw prefix has this many words. */
export const FOLLOW_UP_STREAM_PREFIX_WORD_COUNT = 80;

/** Stop the hold scan when unresolved held text reaches this size. */
export const FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT = 8000;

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

function quotedIdentOpenIndex(text: string, close: number): number {
  if (!isQuoteChar(text[close])) {
    return -1;
  }
  let j = close - 1;
  if (j < 0 || !isIdentChar(text[j])) {
    return -1;
  }
  while (j >= 0 && isIdentChar(text[j])) {
    j -= 1;
  }
  if (j < 0 || !isQuoteChar(text[j]) || !isIdentStart(text[j + 1])) {
    return -1;
  }
  return j;
}

function rewindOpenMarker(text: string, from: number): number {
  let i = from;
  if (i > text.length) {
    i = text.length;
  }
  while (i > 0 && isSpaceChar(text[i - 1])) {
    i -= 1;
  }
  if (i <= 0) {
    return from;
  }
  const prev = text[i - 1];
  if (prev === "{" || prev === "[" || prev === ",") {
    return i - 1;
  }
  if (isQuoteChar(prev)) {
    const start = quotedIdentOpenIndex(text, i - 1);
    if (start !== -1) {
      return start;
    }
  }
  if (prev === ":") {
    let j = i - 2;
    while (j >= 0 && isSpaceChar(text[j])) {
      j -= 1;
    }
    if (j >= 0 && isQuoteChar(text[j])) {
      const start = quotedIdentOpenIndex(text, j);
      if (start !== -1) {
        return start;
      }
    }
  }
  return from;
}

function openMarkerTailLength(buffer: string): number {
  if (!buffer) {
    return 0;
  }
  let i = buffer.length - 1;
  while (i >= 0 && isSpaceChar(buffer[i])) {
    i -= 1;
  }
  let sawColon = false;
  if (i >= 0 && buffer[i] === ":") {
    sawColon = true;
    i -= 1;
    while (i >= 0 && isSpaceChar(buffer[i])) {
      i -= 1;
    }
  }
  if (i < 0) {
    return 0;
  }
  if (!sawColon && (buffer[i] === "{" || buffer[i] === "[" || buffer[i] === ",")) {
    return buffer.length - i;
  }
  if (isQuoteChar(buffer[i])) {
    const start = quotedIdentOpenIndex(buffer, i);
    if (start !== -1) {
      return buffer.length - start;
    }
  }
  return 0;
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

function clampUntil(text: string, until: number | undefined): number {
  if (until === undefined || until > text.length) {
    return text.length;
  }
  return until;
}

function equalsIgnoreCaseAt(text: string, index: number, needleLower: string): boolean {
  if (index < 0 || index + needleLower.length > text.length) {
    return false;
  }
  for (let k = 0; k < needleLower.length; k += 1) {
    let code = text.charCodeAt(index + k);
    if (code >= 65 && code <= 90) {
      code += 32;
    }
    if (code !== needleLower.charCodeAt(k)) {
      return false;
    }
  }
  return true;
}

function findFenceIndex(text: string, from = 0, until?: number): number {
  const limit = clampUntil(text, until);
  const ticks = text.indexOf("```", from);
  const tildes = text.indexOf("~~~", from);
  const ticksAt = ticks !== -1 && ticks < limit ? ticks : -1;
  const tildesAt = tildes !== -1 && tildes < limit ? tildes : -1;
  return minIndex(ticksAt, tildesAt);
}

function toolNameStartsAt(text: string, index: number, patterns: ToolShapePatterns): boolean {
  for (const name of patterns.namesLower) {
    if (equalsIgnoreCaseAt(text, index, name)) {
      return true;
    }
  }
  return false;
}

function findToolNameIndex(text: string, patterns: ToolShapePatterns, from = 0, until?: number): number {
  const limit = clampUntil(text, until);
  for (let i = from; i < limit; i += 1) {
    if (toolNameStartsAt(text, i, patterns)) {
      return i;
    }
  }
  return -1;
}

function findConfirmedFenceIndex(text: string, patterns: ToolShapePatterns, from = 0, until?: number): number {
  const fenceAt = findFenceIndex(text, from, until);
  if (fenceAt === -1) {
    return -1;
  }
  return findToolNameIndex(text, patterns, fenceAt + 3, until) === -1 ? -1 : fenceAt;
}

function findBraceThenQuote(text: string, from = 0, until?: number): number {
  const limit = clampUntil(text, until);
  let index = from;
  while (index < limit) {
    const brace = text.indexOf("{", index);
    if (brace === -1 || brace >= limit) {
      return -1;
    }
    const next = skipSpaceForward(text, brace + 1);
    if (next < text.length && isQuoteChar(text[next])) {
      return brace;
    }
    index = brace + 1;
  }
  return -1;
}

function findBracketThenBrace(text: string, from = 0, until?: number): number {
  const limit = clampUntil(text, until);
  let index = from;
  while (index < limit) {
    const bracket = text.indexOf("[", index);
    if (bracket === -1 || bracket >= limit) {
      return -1;
    }
    const next = skipSpaceForward(text, bracket + 1);
    if (next < text.length && text[next] === "{") {
      return bracket;
    }
    index = bracket + 1;
  }
  return -1;
}

function isHttpUrlAt(text: string, ltIndex: number): boolean {
  const start = ltIndex + 1;
  if (start >= text.length) {
    return false;
  }
  const restLen = text.length - start;
  const windowLen = Math.min(8, restLen);
  let window = "";
  for (let k = 0; k < windowLen; k += 1) {
    let code = text.charCodeAt(start + k);
    if (code >= 65 && code <= 90) {
      code += 32;
    }
    window += String.fromCharCode(code);
  }
  if (restLen >= 8) {
    return window.startsWith("https://") || window.startsWith("http://");
  }
  return "https://".startsWith(window) || "http://".startsWith(window);
}

function findTagStartIndex(text: string, from = 0, until?: number): number {
  const limit = clampUntil(text, until);
  for (let i = from; i < limit; i += 1) {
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

function findQuotedKeyHold(text: string, from = 0, until?: number): number {
  const limit = clampUntil(text, until);
  let depth = from > 0 ? openBraceDepth(text, from) : 0;
  for (let i = from; i < limit; i += 1) {
    const read = readQuotedIdent(text, i);
    if (read) {
      const afterKey = skipSpaceForward(text, read.end);
      if (text[afterKey] === ":") {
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
          } else if (isLineStart(text, read.start) && depth > 0) {
            hold = true;
          }
        }
        if (hold) {
          return read.start;
        }
      }
    }
    if (text[i] === "{") {
      depth += 1;
    } else if (text[i] === "}" && depth > 0) {
      depth -= 1;
    }
  }
  return -1;
}

const CONFIRMED_TAGS = ["function_call", "parameter", "tool_call"];

function confirmedTagStartsAt(text: string, index: number, patterns: ToolShapePatterns): boolean {
  if (text[index] !== "<") {
    return false;
  }
  const tags = CONFIRMED_TAGS.concat(patterns.namesLower);
  for (const tag of tags) {
    if (equalsIgnoreCaseAt(text, index + 1, tag)) {
      const after = index + 1 + tag.length;
      const next = text[after];
      if (!next || !isIdentChar(next)) {
        return true;
      }
    }
  }
  return false;
}

function findConfirmedTagIndex(text: string, patterns: ToolShapePatterns, from = 0, until?: number): number {
  const limit = clampUntil(text, until);
  for (let i = from; i < limit; i += 1) {
    if (confirmedTagStartsAt(text, i, patterns)) {
      return i;
    }
  }
  return -1;
}

function findConfirmedJsonNameIndex(text: string, patterns: ToolShapePatterns, from = 0, until?: number): number {
  const limit = clampUntil(text, until);
  let index = from;
  while (index < limit) {
    const brace = text.indexOf("{", index);
    if (brace === -1 || brace >= limit) {
      return -1;
    }
    let i = skipSpaceForward(text, brace + 1);
    if (!isQuoteChar(text[i])) {
      index = brace + 1;
      continue;
    }
    if (!equalsIgnoreCaseAt(text, i + 1, "name") || !isQuoteChar(text[i + 5])) {
      index = brace + 1;
      continue;
    }
    i = skipSpaceForward(text, i + 6);
    if (text[i] !== ":") {
      index = brace + 1;
      continue;
    }
    i = skipSpaceForward(text, i + 1);
    if (!isQuoteChar(text[i])) {
      index = brace + 1;
      continue;
    }
    i += 1;
    for (const name of patterns.namesLower) {
      if (equalsIgnoreCaseAt(text, i, name) && isQuoteChar(text[i + name.length])) {
        return brace;
      }
    }
    index = brace + 1;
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

function firstMatch(from: number, finders: Array<() => number>): number {
  let best = -1;
  for (const find of finders) {
    const index = find();
    if (index === from) {
      return from;
    }
    if (index !== -1 && (best === -1 || index < best)) {
      best = index;
    }
  }
  return best;
}

function findConfirmedToolIndex(text: string, patterns: ToolShapePatterns, from = 0, until?: number): number {
  return firstMatch(from, [
    () => findConfirmedJsonNameIndex(text, patterns, from, until),
    () => findToolNameIndex(text, patterns, from, until),
    () => findConfirmedTagIndex(text, patterns, from, until),
    () => findConfirmedFenceIndex(text, patterns, from, until),
  ]);
}

/**
 * First index of a stream hold: brace then quote, bracket then brace,
 * tag start, code fence, JSON key, or a tool name.
 */
function findStreamHoldIndex(text: string, patterns: ToolShapePatterns, from = 0, until?: number): number {
  return firstMatch(from, [
    () => findBraceThenQuote(text, from, until),
    () => findBracketThenBrace(text, from, until),
    () => findTagStartIndex(text, from, until),
    () => findFenceIndex(text, from, until),
    () => findQuotedKeyHold(text, from, until),
    () => findToolNameIndex(text, patterns, from, until),
  ]);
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
  const markerLen = openMarkerTailLength(buffer);
  if (markerLen > 0) {
    return { emit: buffer.slice(0, -markerLen), hold: buffer.slice(-markerLen) };
  }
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

function couldStillBecomeListMarker(line: string): boolean {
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
  if (i >= line.length || line[i] < "0" || line[i] > "9") {
    return false;
  }
  while (i < line.length && line[i] >= "0" && line[i] <= "9") {
    i += 1;
  }
  return i === line.length;
}

/**
 * True when the line is still a run of markdown prefixes with no body.
 * Walks every marker, the same as MARKDOWN_LINE_PREFIX on flag off.
 */
function isIncompleteFirstPassPrefix(line: string): boolean {
  let i = 0;
  const length = line.length;
  const skipSpaces = (): void => {
    while (i < length && (line[i] === " " || line[i] === "\t")) {
      i += 1;
    }
  };
  skipSpaces();
  while (i < length && line[i] === ">") {
    i += 1;
    skipSpaces();
  }
  if (i === length) {
    return true;
  }
  while (i < length) {
    const ch = line[i];
    if (ch === "-" || ch === "*" || ch === "+") {
      i += 1;
      if (i === length) {
        return true;
      }
      if (line[i] !== " " && line[i] !== "\t") {
        return false;
      }
      skipSpaces();
      if (i === length) {
        return true;
      }
      continue;
    }
    if (ch >= "0" && ch <= "9") {
      while (i < length && line[i] >= "0" && line[i] <= "9") {
        i += 1;
      }
      if (i === length) {
        return true;
      }
      if (line[i] !== "." && line[i] !== ")") {
        return false;
      }
      i += 1;
      if (i === length) {
        return true;
      }
      if (line[i] !== " " && line[i] !== "\t") {
        return false;
      }
      skipSpaces();
      if (i === length) {
        return true;
      }
      continue;
    }
    return false;
  }
  return true;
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

function isSentenceEndMarkChar(ch: string): boolean {
  return ch === "." || ch === "?" || ch === "!" || ch === "…";
}

function isLookaheadChar(ch: string, afterSpace: boolean): boolean {
  if ((ch >= "A" && ch <= "Z") || ch === '"' || ch === "“" || ch === "*" || ch === "_" || ch === "#" || ch === "`" || ch === ">" || ch === "[") {
    return true;
  }
  return afterSpace && ((ch >= "0" && ch <= "9") || ch === "-");
}

/**
 * Hold a first-pass open line when quote-title cleanup can still change it.
 */
export function shouldHoldFirstPassOpenLine(line: string, atEnd: boolean): boolean {
  if (atEnd) {
    return false;
  }
  if (isIncompleteFirstPassPrefix(line) || couldStillBecomeListMarker(line)) {
    if (line.length > FIRST_PASS_NO_BREAK_CHAR_LIMIT) {
      return false;
    }
    return true;
  }
  if (!couldBeAttributionLine(line)) {
    return false;
  }
  return !attributionLineCleanupSettled(line);
}

let firstPassLineStripForTest: ((line: string) => string) | null = null;

/** Test seam. Production callers leave this unset. */
export function setFirstPassLineStripForTest(fn: ((line: string) => string) | null): void {
  firstPassLineStripForTest = fn;
}

/**
 * First-pass hold for the two flag-off end cleanups.
 * Each push reads only the new chunk. It does not rescan a stable prefix.
 */
export class FirstPassCleanupHold {
  private raw = "";
  private emitted = "";
  private remainingStart = 0;
  private narrationResolved = false;
  private bodyStart = 0;
  private openWordCount = 0;
  private inWord = false;
  private openHasSpace = false;
  private endRunStart = -1;
  private pendingLeadEnd = -1;
  private markAt = 0;
  private lineRaw = "";
  private lineEmitted = "";
  private lineFree = false;
  private bodyCopied = 0;
  private failOpen = false;

  rawText(): string {
    return this.raw;
  }

  emittedText(): string {
    return this.emitted;
  }

  push(chunk: string): string {
    if (!chunk) {
      return "";
    }
    this.raw += chunk;
    return this.flush(false);
  }

  finish(): string {
    return this.flush(true);
  }

  private feedCharCounts(ch: string): void {
    if (/\s/.test(ch)) {
      this.openHasSpace = true;
      this.inWord = false;
    } else if (!this.inWord) {
      this.inWord = true;
      this.openWordCount += 1;
    }
  }

  private lookaheadAt(index: number): boolean {
    if (index >= this.raw.length) {
      return false;
    }
    const ch = this.raw[index];
    if (isLookaheadChar(ch, false)) {
      return true;
    }
    if (!/\s/.test(ch)) {
      return false;
    }
    let j = index + 1;
    while (j < this.raw.length && /\s/.test(this.raw[j])) {
      j += 1;
    }
    if (j >= this.raw.length) {
      return false;
    }
    return isLookaheadChar(this.raw[j], true);
  }

  private takeCompletedLeadEnd(): number {
    while (this.markAt < this.raw.length) {
      const i = this.markAt;
      const ch = this.raw[i];
      if (i >= this.remainingStart) {
        this.feedCharCounts(ch);
      }
      this.markAt += 1;
      if (this.pendingLeadEnd >= 0) {
        if (this.lookaheadAt(this.pendingLeadEnd)) {
          const end = this.pendingLeadEnd;
          this.pendingLeadEnd = -1;
          this.endRunStart = -1;
          return end;
        }
        if (!/\s/.test(this.raw[this.pendingLeadEnd])) {
          this.pendingLeadEnd = -1;
        }
      }
      if (isSentenceEndMarkChar(ch)) {
        if (this.endRunStart < 0) {
          this.endRunStart = i;
        }
        continue;
      }
      if (this.endRunStart >= 0) {
        this.pendingLeadEnd = i;
        this.endRunStart = -1;
        if (this.lookaheadAt(this.pendingLeadEnd)) {
          const end = this.pendingLeadEnd;
          this.pendingLeadEnd = -1;
          return end;
        }
      }
    }
    return -1;
  }

  private resetOpenScan(): void {
    this.openWordCount = 0;
    this.inWord = false;
    this.openHasSpace = false;
    this.endRunStart = -1;
    this.pendingLeadEnd = -1;
  }

  private peelNarration(): void {
    const stripped = stripLeadingRetrievalNarration(this.raw);
    if (this.raw.endsWith(stripped)) {
      this.remainingStart = this.raw.length - stripped.length;
    }
    this.resetOpenScan();
  }

  private resolveBody(): void {
    this.peelNarration();
    this.bodyStart = this.remainingStart;
    this.narrationResolved = true;
  }

  private tryResolveNarration(atEnd: boolean): void {
    if (this.narrationResolved) {
      return;
    }
    const leadEnd = this.takeCompletedLeadEnd();
    if (leadEnd >= 0) {
      this.peelNarration();
      const leftover = this.raw.slice(this.remainingStart);
      if (firstPassNarrationStableText(leftover, atEnd) !== null) {
        this.resolveBody();
      }
      return;
    }
    if (this.openWordCount > LEADING_NARRATION_WORD_LIMIT) {
      this.resolveBody();
      return;
    }
    const openLen = this.raw.length - this.remainingStart;
    if (!this.openHasSpace && openLen > FIRST_PASS_NO_BREAK_CHAR_LIMIT) {
      this.resolveBody();
      return;
    }
    if (atEnd) {
      this.resolveBody();
    }
  }

  private emitLineClean(atEnd: boolean): string {
    if (this.failOpen) {
      const slice = this.lineRaw.slice(this.lineEmitted.length);
      this.lineEmitted = this.lineRaw;
      this.emitted += slice;
      this.lineFree = true;
      return slice;
    }
    if (shouldHoldFirstPassOpenLine(this.lineRaw, atEnd)) {
      return "";
    }
    const cleaned = firstPassLineStripForTest
      ? firstPassLineStripForTest(this.lineRaw)
      : stripQuotedTitlesFromAttributionLines(this.lineRaw);
    if (!cleaned.startsWith(this.lineEmitted)) {
      console.warn("⚠️ First-pass cleanup hold prefix check failed. Keep the sent text.");
      this.failOpen = true;
      const slice = this.lineRaw.slice(this.lineEmitted.length);
      this.lineEmitted = this.lineRaw;
      this.emitted += slice;
      this.lineFree = true;
      return slice;
    }
    const slice = cleaned.slice(this.lineEmitted.length);
    this.lineEmitted = cleaned;
    this.emitted += slice;
    this.lineFree = !shouldHoldFirstPassOpenLine(this.lineRaw, false);
    return slice;
  }

  private releaseBody(atEnd: boolean): string {
    const incoming = this.raw.slice(this.bodyStart + this.bodyCopied);
    this.bodyCopied += incoming.length;
    let out = "";
    for (let i = 0; i < incoming.length; i += 1) {
      const ch = incoming[i];
      if (this.failOpen || (this.lineFree && ch !== "\n")) {
        this.lineRaw += ch;
        this.lineEmitted += ch;
        this.emitted += ch;
        out += ch;
        continue;
      }
      this.lineRaw += ch;
      if (ch === "\n") {
        out += this.emitLineClean(true);
        this.lineRaw = "";
        this.lineEmitted = "";
        this.lineFree = false;
        continue;
      }
      if (!this.lineFree) {
        out += this.emitLineClean(atEnd && i === incoming.length - 1);
      }
    }
    if (atEnd && this.lineRaw) {
      out += this.emitLineClean(true);
    }
    return out;
  }

  private flush(atEnd: boolean): string {
    this.tryResolveNarration(atEnd);
    if (!this.narrationResolved) {
      return "";
    }
    return this.releaseBody(atEnd);
  }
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
  private unsentHoldLocked = false;
  private unsentScannedTo = 0;
  private displayReady = "";
  private displayOpen = "";
  private displayRawSeen = 0;
  private displayInit = false;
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
        if (this.raw.length >= FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT) {
          this.fullHold = true;
        }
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
    const overlap = this.patterns.maxHoldPrefix;
    const scanEnd = Math.min(this.raw.length, FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT);
    const from = rewindOpenMarker(this.raw, Math.max(0, this.rawScannedTo - overlap));
    if (from >= scanEnd) {
      return -1;
    }
    const holdAt = findStreamHoldIndex(this.raw, this.patterns, from, scanEnd);
    this.rawScannedTo = scanEnd;
    if (holdAt === -1) {
      return -1;
    }
    this.cachedRawHold = holdAt;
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

  private flushDisplayLines(): void {
    let nl = this.displayOpen.indexOf("\n");
    while (nl !== -1) {
      const line = this.displayOpen.slice(0, nl + 1);
      this.displayReady += stripQuotedTitlesFromAttributionLines(line);
      this.displayOpen = this.displayOpen.slice(nl + 1);
      nl = this.displayOpen.indexOf("\n");
    }
  }

  private syncDisplay(): void {
    if (!this.displayInit) {
      this.displayOpen = stripLeadingRetrievalNarration(this.raw);
      this.displayReady = "";
      this.flushDisplayLines();
      this.displayRawSeen = this.raw.length;
      this.displayInit = true;
      return;
    }
    if (this.displayRawSeen >= this.raw.length) {
      return;
    }
    this.displayOpen += this.raw.slice(this.displayRawSeen);
    this.displayRawSeen = this.raw.length;
    this.flushDisplayLines();
  }

  private displayText(): string {
    if (this.leakStopped) {
      return this.emitted;
    }
    this.syncDisplay();
    if (couldBeAttributionLine(this.displayOpen)) {
      return this.displayReady;
    }
    return this.displayReady + stripQuotedTitlesFromAttributionLines(this.displayOpen);
  }

  private releaseNextSlice(): string {
    const candidate = this.displayText();
    if (!candidate.startsWith(this.emitted)) {
      return "";
    }
    const unsent = candidate.slice(this.emitted.length);
    if (this.unsentHoldLocked) {
      return "";
    }
    const overlap = this.patterns.maxHoldPrefix;
    const scanEnd = Math.min(unsent.length, FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT);
    const from = rewindOpenMarker(unsent, Math.max(0, this.unsentScannedTo - overlap));
    const searchFrom = Math.min(from, scanEnd);
    const holdAt = findStreamHoldIndex(unsent, this.patterns, searchFrom, scanEnd);
    let confirmedAt = -1;
    if (holdAt === -1) {
      confirmedAt = findConfirmedToolIndex(unsent, this.patterns, searchFrom, scanEnd);
    } else {
      confirmedAt = findConfirmedToolIndex(unsent, this.patterns, holdAt, holdAt + overlap);
      if (confirmedAt !== holdAt) {
        confirmedAt = -1;
      }
    }
    const cut = minIndex(confirmedAt, holdAt);
    if (confirmedAt !== -1) {
      this.leakStopped = true;
    }
    if (cut === 0) {
      this.unsentHoldLocked = true;
      return "";
    }
    if (unsent.length >= FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT && cut === -1) {
      const toSend = unsent.slice(0, FOLLOW_UP_STREAM_HOLD_SCAN_LIMIT);
      const { emit } = longestHold(toSend, this.patterns);
      this.emitted += emit;
      this.unsentScannedTo = 0;
      return emit;
    }
    const toSend = cut === -1 ? unsent : unsent.slice(0, cut);
    const { emit } = longestHold(toSend, this.patterns);
    this.emitted += emit;
    if (cut === -1) {
      this.unsentScannedTo = 0;
    } else {
      this.unsentHoldLocked = true;
      this.unsentScannedTo = 0;
    }
    return emit;
  }
}
