/**
 * Retrieval tools for mid-answer RAG expansion.
 *
 * Bound to the answer model (non-Anthropic) when siteConfig.enableRetrievalTools is set.
 * The model can request adjacent chunks of a given source, or run a reformulated search.
 */

import type { Document } from "@langchain/core/documents";
import type { Index, RecordMetadata } from "@pinecone-database/pinecone";
import type { SiteConfig } from "@/types/siteConfig";
import {
  getConfiguredAccessLevels,
  isAccessControlEnabled,
  normalizeAccessLevelValue,
} from "@/utils/server/accessLevelUtils";
import { combineDocumentsFn } from "@/utils/server/ragDocumentUtils";
import {
  getEffectiveMinRetrievalScore,
  similaritySearchWithRelevance,
  type ScoredVectorStore,
} from "@/utils/server/retrievalRelevance";
import {
  buildVariableHumanMessage,
  isCachePromptLayoutEnabled,
  stripVariablePromptPlaceholders,
} from "@/utils/server/ttfbMetrics";
import { coerceSearchMoreSourcesQuery, type QuoteRoleDecision } from "@/utils/server/quotedSpanEmbedding";
import { stripQuotedTitlesFromAttributionLines } from "@/utils/server/quoteAttribution";

export const MAX_RETRIEVAL_TOOL_ITERATIONS = 2;
export const MAX_ADDED_RETRIEVAL_SOURCES = 8;
export const MAX_ADJACENT_BEFORE = 5;
export const MAX_ADJACENT_AFTER = 5;
/** Default ±1: enough to finish a cut-off passage without pulling a whole chapter window. */
export const DEFAULT_ADJACENT_BEFORE = 1;
export const DEFAULT_ADJACENT_AFTER = 1;
export const MAX_SEARCH_MORE_K = 8;
export const DEFAULT_SEARCH_MORE_K = 4;
/** Cap listPaginated pages so large books cannot stall the request. */
export const MAX_LIST_PAGES = 5;
export const MAX_LIST_IDS = 500;

export const RETRIEVAL_TOOL_NAMES = new Set(["get_adjacent_chunks", "search_more_sources"]);

/** Answer-first retrieval-tool policy (always on). Tools stay bound for intentional expansion. */
export const RETRIEVAL_TOOL_GUIDANCE = `## Retrieval tools
Default: answer from the given sources now. Do not call tools for simple definitions, glossary lookups, login/how-to questions, or when the sources already support a complete answer.

Only call a tool when one of these is clearly true:
- get_adjacent_chunks: a passage you need to quote cuts off mid-sentence/mid-thought; pass that source \`id\` and prefer ±1.
- search_more_sources: sources are clearly off-topic, empty of needed quotes, or too thin for a multi-part deliverable the user asked for (class/talk outline, research survey, quote pack, etc.). Pass a better query (same author/library/media filters apply). If the user quoted a book or source title while asking about a topic, pass the full topical question — not the title alone. If the user quoted a passage to find, pass that quoted passage as the query — not a request such as "more direct quotes from [authors]". If the user asked for a complete list of items, search for a source that lists them all (for example a table of contents, an index, or an overview) and set complete_list=true.

Do not call tools "just in case," to pad depth, or to explore neighboring numbered points that are off-topic.
At most ${MAX_RETRIEVAL_TOOL_ITERATIONS} tool rounds and about ${MAX_ADDED_RETRIEVAL_SOURCES} added sources.`;

/** Alias kept for older tests / call sites. */
export const RETRIEVAL_TOOL_GUIDANCE_CURBED = RETRIEVAL_TOOL_GUIDANCE;

export function getRetrievalToolGuidance(): string {
  return RETRIEVAL_TOOL_GUIDANCE;
}

export const RETRIEVAL_POST_TOOL_ANSWER_GUIDANCE = `## CRITICAL OVERRIDE — Retrieval finished
Retrieval tools are no longer available. Do not call \`search_more_sources\` or \`get_adjacent_chunks\`.
Do not emit JSON tool calls, TypeScript tool calls, fenced \`\`\`json / \`\`\`typescript tool payloads, or "Gathering…" / "I'll pull richer sources…" / "Pulling nearby…" narration.

Earlier prompt sections that say to use retrieval tools before answering are overridden for this turn.
The JSON sources above already include every document returned by your retrieval tools (and the original retrieval).

Answer the user's request completely now from those sources:
- If they asked for a class/talk outline or other multi-part deliverable, produce the full structured answer (all required sections), not a one-liner or partial draft.
- When they ask for quotations, copy a span from retrieved chunk content or transcript text, name the work, and use quotation marks only for that span. Titles, subtitles, and series lines are not quotations. Do not put quotation marks around a title, subtitle, series name, or show name on an attribution line. Give each quote its own attribution line.
- Follow the Quote-role instruction in Active Filters. If it says exact-passage lookup and the passage is not in the sources, say so in one sentence. Do not recite a neighboring story. If it says topical, do not treat quoted text as a missing exact passage.
- If sources are thin, briefly note what is missing, then still finish the best complete answer you can from what you have.
- If they asked for a complete list and the sources lack a full list, list every item you can cite and say which ones may be missing.
- Never end after only saying you will search or gather more.`;

export const RETRIEVAL_POST_TOOL_RETRY_GUIDANCE = `## After retrieval tools
The JSON sources above include any documents returned so far. If they are clearly insufficient, you may call one retrieval tool once more. Otherwise answer the user now with quoted spans copied from chunk content plus citations. Do not narrate searching in plain text — either call a tool or answer.
If the user asked for a complete list of items, search for a source that lists them all (for example a table of contents, an index, or an overview) before answering.`;

export const RETRIEVAL_FETCH_FAILED_USER_MESSAGE =
  "Additional source fetch failed. I could not finish a complete answer. Please try again.";

export const RETRIEVAL_ROUND_LIMIT_USER_MESSAGE =
  "I reached the limit for fetching more sources and could not finish a complete answer. Please try again.";

export const RETRIEVAL_INCOMPLETE_USER_MESSAGE =
  "I could not finish a complete answer. Please try again.";

export const RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE =
  "I could not finish a complete answer after fetching additional sources. Please try again.";

/** Extra source budget when search_more_sources sets complete_list. */
export const COMPLETE_LIST_ADDED_RETRIEVAL_SOURCES = 16;

/**
 * True when a search_more_sources call asks for a complete list.
 * Accepts boolean true, 1, or the string "true".
 */
export function parseCompleteListFlag(args: Record<string, unknown> | null | undefined): boolean {
  if (!args) {
    return false;
  }
  const value = args.complete_list;
  if (value === true || value === 1) {
    return true;
  }
  if (typeof value === "string" && value.trim().toLowerCase() === "true") {
    return true;
  }
  return false;
}

/**
 * True when the loop may bind tools for one more retrieval round.
 * complete_list may open one extra round. The round cap still wins.
 */
export function shouldAllowAnotherRetrievalRound(params: {
  completeListRequested: boolean;
  newlyFetchedCount: number;
  retrievalIterations: number;
  remainingSourceBudget: number;
}): boolean {
  if (params.retrievalIterations >= MAX_RETRIEVAL_TOOL_ITERATIONS) {
    return false;
  }
  if (params.remainingSourceBudget <= 0) {
    return false;
  }
  return params.newlyFetchedCount === 0 || params.completeListRequested;
}

/**
 * True when a successful expansion already happened and complete_list is off.
 * The loop then ignores further retrieval tool calls.
 */
export function shouldSkipFurtherRetrievalAfterExpansion(params: {
  expansionSucceeded: boolean;
  completeListRequested: boolean;
}): boolean {
  return params.expansionSucceeded && !params.completeListRequested;
}

export type FinalizeRetrievalUserAnswerParams = {
  answerText: string;
  fetchFailed?: boolean;
  roundLimitHit?: boolean;
  afterRetrievalAttempt: boolean;
  afterForcedAnswerOnlyRetry?: boolean;
  /** True only when search_more_sources or get_adjacent_chunks actually ran. */
  fetchedAdditionalSources?: boolean;
};

export type FinalizeRetrievalUserAnswerResult = {
  text: string;
  usedFallback: boolean;
  reason?: "fetch_failed" | "round_limit" | "incomplete";
};

/**
 * After a retrieval-tool attempt, keep a real answer or replace leftover
 * search narration with a plain user-facing note.
 */
export const FORCED_RETRY_THIN_WORD_LIMIT = 60;

/** Same bound as isLeadingRetrievalNarrationSentence. */
export const LEADING_NARRATION_WORD_LIMIT = 20;

/** Same numeric bound when the open sentence has no whitespace. */
export const FIRST_PASS_NO_BREAK_CHAR_LIMIT = LEADING_NARRATION_WORD_LIMIT;

function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function hasAnswerStructure(text: string): boolean {
  if (/^#{1,6}\s+\S/m.test(text)) {
    return true;
  }
  if (/^\s*(?:[-*+•]|\d+\.)\s+\S/m.test(text)) {
    return true;
  }
  if (/^\s*\|.+\|/m.test(text)) {
    return true;
  }
  return false;
}

/**
 * After strip, a short blob with no heading, list, or table is not a finished
 * answer. On the first pass, use this only when a narration prefix was peeled.
 * After a retrieval attempt, use it on the remainder even if strip did not peel.
 */
export function isForcedRetryAnswerTooThin(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) {
    return true;
  }
  if (countWords(trimmed) >= FORCED_RETRY_THIN_WORD_LIMIT) {
    return false;
  }
  return !hasAnswerStructure(trimmed);
}

/**
 * True when a leading narration sentence was removed and the remainder is too
 * thin to keep. False when strip left the text unchanged.
 */
export function isStrippedRemainderTooThin(answerText: string, strippedText?: string): boolean {
  const stripped = strippedText ?? stripLeadingRetrievalNarration(answerText);
  return stripped !== answerText && isForcedRetryAnswerTooThin(stripped);
}

export function finalizeRetrievalUserAnswer(
  params: FinalizeRetrievalUserAnswerParams
): FinalizeRetrievalUserAnswerResult {
  const stripped = stripLeadingRetrievalNarration(params.answerText);
  const incomplete =
    isIncompleteRetrievalAnswer(stripped) ||
    isStrippedRemainderTooThin(params.answerText, stripped) ||
    (params.afterRetrievalAttempt === true && isForcedRetryAnswerTooThin(stripped));
  if (!incomplete && stripped.trim()) {
    return { text: stripQuotedTitlesFromAttributionLines(stripped), usedFallback: false };
  }
  if (!params.afterRetrievalAttempt) {
    return {
      text: stripQuotedTitlesFromAttributionLines(params.answerText),
      usedFallback: false,
    };
  }
  if (params.fetchFailed) {
    return {
      text: RETRIEVAL_FETCH_FAILED_USER_MESSAGE,
      usedFallback: true,
      reason: "fetch_failed",
    };
  }
  if (params.roundLimitHit) {
    return {
      text: RETRIEVAL_ROUND_LIMIT_USER_MESSAGE,
      usedFallback: true,
      reason: "round_limit",
    };
  }
  const claimFetch = params.fetchedAdditionalSources ?? params.afterRetrievalAttempt;
  return {
    text: claimFetch
      ? RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE
      : RETRIEVAL_INCOMPLETE_USER_MESSAGE,
    usedFallback: true,
    reason: "incomplete",
  };
}

/**
 * True when a post-retrieval "answer" is really a leaked tool call or search narration,
 * not a usable user-facing response (common when tools are unbound but the site prompt
 * still urges search_more_sources).
 */
/**
 * Split off the first sentence. "article.From" (no space after the period) is a boundary.
 * Markdown markers (`*`, `_`, `#`, `` ` ``, `>`, `[`) after the end mark also start the rest.
 * After whitespace, a digit or hyphen can start a list. A digit right after the period
 * is not a boundary, so "3.5 million" stays in one sentence.
 */
function isSentenceEndMark(ch: string): boolean {
  return ch === "." || ch === "?" || ch === "!" || ch === "…";
}

function isSentenceLookaheadChar(ch: string, afterSpace: boolean): boolean {
  if (ch >= "A" && ch <= "Z") {
    return true;
  }
  if (ch === '"' || ch === "“" || ch === "*" || ch === "_" || ch === "#" || ch === "`" || ch === ">" || ch === "[") {
    return true;
  }
  return afterSpace && ((ch >= "0" && ch <= "9") || ch === "-");
}

function hasSentenceLookahead(text: string, index: number): boolean {
  if (index >= text.length) {
    return false;
  }
  const ch = text[index];
  if (isSentenceLookaheadChar(ch, false)) {
    return true;
  }
  if (!/\s/.test(ch)) {
    return false;
  }
  let j = index + 1;
  while (j < text.length && /\s/.test(text[j])) {
    j += 1;
  }
  if (j >= text.length) {
    return false;
  }
  return isSentenceLookaheadChar(text[j], true);
}

function splitFirstSentence(text: string): { lead: string; rest: string } | null {
  let i = 0;
  while (i < text.length) {
    if (!isSentenceEndMark(text[i])) {
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < text.length && isSentenceEndMark(text[j])) {
      j += 1;
    }
    if (hasSentenceLookahead(text, j)) {
      return { lead: text.slice(0, j), rest: text.slice(j) };
    }
    i = j;
  }
  return null;
}

function firstSentenceOrAll(text: string): string {
  const split = splitFirstSentence(text);
  return split ? split.lead.trim() : text;
}

const RETRIEVAL_TOOL_NAME_PATTERN = /\b(?:search_more_sources|get_adjacent_chunks)\b/;
const BARE_SEARCH_MORE_ARG_KEYS = new Set(["query", "k", "complete_list", "filters"]);
const BARE_ADJACENT_ARG_KEYS = new Set(["source_id", "sourceId", "vector_id", "before", "after", "k"]);

function stripCodeFences(text: string): string {
  return text
    .replace(/```(?:json|typescript|ts|javascript|js)?\s*/gi, "")
    .replace(/```/g, "")
    .trim();
}

function looksLikeBareRetrievalToolArgs(value: Record<string, unknown>): boolean {
  const keys = Object.keys(value);
  if (keys.length === 0) {
    return false;
  }
  if (typeof value.query === "string" && keys.every((key) => BARE_SEARCH_MORE_ARG_KEYS.has(key))) {
    return true;
  }
  const hasSourceId =
    typeof value.source_id === "string" ||
    typeof value.sourceId === "string" ||
    typeof value.vector_id === "string";
  return hasSourceId && keys.every((key) => BARE_ADJACENT_ARG_KEYS.has(key));
}

function isRetrievalToolPayloadObject(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  const named =
    (typeof record.name === "string" && record.name) ||
    (typeof record.tool === "string" && record.tool) ||
    "";
  if (RETRIEVAL_TOOL_NAMES.has(named)) {
    return true;
  }
  const args = record.parameters ?? record.arguments ?? record.args;
  if (args && typeof args === "object" && !Array.isArray(args)) {
    if (looksLikeBareRetrievalToolArgs(args as Record<string, unknown>)) {
      return true;
    }
  }
  return looksLikeBareRetrievalToolArgs(record);
}

function isRawOrFencedToolPayload(text: string): boolean {
  const withoutFences = stripCodeFences(text);
  if (withoutFences.startsWith("{") && withoutFences.endsWith("}")) {
    try {
      if (isRetrievalToolPayloadObject(JSON.parse(withoutFences))) {
        return true;
      }
    } catch {
      if (/\bname\s*:\s*['"]?(?:search_more_sources|get_adjacent_chunks)['"]?/.test(withoutFences)) {
        return true;
      }
    }
  }

  const fencedBlocks = text.matchAll(/```(?:json|typescript|ts|javascript|js)?\s*([\s\S]*?)```/gi);
  for (const match of fencedBlocks) {
    const body = (match[1] ?? "").trim();
    if (!body) {
      continue;
    }
    if (RETRIEVAL_TOOL_NAME_PATTERN.test(body)) {
      return true;
    }
    if (body.startsWith("{") && body.endsWith("}")) {
      try {
        if (isRetrievalToolPayloadObject(JSON.parse(body))) {
          return true;
        }
      } catch {
        if (/\bname\s*:\s*['"]?(?:search_more_sources|get_adjacent_chunks)['"]?/.test(body)) {
          return true;
        }
      }
    }
  }

  return false;
}

function isTypeScriptRetrievalToolCall(text: string): boolean {
  return /\b(?:search_more_sources|get_adjacent_chunks)\s*\(/.test(text);
}

/** True when Grok (or similar) emitted a status line with almost no spaces. */
export function isRunTogetherNarrationText(text: string): boolean {
  const compact = text.replace(/[\s.,…]+/g, "");
  if (compact.length < 25) {
    return false;
  }
  const whitespaceCount = (text.match(/\s/g) || []).length;
  if (whitespaceCount === 0) {
    return true;
  }
  const tokens = text.split(/\s+/).filter(Boolean);
  const longestToken = tokens.reduce((max, token) => Math.max(max, token.replace(/[.,…]+/g, "").length), 0);
  const spaceRatio = whitespaceCount / Math.max(text.length, 1);
  return longestToken >= 25 || spaceRatio < 0.08;
}

export function isIncompleteRetrievalAnswer(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) {
    return true;
  }

  if (isRawOrFencedToolPayload(trimmed) || isTypeScriptRetrievalToolCall(trimmed)) {
    return true;
  }

  const withoutFences = trimmed
    .replace(/```(?:json)?\s*/gi, "")
    .replace(/```/g, "")
    .trim();

  // Leaked tool-call JSON (single or repeated), with or without markdown fences.
  const toolPayloadPattern =
    /\{\s*"name"\s*:\s*"(?:search_more_sources|get_adjacent_chunks)"\s*,\s*"parameters"\s*:/;
  if (toolPayloadPattern.test(withoutFences)) {
    const withoutToolJson = withoutFences
      .replace(
        /\{\s*"name"\s*:\s*"(?:search_more_sources|get_adjacent_chunks)"\s*,\s*"parameters"\s*:\s*\{[\s\S]*?\}\s*\}/g,
        ""
      )
      .trim();
    if (withoutToolJson.length < 80) {
      return true;
    }
  }

  // Leaked fence or XML tool markup. JSON payloads are handled above.
  const leakedToolMarkup =
    /```[\s\S]*?(?:search_more_sources|get_adjacent_chunks)|<(?:function_call|parameter|tool_call|search_more_sources|get_adjacent_chunks)\b/i;
  if (leakedToolMarkup.test(trimmed)) {
    return true;
  }

  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  // Opener + object on the first sentence only. A later "what the sources say"
  // must not make a real teaching answer look like search narration.
  // "I still need" is not an opener here. Use hasNeedMoreThenSearch for
  // search-progress lines so a clarifying question stays complete.
  const statusWindow = firstSentenceOrAll(trimmed);
  const startsLikeSearchNarration =
    /^(i('ll| will)|i am|i'm|i don['’]t|let me(?: fetch| search| pull)?|gathering|pulling|searching|seeking|fetching|trying|retrieving|scanning|checking)\b/i.test(
      statusWindow
    );
  // Short loop/tool status lines often omit "sources" ("Looking up the teachings…").
  // Do not include gathering/seeking/pulling/searching here: those still need a
  // retrieval object so openings such as "Seeking God within" stay complete.
  const startsLikeStatusVerb =
    /^(fetching|retrieving|scanning|checking)\b/i.test(trimmed) ||
    /^(looking (?:up|through|into|over))\b/i.test(trimmed);
  const hasAnswerPredicate =
    /\b(is|are|was|were|means|because|taught|teaches|said|wrote|writes|explained|according to|for example)\b/i.test(
      trimmed
    );
  const iDontWithoutSearchVerb =
    /^i don['’]t\b/i.test(statusWindow) &&
    !/\b(search(?:ing)?|fetch(?:ing)?|gather(?:ing)?|pull(?:ing)?)\b/i.test(statusWindow);
  // "Looking for" is common in real answers. Treat it as a status line only when
  // it is followed by more/additional plus sources/passages.
  const hasLookingForRetrievalStatus =
    /^looking (?:up|for)\b/i.test(statusWindow) &&
    /\b(?:more|additional)\b[\s\S]{0,80}\b(?:sources?|passages?)\b/i.test(statusWindow);
  // Do not count search/searching as an object — that is the opener verb.
  const mentionsRetrievalWork =
    /\b(source|sources|passage|passages|chunk|chunks|quote|quotes|richer|additional|more|tighter search|tighter query|book material)\b/i.test(
      statusWindow
    );
  // article / visualization only with a fetch/gather/search verb (not "I don't have an article…").
  const hasArticleOrVisualizationFetch =
    /\b(fetch(?:ing)?|gather(?:ing)?|search(?:ing)?)\b/i.test(statusWindow) &&
    /\b(articles?|visualizations?)\b/i.test(statusWindow);
  const hasGluedSearchNarration =
    /\b(expanding the strongest|trying a tighter search|a tighter search|searching the book material|i('ll| will) pull|pulling nearby)\b/i.test(
      statusWindow
    );
  // "I still need clearer quotes; pulling nearby passages…" is search-progress, not an answer.
  // First sentence only, and only with a search-progress verb, so a clarifying
  // question that asks the user something stays complete.
  const hasNeedMoreThenSearch =
    /^i still need\b/i.test(statusWindow) &&
    /\b(pulling nearby|tighter search|nearby passages|searching|fetching|gathering)\b/i.test(
      statusWindow
    );
  // Adjacent-chunk intent without saying "source/passage/chunk" (e.g. "Pulling nearby ceremony text…").
  // Keep the noun list tight so geo "I'll find nearby centers" is not treated as retrieval narration.
  const hasAdjacentFetchNarration =
    /\b(nearby|adjacent|neighboring|surrounding)\s+(?:the\s+)?(?:ceremony\s+)?(text|chunks?|passages?|sources?|excerpts?|material)\b/i.test(
      statusWindow
    );

  // Apply the no-space check only to run-together status lines, not normal prose.
  let gluedStartsLikeSearchNarration = false;
  let gluedMentionsRetrievalWork = false;
  if (isRunTogetherNarrationText(trimmed)) {
    const glued = trimmed.replace(/[\s.,…]+/g, "").toLowerCase();
    gluedStartsLikeSearchNarration =
      /^(fetching|searching|lookingfor|lookingup|letmefetch|letmesearch|letmepull|gathering|pulling|seeking|trying|expanding|illpull|iwill|iamsearching|imsearching|idont)/.test(
        glued
      );
    gluedMentionsRetrievalWork =
      /(search|sources?|passages?|chunks?|quotes?|additional|more|tightersearch|tighterquery|bookmaterial)/.test(
        glued
      ) ||
      (/(fetch(?:ing)?|gather(?:ing)?|search(?:ing)?)/.test(glued) &&
        /(articles?|visualizations?)/.test(glued));
  }

  const matchesSearchNarrationRule =
    wordCount < 80 &&
    !iDontWithoutSearchVerb &&
    (hasLookingForRetrievalStatus ||
      hasNeedMoreThenSearch ||
      ((startsLikeSearchNarration || hasGluedSearchNarration || gluedStartsLikeSearchNarration) &&
        (mentionsRetrievalWork ||
          hasArticleOrVisualizationFetch ||
          hasAdjacentFetchNarration ||
          gluedMentionsRetrievalWork)));

  // One-sentence loop/tool status with no teaching predicate, even without "sources".
  // Require a retrieval object so a short product or teaching answer that happens
  // to start with checking/scanning is not marked incomplete.
  const hasLoopStatusObject =
    /\b(library|libraries|sources?|passages?|chunks?|articles?|visualizations?|question|topic|teachings?)\b/i.test(
      trimmed
    );
  const matchesStatusVerbRule =
    wordCount < 40 &&
    startsLikeStatusVerb &&
    !hasAnswerPredicate &&
    hasLoopStatusObject;

  // Search offer only: short status-like reply plus retrieval words or a
  // search-narration opener. "continue" and "keep going" need a trailing "?".
  const offerClose =
    /\b(?:shall i|should i|would you like me to|want me to)(?:\s+(?:continue|keep going))?\?\s*$/i.test(
      trimmed
    ) || /\b(?:keep going|continue)\?\s*$/i.test(trimmed);
  const hasRetrievalCue =
    startsLikeSearchNarration ||
    (/\b(sources?|passages?|quotes?|chunks?|search(?:ing)?|library)\b/i.test(statusWindow) &&
      !hasAnswerPredicate);
  const offersToSearch = Boolean(offerClose && hasRetrievalCue && wordCount < 25);

  if (offersToSearch) {
    return true;
  }

  // Short "I'll gather richer sources…" trail-offs, including glued status-like sentences.
  if (matchesSearchNarrationRule) {
    return true;
  }

  if (matchesStatusVerbRule) {
    return true;
  }

  return false;
}

/**
 * Status-like openers used only when stripping a prefix from an otherwise real answer.
 * No "I don't" — that starts real answers such as "I don't have the sources…".
 * "I'll share…" is not cut: I'll must be followed by a fetch verb.
 */
const LEADING_NARRATION_OPENER =
  /^(?:(?:fetching|pulling|searching|gathering|retrieving|looking)\b|(?:i(?:'ll| will)|let me)\s+(?:pull|search|fetch|gather|look|retrieve)\b)/i;

/** Retrieval objects. The opener verb (searching, fetching, …) is not an object. */
const LEADING_NARRATION_OBJECT_NOUN = /\b(?:passages?|chunks?|sources?|articles?|visualizations?)\b/i;

const LEADING_NARRATION_VERB =
  /\b(?:fetch(?:ing)?|pull(?:ing)?|search(?:ing)?|gather(?:ing)?|retriev(?:e|ing)|look(?:ing)?)\b/gi;

function hasLeadingNarrationObject(sentence: string): boolean {
  const withoutVerbs = sentence.replace(LEADING_NARRATION_VERB, " ");
  if (LEADING_NARRATION_OBJECT_NOUN.test(withoutVerbs)) {
    return true;
  }
  // "teaching material" alone is common in real answers. Count it only with a
  // retrieval target (outline / quotes / passages / sources).
  return (
    /\bteaching material\b/i.test(withoutVerbs) &&
    /\b(?:outline|quotes?|passages?|sources?)\b/i.test(withoutVerbs)
  );
}

export function isLeadingRetrievalNarrationSentence(sentence: string): boolean {
  const trimmed = sentence.trim();
  if (!trimmed) {
    return false;
  }
  if (countWords(trimmed) > LEADING_NARRATION_WORD_LIMIT) {
    return false;
  }
  if (!LEADING_NARRATION_OPENER.test(trimmed)) {
    return false;
  }
  return hasLeadingNarrationObject(trimmed);
}

/**
 * Remove leading tool-use / search-status sentences from an answer.
 * Keeps a real answer that follows, including when the join has no space.
 * Leaves a narration-only string unchanged so the incomplete-answer path can replace it.
 */
export function stripLeadingRetrievalNarration(text: string): string {
  let remaining = text;
  for (let i = 0; i < 4; i += 1) {
    const split = splitFirstSentence(remaining);
    if (!split) {
      break;
    }
    if (!isLeadingRetrievalNarrationSentence(split.lead)) {
      break;
    }
    const next = split.rest.replace(/^\s+/, "");
    if (!next) {
      break;
    }
    remaining = next;
  }
  return remaining;
}

/**
 * First-pass stream prefix after stripLeadingRetrievalNarration, when that
 * result cannot change as more tokens arrive.
 * Return null to hold: the first sentence is still open, or the text is still
 * only a first narration sentence that a real answer can follow.
 */
export function firstPassNarrationStableText(raw: string, atEnd: boolean): string | null {
  const stripped = stripLeadingRetrievalNarration(raw);
  if (atEnd) {
    return stripped;
  }
  const split = splitFirstSentence(stripped);
  if (!split) {
    const words = countWords(stripped);
    if (words > LEADING_NARRATION_WORD_LIMIT) {
      return stripped;
    }
    if (!/\s/.test(stripped) && stripped.length > FIRST_PASS_NO_BREAK_CHAR_LIMIT) {
      return stripped;
    }
    return null;
  }
  if (isLeadingRetrievalNarrationSentence(split.lead) && !split.rest.trim()) {
    return null;
  }
  return stripped;
}

/** Fill site-template placeholders used by the normal RAG answer path. */
export function fillRetrievalAnswerTemplate(
  siteTemplate: string,
  vars: { chatHistory: string; question: string; activeFiltersSummary: string; context?: string }
): string {
  return siteTemplate
    .replace(/\$\{chat_history\}/g, "{chat_history}")
    .replace(/\$\{question\}/g, "{question}")
    .replace(/\$\{activeFiltersSummary\}/g, "{activeFiltersSummary}")
    .replace(/\$\{context\}/g, "{context}")
    .replace(/\{chat_history\}/g, vars.chatHistory ?? "")
    .replace(/\{question\}/g, vars.question ?? "")
    .replace(/\{activeFiltersSummary\}/g, vars.activeFiltersSummary ?? "")
    .replace(/\{context\}/g, vars.context ?? "");
}

export type RetrievalReinvokeMessages = {
  system: string;
  human: string;
};

/**
 * System + human messages for the post-retrieval-tool answer turn.
 * Default cache layout: stable system prefix, variable human suffix (context once).
 * Legacy (disabled in code; layout always on): single system blob with context prepended.
 */
export function buildRetrievalReinvokeMessages(params: {
  siteTemplate: string;
  contextDocs: Document[];
  chatHistory: string;
  question: string;
  activeFiltersSummary: string;
  allowMoreTools: boolean;
}): RetrievalReinvokeMessages {
  const context = combineDocumentsFn(params.contextDocs);
  const guidance = params.allowMoreTools ? RETRIEVAL_POST_TOOL_RETRY_GUIDANCE : RETRIEVAL_POST_TOOL_ANSWER_GUIDANCE;

  if (isCachePromptLayoutEnabled()) {
    const stableSystem = stripVariablePromptPlaceholders(params.siteTemplate);
    return {
      system: `${stableSystem}\n\n${guidance}`,
      human: buildVariableHumanMessage({
        context,
        chatHistory: params.chatHistory,
        question: params.question,
        activeFiltersSummary: params.activeFiltersSummary,
      }),
    };
  }

  // Legacy: empty the template's {context} slot and prepend context (historical double-context risk if
  // callers also keep context in the template — fill clears the slot).
  const filledTemplate = fillRetrievalAnswerTemplate(params.siteTemplate, {
    chatHistory: params.chatHistory,
    question: params.question,
    activeFiltersSummary: params.activeFiltersSummary,
    context: "",
  });
  return {
    system: `${context}\n\n${filledTemplate}\n\n${guidance}`,
    human: params.question,
  };
}

/**
 * System prompt for the post-retrieval-tool answer turn (legacy string form).
 * Prefer buildRetrievalReinvokeMessages for new call sites.
 */
export function buildRetrievalReinvokeSystemPrompt(params: {
  siteTemplate: string;
  contextDocs: Document[];
  chatHistory: string;
  question: string;
  activeFiltersSummary: string;
  allowMoreTools: boolean;
}): string {
  const messages = buildRetrievalReinvokeMessages(params);
  if (isCachePromptLayoutEnabled()) {
    return `${messages.system}\n\n${messages.human}`;
  }
  return messages.system;
}

export const RETRIEVAL_TOOL_DEFINITIONS = [
  {
    type: "function" as const,
    function: {
      name: "get_adjacent_chunks",
      description:
        "Fetch immediate neighboring segments of a source chunk already in context to finish a cut-off passage (default ±1, e.g. segment 33 → 32–34). Prefer ±1; use 2+ only for a longer continuous excerpt, not to expand into the rest of the chapter.",
      parameters: {
        type: "object",
        properties: {
          sourceId: {
            type: "string",
            description: "Exact Pinecone vector id of a source already provided in the context JSON.",
          },
          numBefore: {
            type: "integer",
            description: `Number of preceding chunks to fetch (0-${MAX_ADJACENT_BEFORE}). Default ${DEFAULT_ADJACENT_BEFORE}; prefer 1 unless a longer continuous excerpt is clearly needed.`,
          },
          numAfter: {
            type: "integer",
            description: `Number of following chunks to fetch (0-${MAX_ADJACENT_AFTER}). Default ${DEFAULT_ADJACENT_AFTER}; prefer 1 unless a longer continuous excerpt is clearly needed.`,
          },
        },
        required: ["sourceId"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "search_more_sources",
      description:
        "Run an additional semantic search with a reformulated or broadened query when current sources are weak or incomplete. If the user asked for a complete list of items, search for a source that lists them all (for example a table of contents, an index, or an overview) before answering.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description:
              "Improved search query for retrieving additional sources. If the user quoted a book title plus a topic, pass the full topical question. If the user quoted a passage to find, pass that passage alone — not a request for quotes.",
          },
          k: {
            type: "integer",
            description: `Number of new sources to retrieve (1-${MAX_SEARCH_MORE_K}). Default ${DEFAULT_SEARCH_MORE_K}.`,
          },
          complete_list: {
            type: "boolean",
            description:
              "Set true only when the user asks for a complete list of all items of some kind, such as all chapters of a book, all chakras, all stages or steps. False or omit otherwise.",
          },
        },
        required: ["query"],
      },
    },
  },
];

export function isRetrievalToolName(name: string): boolean {
  return RETRIEVAL_TOOL_NAMES.has(name);
}

/** Non-Anthropic arms only — Claude adaptive thinking is unsuitable for mid-answer tool rounds. */
export function shouldBindRetrievalTools(
  siteConfig: SiteConfig | null | undefined,
  modelName: string,
  isAnthropic: (name: string) => boolean
): boolean {
  return siteConfig?.enableRetrievalTools === true && !isAnthropic(modelName) && RETRIEVAL_TOOL_DEFINITIONS.length > 0;
}

/** Vector ID: type||library||loc||title||author||hash||chunk_index (7 parts). */
export type ParsedVectorId = {
  contentType: string;
  library: string;
  sourceLocation: string;
  title: string;
  author: string;
  documentHash: string;
  chunkIndex: number;
  /** Prefix shared by sibling chunks: first 5 segments + trailing || */
  siblingPrefix: string;
};

export function parseVectorId(vectorId: string): ParsedVectorId | null {
  if (typeof vectorId !== "string" || !vectorId.includes("||")) {
    return null;
  }
  // Format: type||library||loc||title||author||hash||chunk_index
  const parts = vectorId.split("||");
  if (parts.length !== 7) {
    return null;
  }
  const [contentType, library, sourceLocation, title, author, documentHash, chunkIndexRaw] = parts;
  const chunkIndex = Number.parseInt(chunkIndexRaw ?? "", 10);
  if (!contentType || !library || !Number.isFinite(chunkIndex)) {
    return null;
  }
  const siblingPrefix = `${contentType}||${library}||${sourceLocation}||${title}||${author}||`;
  return {
    contentType,
    library,
    sourceLocation,
    title,
    author,
    documentHash,
    chunkIndex,
    siblingPrefix,
  };
}

export function selectAdjacentIds(
  siblingIds: Array<{ id: string; chunkIndex: number }>,
  centerIndex: number,
  numBefore: number,
  numAfter: number,
  excludeId: string
): string[] {
  const before = Math.max(0, Math.min(MAX_ADJACENT_BEFORE, Math.trunc(numBefore)));
  const after = Math.max(0, Math.min(MAX_ADJACENT_AFTER, Math.trunc(numAfter)));
  const minIndex = centerIndex - before;
  const maxIndex = centerIndex + after;

  return siblingIds
    .filter(
      (entry) =>
        entry.id !== excludeId && entry.chunkIndex >= minIndex && entry.chunkIndex <= maxIndex && entry.chunkIndex !== centerIndex
    )
    .sort((a, b) => a.chunkIndex - b.chunkIndex)
    .map((entry) => entry.id);
}

export function isMetadataAccessible(
  metadata: Record<string, unknown> | undefined,
  effectiveAccessLevel: number,
  siteConfig?: SiteConfig | null
): boolean {
  if (!isAccessControlEnabled(siteConfig)) {
    return true;
  }
  if (!metadata) {
    return true;
  }

  const required = normalizeAccessLevelValue(metadata.required_access_level, siteConfig);
  if (required !== null && required > effectiveAccessLevel) {
    return false;
  }

  const blockedLegacyLevels = getConfiguredAccessLevels(siteConfig)
    .filter((level) => level.value > effectiveAccessLevel)
    .map((level) => level.key);
  const legacyLevel = metadata.access_level;
  if (typeof legacyLevel === "string" && blockedLegacyLevels.includes(legacyLevel)) {
    return false;
  }

  return true;
}

export type PineconeListIndex = {
  listPaginated(options?: {
    prefix?: string;
    limit?: number;
    paginationToken?: string;
  }): Promise<{
    vectors?: Array<{ id?: string }>;
    pagination?: { next?: string };
  }>;
  fetch(ids: string[]): Promise<{
    records?: Record<
      string,
      {
        id?: string;
        metadata?: Record<string, unknown>;
      }
    >;
  }>;
};

export class RetrievalToolContext {
  pineconeIndex: PineconeListIndex;
  vectorStore: ScoredVectorStore;
  filter?: Record<string, unknown>;
  knownSourceIds: Set<string>;
  remainingSourceBudget: number;
  effectiveAccessLevel: number;
  siteConfig?: SiteConfig | null;
  quoteRole?: QuoteRoleDecision | null;
  restatedQuestion: string;
  completeListBudgetApplied = false;

  constructor(params: {
    pineconeIndex: PineconeListIndex | Index<RecordMetadata>;
    vectorStore: ScoredVectorStore;
    filter?: Record<string, unknown>;
    knownSourceIds: Iterable<string>;
    remainingSourceBudget?: number;
    effectiveAccessLevel: number;
    siteConfig?: SiteConfig | null;
    quoteRole?: QuoteRoleDecision | null;
    restatedQuestion?: string;
  }) {
    this.pineconeIndex = params.pineconeIndex as PineconeListIndex;
    this.vectorStore = params.vectorStore;
    this.filter = params.filter;
    this.knownSourceIds = new Set(params.knownSourceIds);
    this.remainingSourceBudget = params.remainingSourceBudget ?? MAX_ADDED_RETRIEVAL_SOURCES;
    this.effectiveAccessLevel = params.effectiveAccessLevel;
    this.siteConfig = params.siteConfig;
    this.quoteRole = params.quoteRole ?? null;
    this.restatedQuestion = params.restatedQuestion ?? "";
  }

  /** Raise the added-source budget once when complete_list is set. */
  applyCompleteListBudget(): void {
    if (this.completeListBudgetApplied) {
      return;
    }
    this.completeListBudgetApplied = true;
    this.remainingSourceBudget += COMPLETE_LIST_ADDED_RETRIEVAL_SOURCES - MAX_ADDED_RETRIEVAL_SOURCES;
  }

  registerDocuments(docs: Document[]): Document[] {
    const accepted: Document[] = [];
    for (const doc of docs) {
      if (this.remainingSourceBudget <= 0) {
        break;
      }
      const id = typeof doc.id === "string" ? doc.id : undefined;
      if (id && this.knownSourceIds.has(id)) {
        continue;
      }
      if (id) {
        this.knownSourceIds.add(id);
      }
      this.remainingSourceBudget -= 1;
      accepted.push(doc);
    }
    return accepted;
  }
}

export type RetrievalToolExecutionResult = {
  ok: boolean;
  error?: string;
  documents: Document[];
  /** Payload for ToolMessage content */
  content: Record<string, unknown>;
};

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number.parseInt(value, 10) : Number.NaN;
  if (!Number.isFinite(n)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function documentFromPineconeRecord(
  id: string,
  metadata: Record<string, unknown> | undefined
): Document | null {
  const text = typeof metadata?.text === "string" ? metadata.text : "";
  if (!text) {
    return null;
  }
  const { text: _text, ...rest } = metadata ?? {};
  return {
    pageContent: text,
    metadata: rest,
    id,
  };
}

function serializeDocsForTool(docs: Document[]): Array<{
  content: string;
  metadata: Record<string, unknown>;
  id?: string;
}> {
  return docs.map((doc) => ({
    content: doc.pageContent,
    metadata: (doc.metadata ?? {}) as Record<string, unknown>,
    id: typeof doc.id === "string" ? doc.id : undefined,
  }));
}

export async function listSiblingChunkIds(
  index: PineconeListIndex,
  siblingPrefix: string
): Promise<Array<{ id: string; chunkIndex: number }>> {
  const siblings: Array<{ id: string; chunkIndex: number }> = [];
  let paginationToken: string | undefined;
  let pages = 0;

  while (pages < MAX_LIST_PAGES && siblings.length < MAX_LIST_IDS) {
    pages += 1;
    const page = await index.listPaginated({
      prefix: siblingPrefix,
      limit: Math.min(100, MAX_LIST_IDS - siblings.length),
      ...(paginationToken ? { paginationToken } : {}),
    });

    for (const vector of page.vectors ?? []) {
      if (!vector?.id) continue;
      const parsed = parseVectorId(vector.id);
      if (!parsed) continue;
      siblings.push({ id: vector.id, chunkIndex: parsed.chunkIndex });
      if (siblings.length >= MAX_LIST_IDS) break;
    }

    paginationToken = page.pagination?.next;
    if (!paginationToken) break;
  }

  return siblings;
}

export async function executeGetAdjacentChunks(
  args: { sourceId?: unknown; numBefore?: unknown; numAfter?: unknown },
  ctx: RetrievalToolContext
): Promise<RetrievalToolExecutionResult> {
  const sourceId = typeof args.sourceId === "string" ? args.sourceId.trim() : "";
  if (!sourceId) {
    return { ok: false, error: "sourceId is required", documents: [], content: { error: "sourceId is required" } };
  }
  if (!ctx.knownSourceIds.has(sourceId)) {
    return {
      ok: false,
      error: "sourceId must refer to a source already in context",
      documents: [],
      content: { error: "sourceId must refer to a source already in context" },
    };
  }
  if (ctx.remainingSourceBudget <= 0) {
    return {
      ok: false,
      error: "Added-source budget exhausted",
      documents: [],
      content: { error: "Added-source budget exhausted" },
    };
  }

  const parsed = parseVectorId(sourceId);
  if (!parsed) {
    return {
      ok: false,
      error: "Unrecognized sourceId format",
      documents: [],
      content: { error: "Unrecognized sourceId format" },
    };
  }

  const numBefore = clampInt(args.numBefore, DEFAULT_ADJACENT_BEFORE, 0, MAX_ADJACENT_BEFORE);
  const numAfter = clampInt(args.numAfter, DEFAULT_ADJACENT_AFTER, 0, MAX_ADJACENT_AFTER);

  const siblings = await listSiblingChunkIds(ctx.pineconeIndex, parsed.siblingPrefix);
  const targetIds = selectAdjacentIds(siblings, parsed.chunkIndex, numBefore, numAfter, sourceId).filter(
    (id) => !ctx.knownSourceIds.has(id)
  );

  if (targetIds.length === 0) {
    return {
      ok: true,
      documents: [],
      content: { documents: [], message: "No adjacent chunks found within range." },
    };
  }

  const limitedIds = targetIds.slice(0, ctx.remainingSourceBudget);
  const fetched = await ctx.pineconeIndex.fetch(limitedIds);
  const docs: Document[] = [];
  for (const id of limitedIds) {
    const record = fetched.records?.[id];
    if (!record) continue;
    if (!isMetadataAccessible(record.metadata, ctx.effectiveAccessLevel, ctx.siteConfig)) {
      continue;
    }
    const doc = documentFromPineconeRecord(id, record.metadata);
    if (doc) {
      docs.push(doc);
    }
  }

  const accepted = ctx.registerDocuments(docs);
  return {
    ok: true,
    documents: accepted,
    content: {
      documents: serializeDocsForTool(accepted),
      message: `Fetched ${accepted.length} adjacent chunk(s) around source ${sourceId}.`,
    },
  };
}

export async function executeSearchMoreSources(
  args: { query?: unknown; k?: unknown },
  ctx: RetrievalToolContext
): Promise<RetrievalToolExecutionResult> {
  let query = typeof args.query === "string" ? args.query.trim() : "";
  if (ctx.quoteRole) {
    query = coerceSearchMoreSourcesQuery(query, ctx.quoteRole, ctx.restatedQuestion);
  }
  if (!query) {
    return { ok: false, error: "query is required", documents: [], content: { error: "query is required" } };
  }
  if (ctx.remainingSourceBudget <= 0) {
    return {
      ok: false,
      error: "Added-source budget exhausted",
      documents: [],
      content: { error: "Added-source budget exhausted" },
    };
  }

  const requestedK = clampInt(args.k, DEFAULT_SEARCH_MORE_K, 1, MAX_SEARCH_MORE_K);
  // Over-fetch then dedupe against known IDs.
  const fetchK = Math.min(MAX_SEARCH_MORE_K, requestedK + ctx.knownSourceIds.size);
  const result = await similaritySearchWithRelevance(
    ctx.vectorStore,
    query,
    fetchK,
    ctx.filter,
    getEffectiveMinRetrievalScore(ctx.siteConfig, ctx.filter)
  );

  const fresh = result.documents.filter((doc) => {
    const id = typeof doc.id === "string" ? doc.id : undefined;
    if (id && ctx.knownSourceIds.has(id)) {
      return false;
    }
    return isMetadataAccessible(doc.metadata as Record<string, unknown>, ctx.effectiveAccessLevel, ctx.siteConfig);
  });

  const accepted = ctx.registerDocuments(fresh.slice(0, Math.min(requestedK, ctx.remainingSourceBudget)));
  return {
    ok: true,
    documents: accepted,
    content: {
      documents: serializeDocsForTool(accepted),
      message: `Retrieved ${accepted.length} additional source(s) for query.`,
      query,
    },
  };
}

export async function executeRetrievalTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: RetrievalToolContext
): Promise<RetrievalToolExecutionResult> {
  if (toolName === "get_adjacent_chunks") {
    return executeGetAdjacentChunks(args, ctx);
  }
  if (toolName === "search_more_sources") {
    return executeSearchMoreSources(args, ctx);
  }
  return {
    ok: false,
    error: `Unknown retrieval tool: ${toolName}`,
    documents: [],
    content: { error: `Unknown retrieval tool: ${toolName}` },
  };
}
