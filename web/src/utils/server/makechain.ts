/**
 * This file implements a configurable chat system using LangChain, supporting multiple language models,
 * document retrieval from various sources, and site-specific configurations.
 *
 * Key features:
 * - Flexible document retrieval from multiple "libraries" with configurable weights
 * - Site-specific configurations loaded from local files or S3
 * - Template system with variable substitution for customizing prompts
 * - Support for follow-up questions by maintaining chat history
 * - Automatic conversion of follow-up questions into standalone queries
 * - Proportional document retrieval across knowledge bases
 * - Model comparison capabilities for A/B testing different LLMs
 * - Streaming support for real-time responses
 * - Performance optimization: Uses efficient model (gpt-6-luna) for question rephrasing
 *
 * The system uses a multi-stage pipeline:
 * 1. Question processing - Converts follow-ups into standalone questions
 * 2. Document retrieval - Fetches relevant docs from vector stores
 * 3. Context preparation - Combines docs and chat history
 * 4. Answer generation - Uses LLM to generate final response
 *
 * Configuration is handled through JSON files that specify:
 * - Included libraries and their weights
 * - Custom prompt templates
 * - Site-specific variables
 * - Model parameters (temperature, etc)
 */

import { ChatOpenAI } from "@langchain/openai";
import { getChatModel, isAnthropicModel, type GrokReasoningEffort } from "@/utils/server/llmProvider";
import {
  applyTestCacheBust,
  buildTestMetricsPayload,
  contentHasFinalReminder,
  grokModelOmitsReasoningEffort,
  insertFinalReminderBeforeQuestion,
  noteFinalReminderApplied,
  recordTestModelCall,
  resolveTestServiceTier,
  TEST_ARM_F_FINAL_REMINDER,
  toTestSources,
  type TestTurnRuntime,
  type TestUsageBag,
} from "@/utils/server/testModelArms";
import {
  startAnswerModelGuard,
  type AnswerModelGuardDecision,
} from "@/utils/server/answerModelGuard";
import {
  isOpenAiGpt6Model,
  OPENAI_FAST_MODEL,
  openaiGpt6ChatCompletionsKwargs,
} from "@/utils/server/llmModelIds";
import { attachLlmCallModel } from "@/utils/server/llmApiKeyIdentity";
import {
  inferProviderFromModel,
  runWithLlmCapacityRetry,
  type CachedRagContext,
} from "@/utils/server/llmCapacityRetry";
import {
  applyProviderUsageToTimingMetrics,
  buildVariableHumanMessage,
  isCachePromptLayoutEnabled,
  stripVariablePromptPlaceholders,
} from "@/utils/server/ttfbMetrics";
import { markSpanEnd, markSpanStart } from "@/utils/server/requestSpanRecorder";
import { computeStreamRate } from "@/utils/server/streamRate";
import { consumeHedgedStream, HEDGE_FIRST_TOKEN_MS, type HedgeDecision } from "@/utils/server/firstTokenHedge";
import { runWithQueryEmbeddingCache } from "@/utils/server/queryEmbedding";

function recordHedgeDecision(timingMetrics: Record<string, unknown> | undefined, decision: HedgeDecision): void {
  if (!timingMetrics) {
    return;
  }
  timingMetrics.hedgeFired = decision.hedgeFired;
  timingMetrics.hedgeWinner = decision.hedgeWinner;
}

function testTurnFromTiming(timingMetrics: Record<string, unknown> | undefined): TestTurnRuntime | null {
  const turn = timingMetrics?._testTurn;
  return turn && typeof turn === "object" ? (turn as TestTurnRuntime) : null;
}

function coerceAnswerMessages(promptValue: unknown): unknown[] | null {
  if (Array.isArray(promptValue)) {
    return promptValue;
  }
  if (promptValue && typeof promptValue === "object" && "toChatMessages" in promptValue) {
    const toChatMessages = (promptValue as { toChatMessages?: () => unknown }).toChatMessages;
    if (typeof toChatMessages === "function") {
      const messages = toChatMessages.call(promptValue);
      if (Array.isArray(messages)) {
        return messages;
      }
    }
  }
  return null;
}

/** Arm F only: insert the reminder into human message index 1, never a new turn. */
function applyArmFFinalReminder<T>(promptValue: T, timingMetrics: Record<string, unknown> | undefined): T {
  const turn = testTurnFromTiming(timingMetrics);
  if (!turn?.finalReminder) {
    return promptValue;
  }
  const messages = coerceAnswerMessages(promptValue);
  if (!messages || messages.length < 2) {
    return promptValue;
  }
  const humanContent = (messages[1] as { content?: unknown } | undefined)?.content;
  if (typeof humanContent !== "string" || contentHasFinalReminder(humanContent)) {
    return promptValue;
  }
  const reminder = turn.finalReminderText || TEST_ARM_F_FINAL_REMINDER;
  const nextHuman = insertFinalReminderBeforeQuestion(humanContent, reminder);
  if (nextHuman === humanContent) {
    return promptValue;
  }
  noteFinalReminderApplied(timingMetrics as TestUsageBag);
  const next = messages.slice();
  next[1] = new HumanMessage(nextHuman);
  return next as T;
}

/**
 * Collect handleLLMNewToken once. LangChain stores the same handler on
 * `handlers` and `inheritableHandlers`; concatenating both doubled every token.
 */
export function tokenHandlersFromConfig(config: { callbacks?: unknown } | undefined): Array<(token: string) => unknown> {
  const callbacks = config?.callbacks;
  if (!callbacks) {
    return [];
  }
  const handlers: Array<{ handleLLMNewToken?: (token: string) => unknown }> = [];
  if (Array.isArray(callbacks)) {
    handlers.push(...(callbacks as typeof handlers));
  } else if (typeof callbacks === "object" && callbacks !== null) {
    const manager = callbacks as {
      handlers?: typeof handlers;
      inheritableHandlers?: typeof handlers;
    };
    const runHandlers = manager.handlers ?? [];
    handlers.push(...(runHandlers.length > 0 ? runHandlers : (manager.inheritableHandlers ?? [])));
  }
  const seenHandlers = new Set<unknown>();
  const seenFns = new Set<unknown>();
  const unique: typeof handlers = [];
  for (const handler of handlers) {
    const fn = handler?.handleLLMNewToken;
    if (typeof fn !== "function") {
      continue;
    }
    if (seenHandlers.has(handler) || seenFns.has(fn)) {
      continue;
    }
    seenHandlers.add(handler);
    seenFns.add(fn);
    unique.push(handler);
  }
  return unique.map((handler) => (token: string) => handler.handleLLMNewToken!(token));
}

export async function streamHedgedAnswer(
  model: {
    stream: (
      messages: unknown,
      options?: { signal?: AbortSignal; callbacks?: unknown[] }
    ) => AsyncIterable<unknown> | Promise<AsyncIterable<unknown>>;
  },
  messages: unknown,
  timingMetrics: Record<string, unknown> | undefined,
  onChunk: (chunk: unknown) => void | Promise<void>,
  delayMs: number = HEDGE_FIRST_TOKEN_MS
): Promise<unknown> {
  let assembled: { concat?: (chunk: unknown) => unknown } | null = null;
  const decision = await consumeHedgedStream({
    delayMs,
    startStream: (signal) => {
      // Empty callbacks so inherited LangChain handlers cannot fire on the
      // backup call. Only the winner's onChunk forwards tokens.
      const started = model.stream(messages, { signal, callbacks: [] });
      return (async function* consumeModelStream() {
        const iterable = await started;
        yield* iterable;
      })();
    },
    extractText: (chunk) => extractStreamedTextDelta(chunk) || "",
    onChunk: async (chunk) => {
      assembled = assembled?.concat ? (assembled.concat(chunk) as typeof assembled) : (chunk as typeof assembled);
      await onChunk(chunk);
    },
  });
  recordHedgeDecision(timingMetrics, decision);
  const testTurn = testTurnFromTiming(timingMetrics as Record<string, unknown> | undefined);
  if (testTurn) {
    recordTestModelCall(
      timingMetrics as TestUsageBag,
      assembled,
      "answer_stream",
      (timingMetrics as TestUsageBag)?.routedModel || testTurn.model
    );
  }
  return assembled;
}

import { ChatPromptTemplate } from "@langchain/core/prompts";
import { RunnableSequence, RunnablePassthrough, RunnableLambda } from "@langchain/core/runnables";
import { StringOutputParser } from "@langchain/core/output_parsers";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import type { Document } from "@langchain/core/documents";
import { VectorStoreRetriever } from "@langchain/core/vectorstores";
import fs from "fs/promises";
import path from "path";
import { BaseLanguageModel } from "@langchain/core/language_models/base";
import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { Readable } from "stream";
import { StreamingResponseData } from "@/types/StreamingResponseData";
import { initializeLocationIntentDetector, hasLocationIntentAsync } from "@/utils/server/locationIntentDetector";
import {
  classifyGeographicLocation,
  isGeographicLocationCheckEnabled,
  runLocationCheckWithRetrieval,
  type GeographicLocationCheckResult,
} from "@/utils/server/geographicLocationCheck";
import { TechniqueRefusalStreamFilter } from "@/utils/server/techniqueRefusal";
import {
  FirstPassCleanupHold,
  FollowUpStreamGate,
  namesFromToolDefinitions,
} from "@/utils/server/followUpStreamGate";
import { PineconeStore } from "@langchain/pinecone";
import { TypedSuggestion } from "@/types/Suggestion";
import { v4 as uuidv4 } from "uuid";

import { BaseCallbackHandler } from "@langchain/core/callbacks/base";
import { SiteConfig as AppSiteConfig, LibraryConfigEntry } from "@/types/siteConfig";
import { ChatMessage, convertChatHistory } from "@/utils/shared/chatHistory";
import { NextRequest } from "next/server";
import { extractGeoToolCalls, extractStreamedTextDelta } from "@/utils/server/geoToolCalls";
import { stripQuotedTitlesFromAttributionLines } from "@/utils/server/quoteAttribution";
import {
  buildRetrievalReinvokeMessages,
  executeRetrievalTool,
  finalizeRetrievalUserAnswer,
  getRetrievalToolGuidance,
  isForcedRetryAnswerTooThin,
  isIncompleteRetrievalAnswer,
  isRetrievalToolName,
  isStrippedRemainderTooThin,
  stripLeadingRetrievalNarration,
  MAX_RETRIEVAL_TOOL_ITERATIONS,
  parseCompleteListFlag,
  RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE,
  RETRIEVAL_TOOL_DEFINITIONS,
  RetrievalToolContext,
  shouldAllowAnotherRetrievalRound,
  shouldBindRetrievalTools,
  shouldSkipFurtherRetrievalAfterExpansion,
} from "@/utils/server/tools/retrievalTools";
import {
  recordFirstRetrievalSourcesSafely,
  recordRetrievalToolCallSafely,
} from "@/utils/server/retrievalToolCallLog";
import { sendOpsAlert } from "./emailOps";
import {
  buildActiveFilterPromptData,
  buildActiveFiltersSummaryForGeneration,
  logAuthorScopeDebug,
  type ActiveFilterPromptData,
} from "./activeFilterPrompt";
import { combineDocumentsFn, planLibraryRetrieval } from "./ragDocumentUtils";
import { libraryEntryName } from "@/utils/libraryEntries";
import { extractJsonArray } from "./suggestionParsing";
import { filterSuggestionsForDiversity } from "./suggestionDiversity";
import { AuthorScopeHint, AuthorScopeMode } from "./authorConstants";
import { getAuthorScopeIndex } from "./authorIndex";
import { hasByAuthorContentIntent } from "./authorMentionIntent";
import { collectExplicitAuthorMatches, getAuthorMatchQuestion, resolveAuthorScope } from "./authorScopeResolver";
import { isDraftingOrTranslationQuery } from "./draftingIntentDetector";
import {
  buildLibraryFilter,
  buildMasterSwamiFilter,
  buildNamedAuthorsFilter,
  buildRetrievalToolFilter,
  retrieveWithAuthorScopeBlend,
  retrieveWithNamedAuthorFallback,
  type RetrievalFilterCapture,
} from "./authorScopeRetrieval";
import { getCondenseTemplateWithAuthorScope, invokeRephraseWithAuthorScope } from "./rephraseWithAuthorScope";
import {
  detectLocationIntentAfterEnglishRestatement,
  resolveEnglishLocationAndFirstRetrievalQuery,
} from "./englishRetrievalQuery";
import {
  appendQuoteRoleGuidance,
  resolveQuoteRoleForSite,
  searchQueryForQuoteRole,
  type QuoteRoleDecision,
} from "./quotedSpanEmbedding";
import {
  formatRelevanceCutoffLog,
  getEffectiveMinRetrievalScore,
  mergeRelevanceStats,
  resolveNoSourcesReason,
  similaritySearchWithRelevance,
  type RelevanceStats,
} from "./retrievalRelevance";

export function isAutoAuthorScopeActive(
  siteConfig?: AppSiteConfig | null,
  selectedCollectionKey?: string
): boolean {
  return siteConfig?.enableAutoAuthorScope === true && selectedCollectionKey === "auto";
}

const EXPLICIT_PLACE_CUE =
  /\b(?:near|nearby|nearest|closest|centers?|groups?|address(?:es)?)\b/i;
const IN_PLACE_CUE = /\bin\s+[A-Z][A-Za-z]+/;

function hasExplicitPlaceCue(question: string): boolean {
  return EXPLICIT_PLACE_CUE.test(question) || IN_PLACE_CUE.test(question);
}

type BindableChatModel = {
  bindTools: (tools: unknown[], kwargs?: Record<string, unknown>) => unknown;
};

/** Native Chat Completions named-function tool_choice. @langchain/openai 1.4.7 sends this object unchanged. */
const GET_USER_LOCATION_TOOL_CHOICE = {
  type: "function" as const,
  function: { name: "get_user_location" },
};

function includesGetUserLocationTool(tools: unknown[]): boolean {
  return tools.some((tool) => {
    if (!tool || typeof tool !== "object") {
      return false;
    }
    const record = tool as { name?: unknown; function?: { name?: unknown } };
    return record.name === "get_user_location" || record.function?.name === "get_user_location";
  });
}

/**
 * Bind tools for the first answer turn.
 * Force get_user_location on confirmed OpenAI geo turns.
 * Skip this force when geo tools are absent or the model is Anthropic.
 */
function bindFirstAnswerTurnTools(
  model: { bindTools?: unknown },
  tools: unknown[],
  modelName: string
): unknown {
  if (typeof model.bindTools !== "function") {
    throw new Error(`Chat model "${modelName}" does not support tool binding`);
  }
  const bindable = model as BindableChatModel;
  const forceGetUserLocation = includesGetUserLocationTool(tools) && !isAnthropicModel(modelName);
  if (forceGetUserLocation) {
    return bindable.bindTools(tools, { tool_choice: GET_USER_LOCATION_TOOL_CHOICE });
  }
  return bindable.bindTools(tools);
}

/**
 * Skip geo when the question asks for content by a named author.
 * A place or topic word does not override that intent.
 */
function shouldSkipGeoForAuthorContent(
  question: string | undefined,
  siteConfig?: AppSiteConfig | null
): boolean {
  if (!question?.trim()) {
    return false;
  }
  return hasByAuthorContentIntent(question, collectExplicitAuthorMatches(question, siteConfig));
}

export { buildActiveFilterPromptData } from "./activeFilterPrompt";
export { jaccardSimilarity, filterSuggestionsForDiversity } from "./suggestionDiversity";

// S3 client for loading remote templates and configurations
const s3Client = new S3Client({
  region: process.env.AWS_REGION || "us-west-1",
});

// Define types and interfaces for the chain input and configuration
type AnswerChainInput = {
  question: string;
  chat_history: string;
  context?: any; // Added for tool execution results
  tool_messages?: any[]; // Added for tool execution messages
};

export type CollectionKey = "auto" | "master_swami" | "whole_library";

interface TemplateContent {
  content?: string;
  file?: string;
}

// Site configuration for makechain
interface SiteConfig {
  variables: Record<string, string>;
  templates: Record<string, TemplateContent>;
  modelName?: string;
  temperature?: number;
  siteId?: string;
}

// Add new interface for model config
interface ModelConfig {
  model: string;
  temperature: number;
  label?: string; // For identifying which model in streaming responses
  serviceTier?: "auto" | "default" | "flex" | "priority";
  reasoningEffort?: GrokReasoningEffort | "none";
  omitReasoningEffort?: boolean;
}

// Define TimingMetrics interface directly here
interface TimingMetrics {
  startTime?: number;
  pineconeSetupComplete?: number;
  firstTokenGenerated?: number;
  firstByteTime?: number;
  totalTokens?: number;
  tokensPerSecond?: number;
  totalTime?: number;
  ttfb?: number;
  /** Retrieval tool loop rounds completed for this request. */
  toolRounds?: number;
  /** Wall time spent executing retrieval tools (ms). */
  retrievalToolMs?: number;
  /** True when search_more_sources set complete_list on this request. */
  completeListRequested?: boolean;
}

// Loads text content from local filesystem with error handling
async function loadTextFile(filePath: string): Promise<string> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    console.warn(`Failed to load file: ${filePath}. Using empty string. (Error: ${error})`);
    return "";
  }
}

// Converts S3 readable stream to string for template loading
async function streamToString(stream: Readable): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk) => chunks.push(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

// Determines the prompt environment based on NODE_ENV
function getPromptEnvironment(): string {
  const nodeEnv = process.env.NODE_ENV;

  // Production and preview environments use prod templates
  if (nodeEnv === "production" || process.env.VERCEL_ENV === "preview") {
    return "prod";
  }

  return "dev";
}

// Retrieves template content from S3 bucket with error handling
// TODO: add caching to this function
async function loadTextFileFromS3(bucket: string, key: string): Promise<string> {
  try {
    const response = await s3Client.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
      })
    );

    if (!response.Body) {
      throw new Error("Empty response body");
    }

    return await streamToString(response.Body as Readable);
  } catch (error) {
    console.error(`Failed to load from S3: ${bucket}/${key}`, error);

    // Send ops alert for S3 loading failures
    try {
      await sendOpsAlert("S3 load failure", `Failed to load from S3: ${bucket}/${key}`, {
        error: error as Error,
        context: {
          operation: "load",
          bucket,
          key,
          function: "loadTextFileFromS3",
          template: key.includes("prompts/") ? "prompt template" : "configuration file",
        },
        stack: (error as Error).stack,
      });
    } catch (emailError) {
      console.error("Failed to send ops alert for S3 error:", emailError);
    }

    return "";
  }
}

// Processes a template by either using inline content or loading from file/S3
// Supports variable substitution using the provided variables map
async function processTemplate(
  template: TemplateContent,
  variables: Record<string, string>,
  basePath: string
): Promise<string> {
  let content = template.content || "";
  if (template.file) {
    if (template.file.toLowerCase().startsWith("s3:".toLowerCase())) {
      // Load from S3
      if (!process.env.S3_BUCKET_NAME) {
        throw new Error("S3_BUCKET_NAME not configured but s3: file path specified");
      }
      const startTime = Date.now();
      const s3Path = template.file.slice(3); // Remove 's3:' prefix
      const envPath = getPromptEnvironment();
      const s3Key = `site-config/${envPath}/prompts/${s3Path}`;
      content = await loadTextFileFromS3(process.env.S3_BUCKET_NAME, s3Key);
      const loadTime = Date.now() - startTime;
      console.log(`Loading S3 file took ${loadTime}ms`);
    } else {
      // Load from local filesystem
      content = await loadTextFile(path.join(basePath, template.file));
    }
  }
  return substituteVariables(content, variables);
}

// Replaces ${variable} syntax in templates with actual values from variables map
function substituteVariables(template: string, variables: Record<string, string>): string {
  return template.replace(/\${(\w+)}/g, (_, key) => variables[key] || `\${${key}}`);
}

// Loads site-specific configuration with fallback to default config
// Configurations control prompt templates, variables, and model behavior
async function loadSiteConfig(siteId: string): Promise<SiteConfig> {
  const promptsDir = process.env.SITE_PROMPTS_DIR || path.join(process.cwd(), "site-config/prompts");
  const configPath = path.join(promptsDir, `${siteId}.json`);

  try {
    const data = await fs.readFile(configPath, "utf8");
    return JSON.parse(data);
  } catch (error) {
    console.warn(`ERROR: Failed to load site-specific config for ${siteId}. Using default. (Error: ${error})`);
    const defaultPath = path.join(promptsDir, "default.json");
    const defaultData = await fs.readFile(defaultPath, "utf8");
    return JSON.parse(defaultData);
  }
}

// Processes the entire site configuration, loading all templates and applying variables
async function processSiteConfig(config: SiteConfig, basePath: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {
    ...config.variables,
    date: new Date().toLocaleDateString(),
  };

  for (const [key, template] of Object.entries(config.templates)) {
    result[key] = await processTemplate(template, result, basePath);
  }

  return result;
}

// Builds the complete chat prompt template for a specific site, incorporating
// site-specific variables and configurations
const getFullTemplate = async (siteId: string) => {
  const promptsDir = process.env.SITE_PROMPTS_DIR || path.join(process.cwd(), "site-config/prompts");
  const config = await loadSiteConfig(siteId);
  const processedConfig = await processSiteConfig(config, promptsDir);

  // Get the base template
  let fullTemplate = processedConfig.baseTemplate || "";

  // Replace variables from the 'variables' object
  if (config.variables) {
    for (const [key, value] of Object.entries(config.variables)) {
      const placeholder = new RegExp(`\\{${key}\\}`, "g");
      fullTemplate = fullTemplate.replace(placeholder, value);
    }
  }

  return fullTemplate;
};

// Template for converting follow-up questions into standalone questions
// This helps maintain context while allowing effective vector store querying
const CONDENSE_TEMPLATE = `Given the following conversation and a follow up question, rephrase the follow up question to be a standalone question.

LANGUAGE: Always write the standalone question in English. If the follow up is in another language, translate the meaning to English. Keep names, places, and numbers.

IMPORTANT: NEVER reformulate social messages or conversation closers. If the follow up input includes ANY
of the following:
1. Expressions of gratitude: "thanks", "thank you", "gracias", "merci", "danke", etc.
2. Conversation closers: "that's all", "I'm all set", "got it", "that's what I needed", "okay then", etc.
3. Acknowledgments: "I understand", "I see", "sounds good", "makes sense", etc.
4. General positive feedback: "great", "wonderful", "perfect", "nice", "awesome", etc.

DO NOT attempt to reformulate these into questions. Instead, return EXACTLY what the user said, word for word.

SPECIAL HANDLING FOR DIRECTIVES AND COMMANDS: If the follow up input is a command or directive that starts with action verbs (like "Suggest", "Create", "Write", "List", "Explain", "Summarize", "Go deeper", "Tell me more", "Turn this into", "Generate", "Add", "Compile", etc.), PRESERVE the exact command structure but ADD SPECIFIC CONTEXT from the conversation history about what the command refers to.

For example, if someone says "Create an email for this class" after discussing a "Karma workshop", reformulate to "Create an email for the Karma workshop".

Examples of directive reformulation:
- Input: "Suggest a closing meditation" (after discussing willpower)
  → Output: "Suggest a closing meditation related to willpower and spiritual growth"
- Input: "Go deeper on the second theme" (after a research response about concentration)
  → Output: "Go deeper on the theme of concentration and its relationship to willpower"
- Input: "Turn this into a class outline" (after research on devotion)
  → Output: "Turn this research on devotion into a class outline"
- Input: "Create a summary I can share" (after discussing meditation techniques)
  → Output: "Create a summary of meditation techniques that I can share with others"
- Input: "Create an email announcement for this class" (after planning an "Intro to Karma" class for newcomers)
  → Output: "Create an email announcement for the Intro to Karma class for newcomers"
- Input: "Generate a handout for students" (after planning a meditation workshop)
  → Output: "Generate a handout for students in the meditation workshop"

SPECIAL HANDLING FOR LOCATION CLARIFICATIONS: If the follow up input provides location information to clarify or correct a previous location-based query, combine the location information with the original question context. Look for:
- Zip codes: "94705", "My zip code is 94705", "No, 94705"
- Addresses: "123 Main St", "I'm at 123 Main Street"
- City/state corrections: "No, I'm in Berkeley", "Actually, I'm in San Francisco"
- Location negations followed by clarifications: "No, my location is...", "Actually, I'm in..."

For location clarifications, create a standalone question that incorporates the new location information with the context from the chat history.

Examples of inputs you should return unchanged:
- "Thanks for the information!"
- "That's all I needed, thank you."
- "Sounds good, I'll check that out."
- "Perfect, thank you very much."
- "Great, that answers my question."
- "I'm all set, thanks!"
- "That's helpful, I appreciate it."
- "Got it, thanks for explaining."
- "Okay, thank you!"
- "I understand now, thanks."

Examples of location clarifications that should be reformulated:
- Input: "No, my zip code is 94705" (after asking about centers near me)
  → Output: "Is there an Ananda center near zip code 94705?"
- Input: "Actually, I'm in Berkeley, California" (after asking about nearby centers)
  → Output: "Is there an Ananda center near Berkeley, California?"
- Input: "My address is 123 Main Street, Portland, Oregon" (after asking about local groups)
  → Output: "Are there Ananda meditation groups near 123 Main Street, Portland, Oregon?"

SPECIAL HANDLING FOR QUOTED SPANS: If the quoted text is a book or source title and the user asks about a topic, keep the full topical question. Do not use the title alone as the standalone question. If the quoted text is a passage the user wants to find, the standalone question MUST be that quoted passage alone. Do not rewrite a passage as a request for a quotation. Do not wrap a passage in "Can you provide", "What is the exact", or author names.

SPECIAL HANDLING FOR QUOTE REQUESTS WITHOUT A QUOTED SPAN: If the user asks for an exact quote, more quotes, a first sentence, a chapter, or where a passage lives, keep the topical substance from the conversation. Do not replace the question with a generic request such as "Can you provide more direct quotes from [authors]?"

<chat_history>
  {chat_history}
</chat_history>

Follow Up Input: {question}
Standalone question:`;

const CONDENSE_TEMPLATE_WITH_AUTHOR_SCOPE = getCondenseTemplateWithAuthorScope(CONDENSE_TEMPLATE);

// Retrieves documents from a specific library using vector similarity search
// Supports additional filtering beyond library selection
async function retrieveDocumentsByLibrary(
  retriever: VectorStoreRetriever,
  libraryName: string,
  k: number,
  query: string,
  baseFilter?: Record<string, unknown>,
  minRetrievalScore?: number
) {
  const libraryFilter = { library: libraryName };

  let finalFilter: Record<string, unknown>;
  if (baseFilter) {
    // Cleaner approach to merge filters with $and
    if ("$and" in baseFilter) {
      // If baseFilter already has $and, just add our library filter to it
      finalFilter = {
        ...baseFilter,
        $and: [...(baseFilter.$and as Array<Record<string, unknown>>), libraryFilter],
      };
    } else {
      // Otherwise create a new $and array with both filters
      finalFilter = {
        $and: [baseFilter, libraryFilter],
      };
    }
  } else {
    finalFilter = libraryFilter;
  }

  return similaritySearchWithRelevance(retriever.vectorStore, query, k, finalFilter, minRetrievalScore);
}

function emptyRelevanceStats(): RelevanceStats {
  return { rawHitCount: 0, rejectedLowRelevance: 0, topScore: null };
}

function refreshActiveFilterPromptData(
  target: ActiveFilterPromptData,
  siteConfig: AppSiteConfig | null | undefined,
  baseFilter: Record<string, unknown> | undefined,
  selectedCollectionKey: string | undefined,
  selectedLibraries: string[] | undefined,
  selectedTitleScopeLabel: string | undefined,
  namedAuthor?: string,
  broadenedFromAuthors?: string[]
): void {
  const refreshed = buildActiveFilterPromptData(
    siteConfig,
    baseFilter,
    selectedCollectionKey,
    selectedLibraries,
    selectedTitleScopeLabel,
    namedAuthor,
    broadenedFromAuthors
  );
  target.activeFiltersSummary = refreshed.activeFiltersSummary;
  target.hasRestrictiveFilters = refreshed.hasRestrictiveFilters;
  target.inferredAuthor = refreshed.inferredAuthor;
  target.broadenedFromAuthors = refreshed.broadenedFromAuthors;
  target.collectionLabel = refreshed.collectionLabel;
  target.selectedLibraries = refreshed.selectedLibraries;
  target.mediaTypes = refreshed.mediaTypes;
  target.titleScopeLabel = refreshed.titleScopeLabel;
}

export async function runStandardRetrieval(
  retriever: VectorStoreRetriever,
  question: string,
  sourceCount: number,
  searchFilter: Record<string, unknown> | undefined,
  includedLibraries: LibraryConfigEntry[],
  minRetrievalScore?: number
): Promise<{ documents: Document[]; relevance: RelevanceStats }> {
  const plan = planLibraryRetrieval(includedLibraries, sourceCount);

  if (plan.mode === "unfiltered") {
    const result = await similaritySearchWithRelevance(
      retriever.vectorStore,
      question,
      plan.sourceCount,
      searchFilter,
      minRetrievalScore
    );
    return { documents: result.documents, relevance: result };
  }

  if (plan.mode === "weighted") {
    const allDocuments: Document[] = [];
    let relevance = emptyRelevanceStats();
    const retrievalPromises = plan.allocations
      .filter(({ sources }) => sources > 0)
      .map(({ name, sources }) =>
        retrieveDocumentsByLibrary(retriever, name, sources, question, searchFilter, minRetrievalScore)
      );
    const resultArrays = await Promise.all(retrievalPromises);
    resultArrays.forEach((result) => {
      allDocuments.push(...result.documents);
      relevance = mergeRelevanceStats(relevance, result);
    });
    return { documents: allDocuments, relevance };
  }

  const finalFilter = buildLibraryFilter(plan.libraryNames, searchFilter);
  const result = await similaritySearchWithRelevance(
    retriever.vectorStore,
    question,
    plan.sourceCount,
    finalFilter,
    minRetrievalScore
  );
  return { documents: result.documents, relevance: result };
}

// Main chain creation function that sets up the complete conversational QA system
// Supports multiple models, weighted library access, and site-specific configurations
export const makeChain = async (
  retriever: VectorStoreRetriever,
  modelConfig: ModelConfig,
  sourceCount: number = 4,
  baseFilter?: Record<string, unknown>,
  sendData?: (data: StreamingResponseData) => void,
  resolveDocs?: (docs: Document[]) => void,
  rephraseModelConfig: ModelConfig = {
    model: OPENAI_FAST_MODEL,
    temperature: 0.1,
  },
  temporarySession: boolean = false,
  geoTools: any[] = [],
  request?: NextRequest,
  siteConfig?: AppSiteConfig | null,
  originalQuestion?: string, // Add this parameter to pass the original question
  selectedLibraries?: string[], // Selected libraries for filtering
  selectedCollectionKey?: string,
  selectedTitleScopeLabel?: string,
  /** Out-param: effective Pinecone filter after author/library scope (for search_more_sources). */
  retrievalFilterCapture?: RetrievalFilterCapture,
  /** Mutable timing bag written by the chat route; makeChain fills TTFB split fields. */
  timingMetrics?: Record<string, unknown>,
  /** Sticky id for xAI `x-grok-conv-id` (conversation id or siteId fallback). */
  promptCacheKey?: string,
  cachedRag?: CachedRagContext,
  onRagReady?: (ctx: CachedRagContext) => void
) => {
  const { temperature, label, serviceTier, reasoningEffort, omitReasoningEffort } = modelConfig;
  let model = modelConfig.model;
  const testCacheBustPrefix = testTurnFromTiming(timingMetrics)?.cacheBustPrefix;
  const answerChatOptions = () => {
    const turn = testTurnFromTiming(timingMetrics);
    return {
      temperature,
      model,
      streaming: true as const,
      ...(promptCacheKey ? { promptCacheKey } : {}),
      ...(serviceTier ? { serviceTier } : {}),
      ...(turn?.reasoningEffort ? { reasoningEffort: turn.reasoningEffort } : {}),
      ...(turn?.omitReasoningEffort ? { omitReasoningEffort: true } : {}),
      ...(!turn && reasoningEffort ? { reasoningEffort } : {}),
      ...(!turn && omitReasoningEffort ? { omitReasoningEffort: true } : {}),
    };
  };
  let answerModel: BaseLanguageModel; // Renamed for clarity
  let ensureAnswerModelFn: (() => Promise<BaseLanguageModel>) | null = null;
  let rephraseModel: BaseLanguageModel; // New model for rephrasing
  let activeInitModel = rephraseModelConfig.model;
  let isLocationQuery = false; // Flag to track if this is a location query
  let pendingLocationCheck: Promise<GeographicLocationCheckResult> | null = null;
  let confirmDeferredGeoPath: (() => void) | null = null;
  const isDraftingQuery = isDraftingOrTranslationQuery(originalQuestion);
  let capturedAuthorScopeHint: AuthorScopeHint = "default";
  // Current user utterance captured before rephrase, so named-author detection cannot
  // hard-filter on Master/Swami names the rewrite injected from prior turns.
  let capturedUserUtterance = "";
  let capturedQuoteRole: QuoteRoleDecision | null = null;
  // English restatement used for location checks and first-message library search.
  // The answer prompt keeps the original utterance so the model can reply in the user language.
  let englishRetrievalQuery = originalQuestion || "";
  let usedEnglishRestatement = false;
  // Set inside the retrieval step so the generation prompt can soften its answer when
  // restrictive filters yield no documents (see buildActiveFiltersSummaryForGeneration).
  let retrievalReturnedNoDocuments = false;
  const useAutoAuthorScope = isAutoAuthorScopeActive(siteConfig, selectedCollectionKey);
  const useCachePromptLayout = isCachePromptLayoutEnabled();

  // Get site ID from siteConfig if available
  const siteId = siteConfig?.siteId || process.env.SITE_ID;
  if (!siteId) {
    throw new Error("Site ID is required but not provided in siteConfig or SITE_ID environment variable");
  }

  // Get included libraries from siteConfig if available
  let includedLibraries: LibraryConfigEntry[] = siteConfig?.includedLibraries || [];

  // Filter libraries based on user selection if provided
  if (selectedLibraries && selectedLibraries.length > 0) {
    includedLibraries = includedLibraries.filter((lib) => selectedLibraries.includes(libraryEntryName(lib)));
  }

  try {
    // Initialize location intent detector if geo-awareness is enabled
    if (siteConfig?.enableGeoAwareness && siteId) {
      try {
        await initializeLocationIntentDetector(siteId);
      } catch (error) {
        console.warn(`⚠️ Failed to initialize location intent detector for site '${siteId}':`, error);
        console.warn("Geo-awareness will be disabled for this session");
      }
    }

    // Rephrase model first so non-English questions can be restated in English
    // before location checks bind geo tools and skip library search.
    rephraseModel = new ChatOpenAI({
      temperature: rephraseModelConfig.temperature,
      model: rephraseModelConfig.model,
      streaming: false, // No need for streaming here
      ...(isOpenAiGpt6Model(rephraseModelConfig.model)
        ? { modelKwargs: openaiGpt6ChatCompletionsKwargs() }
        : {}),
    }) as BaseLanguageModel;

    if (originalQuestion) {
      englishRetrievalQuery = await resolveEnglishLocationAndFirstRetrievalQuery(
        rephraseModel,
        originalQuestion
      );
      usedEnglishRestatement = englishRetrievalQuery !== originalQuestion;
    }

    // ✅ CONDITIONAL TOOL BINDING: Only bind geo tools if location intent is detected
    let shouldUseGeoTools = false;
    let locationIntentLatency = 0;

    if (!isDraftingQuery && originalQuestion && siteConfig?.enableGeoAwareness && geoTools.length > 0) {
      const intentDetectionStart = Date.now();
      markSpanStart(timingMetrics, "geoIntent");
      try {
        // Author-content intent wins. Place cues enable geo only when that intent is absent.
        shouldUseGeoTools = shouldSkipGeoForAuthorContent(originalQuestion, siteConfig)
          ? false
          : hasExplicitPlaceCue(originalQuestion) ||
            (await detectLocationIntentAfterEnglishRestatement(
              hasLocationIntentAsync,
              originalQuestion,
              englishRetrievalQuery
            ));
        locationIntentLatency = Date.now() - intentDetectionStart;
        if (timingMetrics) {
          timingMetrics.geoIntentMs = locationIntentLatency;
        }
        markSpanEnd(timingMetrics, "geoIntent");

        if (shouldUseGeoTools) {
          // 📊 COMPREHENSIVE GEO-AWARENESS LOGGING
          console.log(`🌍 GEO-AWARENESS METRICS:`, {
            siteId,
            query: (englishRetrievalQuery || originalQuestion)?.substring(0, 100),
            locationIntentDetected: shouldUseGeoTools,
            detectionLatency: `${locationIntentLatency}ms`,
            toolsAvailable: geoTools.length,
            timestamp: new Date().toISOString(),
          });
        }
      } catch (error) {
        locationIntentLatency = Date.now() - intentDetectionStart;
        if (timingMetrics) {
          timingMetrics.geoIntentMs = locationIntentLatency;
        }
        markSpanEnd(timingMetrics, "geoIntent");
        console.warn("⚠️ Error in semantic location intent detection:", error);
        console.warn("Falling back to disabled geo-awareness");

        // 🚨 ERROR LOGGING FOR GEO-AWARENESS
        console.error(`🌍 GEO-AWARENESS ERROR:`, {
          siteId,
          query: (englishRetrievalQuery || originalQuestion)?.substring(0, 100),
          error: error instanceof Error ? error.message : String(error),
          detectionLatency: `${locationIntentLatency}ms`,
          timestamp: new Date().toISOString(),
        });

        shouldUseGeoTools = false;
      }
    }

    let candidateLocationQuery = shouldUseGeoTools;
    if (
      candidateLocationQuery &&
      isGeographicLocationCheckEnabled(siteConfig) &&
      (englishRetrievalQuery || originalQuestion)
    ) {
      // Start the check now so it overlaps retrieval. Do not bind geo tools yet.
      pendingLocationCheck = classifyGeographicLocation(englishRetrievalQuery || originalQuestion || "");
      shouldUseGeoTools = false;
    }

    activeInitModel = model;
    let geoConfirmed = false;
    const bindRetrievalTools = shouldBindRetrievalTools(siteConfig, model, isAnthropicModel);
    let ensureAnswerModelPromise: Promise<BaseLanguageModel> | null = null;

    const applyGuardDecision = (decision: AnswerModelGuardDecision) => {
      model = decision.model;
      if (timingMetrics) {
        timingMetrics.routedModel = decision.model;
        timingMetrics.guardRoute = decision.route;
        timingMetrics.guardStatus = decision.status;
        timingMetrics.classifierMs = decision.classifierMs;
      }
      const turn = testTurnFromTiming(timingMetrics);
      if (turn) {
        turn.finalReminder = decision.applyFinalReminder;
        if (decision.applyFinalReminder) {
          turn.finalReminderText = decision.reminderText;
        }
        if (decision.route === "guarded") {
          turn.omitReasoningEffort = false;
          turn.reasoningEffort = "low";
        } else {
          turn.omitReasoningEffort = grokModelOmitsReasoningEffort(decision.model);
          turn.reasoningEffort = turn.omitReasoningEffort ? null : turn.reasoningEffort;
        }
      }
      if (sendData) {
        sendData({ model: decision.model });
      }
    };

    const ensureAnswerModel = async (): Promise<BaseLanguageModel> => {
      if (ensureAnswerModelPromise) {
        return ensureAnswerModelPromise;
      }
      ensureAnswerModelPromise = (async () => {
        const guardPromise = timingMetrics?._answerModelGuardPromise as
          | Promise<AnswerModelGuardDecision>
          | null
          | undefined;
        if (guardPromise) {
          const waitStart = Date.now();
          const decision = await guardPromise;
          if (timingMetrics) {
            timingMetrics.guardWaitMs = Date.now() - waitStart;
          }
          applyGuardDecision(decision);
        }

        const baseAnswerModel = getChatModel(answerChatOptions());
        const toolsToBind: any[] = [];
        if ((shouldUseGeoTools || geoConfirmed) && geoTools.length > 0 && request) {
          toolsToBind.push(...geoTools);
        }
        if (bindRetrievalTools) {
          toolsToBind.push(...RETRIEVAL_TOOL_DEFINITIONS);
        }
        if (toolsToBind.length > 0) {
          answerModel = bindFirstAnswerTurnTools(baseAnswerModel, toolsToBind, model) as BaseLanguageModel;
          if (shouldUseGeoTools || geoConfirmed) {
            console.log(
              "✅ Geo-awareness tools conditionally bound to chat model for location query:",
              originalQuestion?.substring(0, 100),
              `(model=${model})`
            );
          }
          if (bindRetrievalTools) {
            console.log(`✅ Retrieval tools bound to chat model (model=${model})`);
          }
        } else {
          answerModel = baseAnswerModel as BaseLanguageModel;
        }
        return answerModel;
      })();
      return ensureAnswerModelPromise;
    };

    if (shouldUseGeoTools && sendData) {
      sendData({
        status: "searching_locations",
        isLocationQuery: true,
      });
    }

    if (candidateLocationQuery && pendingLocationCheck) {
      confirmDeferredGeoPath = () => {
        isLocationQuery = true;
        geoConfirmed = true;
        console.log(
          "✅ Geo-awareness tools bound after location check:",
          originalQuestion?.substring(0, 100),
          `(model=${model})`
        );
        if (sendData) {
          sendData({
            status: "searching_locations",
            isLocationQuery: true,
          });
        }
      };
    }

    // Capture shouldUseGeoTools for use in retrieval sequence
    isLocationQuery = shouldUseGeoTools;
    ensureAnswerModelFn = ensureAnswerModel;
  } catch (error) {
    const errorMsg = `Failed to initialize models: ${error}`;
    console.error(errorMsg, error);

    // Send ops alert for OpenAI model initialization failures
    try {
      const errorString = error instanceof Error ? error.message : String(error);

      // Check if this is a quota/billing related error
      const isQuotaError =
        errorString.includes("429") ||
        errorString.includes("quota") ||
        errorString.includes("billing") ||
        errorString.includes("insufficient_quota") ||
        errorString.includes("rate_limit");

      if (isQuotaError) {
        await sendOpsAlert(
          `CRITICAL: OpenAI API Quota/Billing Issue`,
          `OpenAI model initialization failed due to quota or billing issues.

This prevents the system from:
- Initializing chat models for response generation
- Processing user queries
- Generating embeddings
- All AI-powered functionality

Models affected:
- Answer model: ${model} (temperature: ${temperature})
- Rephrase model: ${rephraseModelConfig.model} (temperature: ${rephraseModelConfig.temperature})

IMMEDIATE ACTION REQUIRED:
1. Check OpenAI account billing status
2. Verify payment methods and account standing
3. Review and increase quota limits if needed
4. Check API key permissions and validity

Error details: ${errorString}`,
          {
            error: error instanceof Error ? error : new Error(String(error)),
            context: {
              errorType: "openai_model_init_quota_failure",
              answerModel: model,
              rephraseModel: rephraseModelConfig.model,
              temperature,
              rephraseTemperature: rephraseModelConfig.temperature,
              label,
              timestamp: new Date().toISOString(),
              operation: "makeChain_model_initialization",
            },
          }
        );
      } else {
        await sendOpsAlert(
          `CRITICAL: OpenAI Model Initialization Failure`,
          `OpenAI model initialization failed during chain setup.

This prevents the system from:
- Creating language model chains
- Processing user queries
- Generating AI responses
- All chat functionality

Models affected:
- Answer model: ${model} (temperature: ${temperature})
- Rephrase model: ${rephraseModelConfig.model} (temperature: ${rephraseModelConfig.temperature})

IMMEDIATE ACTION REQUIRED:
1. Check OpenAI API service status
2. Verify API keys and configuration
3. Check network connectivity to OpenAI endpoints
4. Review model availability and permissions

Error details: ${errorString}`,
          {
            error: error instanceof Error ? error : new Error(String(error)),
            context: {
              errorType: "openai_model_init_failure",
              answerModel: model,
              rephraseModel: rephraseModelConfig.model,
              temperature,
              rephraseTemperature: rephraseModelConfig.temperature,
              label,
              timestamp: new Date().toISOString(),
              operation: "makeChain_model_initialization",
            },
          }
        );
      }
    } catch (emailError) {
      console.error("Failed to send OpenAI model initialization ops alert:", emailError);
    }

    throw attachLlmCallModel(new Error(`Model initialization failed for ${label || model}`), activeInitModel);
  }

  const condenseQuestionPrompt = ChatPromptTemplate.fromTemplate(CONDENSE_TEMPLATE);
  const promptLoadStart = Date.now();
  markSpanStart(timingMetrics, "promptLoad");
  const fullTemplate = await getFullTemplate(siteId);
  if (timingMetrics) {
    timingMetrics.promptLoadMs = Date.now() - promptLoadStart;
  }
  markSpanEnd(timingMetrics, "promptLoad");
  const templateWithReplacedVars = fullTemplate.replace(
    /\${(context|chat_history|question|activeFiltersSummary)}/g,
    (match, key) => `{${key}}`
  );
  const includeRetrievalToolGuidance = shouldBindRetrievalTools(siteConfig, model, isAnthropicModel);
  const retrievalToolGuidance = includeRetrievalToolGuidance ? getRetrievalToolGuidance() : "";

  type PromptDataTypeLike = {
    context: string;
    chat_history: string;
    question: string;
    activeFiltersSummary: string;
  };
  let answerPrompt: ChatPromptTemplate | RunnableLambda<PromptDataTypeLike, unknown>;
  let cacheLayoutSystemBody: string | null = null;
  if (useCachePromptLayout) {
    // Stable system prefix (cacheable) + variable human suffix (context/history/question once).
    // Use raw messages so braces in the site prompt are not misread as template vars.
    const stableSystem = stripVariablePromptPlaceholders(templateWithReplacedVars);
    cacheLayoutSystemBody = applyTestCacheBust(
      includeRetrievalToolGuidance ? `${stableSystem}\n\n${retrievalToolGuidance}` : stableSystem,
      testCacheBustPrefix
    );
    answerPrompt = RunnableLambda.from((input: PromptDataTypeLike) => [
      new SystemMessage(cacheLayoutSystemBody as string),
      new HumanMessage(
        buildVariableHumanMessage({
          context: input.context,
          chatHistory: input.chat_history,
          question: input.question,
          activeFiltersSummary: input.activeFiltersSummary,
        })
      ),
    ]);
  } else {
    // Legacy: context prepended again even though the site template already has {context}.
    const answerPromptBody = includeRetrievalToolGuidance
      ? `{context}\n\n${templateWithReplacedVars}\n\n${retrievalToolGuidance}`
      : `{context}\n\n${templateWithReplacedVars}`;
    answerPrompt = ChatPromptTemplate.fromTemplate(answerPromptBody);
  }
  const activeFilterPromptData = buildActiveFilterPromptData(
    siteConfig,
    baseFilter,
    selectedCollectionKey,
    selectedLibraries,
    selectedTitleScopeLabel
  );

  // Rephrase the initial question into a dereferenced standalone question based on
  // the chat history to allow effective vectorstore querying.
  // Use the faster rephraseModel for standalone question generation
  const standaloneQuestionChain = RunnableSequence.from([
    condenseQuestionPrompt,
    rephraseModel,
    new StringOutputParser(),
  ]);

  // Runnable sequence for retrieving documents
  const retrievalSequence = RunnableSequence.from([
    async (input: AnswerChainInput) => {
      const retrievalStart = Date.now();
      markSpanStart(timingMetrics, "retrieval");
      retrievalReturnedNoDocuments = false;
      try {
      const applyConfirmedGeoPath = (): Document[] => {
        confirmDeferredGeoPath?.();
        retrievalReturnedNoDocuments = false;
        if (sendData) {
          sendData({ sourceDocs: [], isLocationQuery: true });
        }
        if (resolveDocs) {
          resolveDocs([]);
        }
        if (timingMetrics) {
          timingMetrics.retrievalMs = Date.now() - retrievalStart;
        }
        return [];
      };

      if (cachedRag?.documents) {
        const cachedDocuments = cachedRag.documents;
        if (timingMetrics) {
          timingMetrics.retrievalMs = 0;
        }
        const cachedLocationCheck = pendingLocationCheck;
        pendingLocationCheck = null;
        if (cachedLocationCheck) {
          const { location, retrieved } = await runLocationCheckWithRetrieval(
            cachedLocationCheck,
            async () => cachedDocuments
          );
          if (location.isGeographicLocation) {
            return applyConfirmedGeoPath();
          }
          return retrieved;
        }
        return cachedDocuments;
      }

      const locationCheckPromise = pendingLocationCheck;
      pendingLocationCheck = null;

      const retrieveLibraryDocuments = async (emitSideEffects: boolean): Promise<Document[]> => {
      // Early return for location queries - skip Pinecone entirely for performance.
      // Drafting still retrieves; it only skips the empty-retrieval lecture and named-author / geo binds.
      if (isLocationQuery) {
        if (sendData && emitSideEffects) {
          sendData({ sourceDocs: [], isLocationQuery: true });
        }
        if (timingMetrics) {
          timingMetrics.retrievalMs = Date.now() - retrievalStart;
        }
        return [];
      }

      const allDocuments: Document[] = [];
      const minRetrievalScore = getEffectiveMinRetrievalScore(siteConfig, baseFilter);
      let retrievalRelevance = emptyRelevanceStats();
      const quoteRole =
        capturedQuoteRole ??
        (await resolveQuoteRoleForSite(
          siteId,
          capturedUserUtterance || originalQuestion || input.question,
          input.question
        ));
      capturedQuoteRole = quoteRole;
      const embeddingQuery = searchQueryForQuoteRole(quoteRole, input.question);
      if (!temporarySession) {
        console.log(`🔍 SEARCH QUERY: "${embeddingQuery}"`);
      }
      try {
        refreshActiveFilterPromptData(
          activeFilterPromptData,
          siteConfig,
          baseFilter,
          selectedCollectionKey,
          selectedLibraries,
          selectedTitleScopeLabel
        );
        if (retrievalFilterCapture) {
          retrievalFilterCapture.filter = undefined;
          retrievalFilterCapture.inferredAuthor = undefined;
          retrievalFilterCapture.broadenedFromAuthors = undefined;
        }
        // Only treat "auto" as a blend trigger when the site has opted in. Otherwise a stray
        // collection="auto" from a non-auto site must fall back to whole_library, not blend.
        let collectionMode: AuthorScopeMode;
        if (useAutoAuthorScope) {
          collectionMode = "auto";
        } else if (selectedCollectionKey === "master_swami" || selectedCollectionKey === "whole_library") {
          collectionMode = selectedCollectionKey;
        } else {
          collectionMode = "whole_library";
        }

        const authorScopeIndex = useAutoAuthorScope
          ? await getAuthorScopeIndex(siteId)
          : { canonicalAuthors: [], aliasIndex: {} };

        const authorMatchQuestion = getAuthorMatchQuestion(
          capturedUserUtterance || originalQuestion,
          input.question
        );
        const scopeDescriptor = resolveAuthorScope({
          question: authorMatchQuestion,
          scopeHint: capturedAuthorScopeHint,
          siteConfig,
          collectionMode,
          knownAuthors: authorScopeIndex.canonicalAuthors,
          generatedAliasIndex: authorScopeIndex.aliasIndex,
          skipNamedAuthor: isDraftingQuery,
        });

        if (scopeDescriptor.kind === "named") {
          const namedAuthorLabel = scopeDescriptor.authors.join(", ");
          refreshActiveFilterPromptData(
            activeFilterPromptData,
            siteConfig,
            baseFilter,
            selectedCollectionKey,
            selectedLibraries,
            selectedTitleScopeLabel,
            namedAuthorLabel
          );
          if (retrievalFilterCapture) {
            retrievalFilterCapture.inferredAuthor = namedAuthorLabel;
            retrievalFilterCapture.broadenedFromAuthors = undefined;
          }
        }

        if (useAutoAuthorScope && scopeDescriptor.kind !== "blend") {
          logAuthorScopeDebug({
            question: input.question,
            authorMatchQuestion,
            selectedCollectionKey,
            collectionMode,
            scopeHint: capturedAuthorScopeHint,
            scopeDescriptor,
            activeFilterPromptData,
            authorIndexSize: {
              authors: authorScopeIndex.canonicalAuthors.length,
              aliases: Object.keys(authorScopeIndex.aliasIndex).length,
            },
          });
        }

        if (scopeDescriptor.kind === "blend") {
          const libraryNames =
            includedLibraries.length > 0 ? includedLibraries.map(libraryEntryName) : undefined;
          if (retrievalFilterCapture) {
            retrievalFilterCapture.filter = buildRetrievalToolFilter(baseFilter, includedLibraries);
          }
          const { documents: blendedDocs, debug: blendRetrievalDebug, relevance: blendRelevance } =
            await retrieveWithAuthorScopeBlend(
            retriever,
            embeddingQuery,
            sourceCount,
            baseFilter,
            scopeDescriptor.masterSwamiBoost,
            libraryNames,
            minRetrievalScore
          );
          retrievalRelevance = blendRelevance;
          if (useAutoAuthorScope) {
            logAuthorScopeDebug({
              question: input.question,
              authorMatchQuestion,
              selectedCollectionKey,
              collectionMode,
              scopeHint: capturedAuthorScopeHint,
              scopeDescriptor,
              activeFilterPromptData,
              blendRetrieval: blendRetrievalDebug,
              authorIndexSize: {
                authors: authorScopeIndex.canonicalAuthors.length,
                aliases: Object.keys(authorScopeIndex.aliasIndex).length,
              },
            });
          }
          allDocuments.push(...blendedDocs);
        } else if (scopeDescriptor.kind === "named") {
          const namedFilter = buildNamedAuthorsFilter(scopeDescriptor.authors, baseFilter);
          const {
            documents: namedDocs,
            relevance: namedRelevance,
            droppedNamedAuthor,
            searchFilter,
          } = await retrieveWithNamedAuthorFallback(
            (filter) =>
              runStandardRetrieval(
                retriever,
                embeddingQuery,
                sourceCount,
                filter,
                includedLibraries,
                minRetrievalScore
              ),
            namedFilter,
            {
              question: authorMatchQuestion,
              authors: scopeDescriptor.authors,
              sourceMode: scopeDescriptor.sourceMode,
            }
          );
          // Preferred author focus: retry without that author when hits are empty or unusable.
          // Strict "only by" / "only from" keeps the author filter.
          // Attribute other authors only when the broader search returned sources.
          if (droppedNamedAuthor) {
            const hasBroaderSources = namedDocs.length > 0;
            const inferredAuthorLabel = hasBroaderSources
              ? undefined
              : scopeDescriptor.authors.join(", ");
            refreshActiveFilterPromptData(
              activeFilterPromptData,
              siteConfig,
              baseFilter,
              selectedCollectionKey,
              selectedLibraries,
              selectedTitleScopeLabel,
              inferredAuthorLabel,
              hasBroaderSources ? scopeDescriptor.authors : undefined
            );
            if (retrievalFilterCapture) {
              retrievalFilterCapture.inferredAuthor = inferredAuthorLabel;
              retrievalFilterCapture.broadenedFromAuthors = hasBroaderSources
                ? scopeDescriptor.authors
                : undefined;
            }
            console.warn(
              `[RAG] Named-author filter for "${scopeDescriptor.authors.join(", ")}" returned no usable documents; retried without that author focus.`
            );
          }
          if (retrievalFilterCapture) {
            retrievalFilterCapture.filter = buildRetrievalToolFilter(searchFilter, includedLibraries);
          }
          retrievalRelevance = namedRelevance;
          allDocuments.push(...namedDocs);
        } else {
          let searchFilter = baseFilter;
          if (scopeDescriptor.kind === "hard" && scopeDescriptor.collection === "master_swami") {
            searchFilter = buildMasterSwamiFilter(baseFilter);
          }
          if (retrievalFilterCapture) {
            retrievalFilterCapture.filter = buildRetrievalToolFilter(searchFilter, includedLibraries);
          }

          const { documents: docs, relevance: standardRelevance } = await runStandardRetrieval(
            retriever,
            embeddingQuery,
            sourceCount,
            searchFilter,
            includedLibraries,
            minRetrievalScore
          );
          retrievalRelevance = standardRelevance;
          allDocuments.push(...docs);
        }
      } catch (err) {
        console.error(`[RAG] Error retrieving documents: ${err}`);
        throw err;
      }

      // No retrieved documents: continue to generation with empty context so the system
      // prompt can still answer (e.g. Ananda Wiki, Luca identity). Log for admin debugging.
      if (allDocuments.length === 0) {
        retrievalReturnedNoDocuments = true;
        const reason = resolveNoSourcesReason(retrievalRelevance);
        const warningMsg =
          reason === "low_relevance"
            ? `⚠️ NO SOURCES: All ${retrievalRelevance.rawHitCount} retrieved documents were below minRetrievalScore (${minRetrievalScore}) for question: "${embeddingQuery.substring(0, 100)}..."`
            : `⚠️ NO SOURCES: No documents retrieved for question: "${embeddingQuery.substring(0, 100)}..."`;
        console.warn(warningMsg);
        if (reason === "low_relevance" && minRetrievalScore !== undefined) {
          console.warn(formatRelevanceCutoffLog(minRetrievalScore, retrievalRelevance));
        }
        if (sendData && emitSideEffects) {
          sendData({ sourceDocs: [] });
        }
        if (resolveDocs && emitSideEffects) {
          resolveDocs([]);
        }
        if (timingMetrics) {
          timingMetrics.retrievalMs = Date.now() - retrievalStart;
        }
        return allDocuments;
      }

      if (sendData && emitSideEffects) {
        try {
          // Validate serialization before streaming so a bad document falls back cleanly
          // to an empty source list instead of breaking the SSE stream. Route-level sendData
          // also guards serialization.
          JSON.stringify(allDocuments);
          sendData({ sourceDocs: allDocuments });
        } catch (serializationError) {
          console.error("Failed to serialize source documents for streaming:", serializationError);
          sendData({ sourceDocs: [] });
        }
      }
      if (resolveDocs && emitSideEffects) {
        resolveDocs(allDocuments);
      }
      if (timingMetrics) {
        timingMetrics.retrievalMs = Date.now() - retrievalStart;
      }
      return allDocuments;
      };

      if (locationCheckPromise) {
        const { location, retrieved } = await runLocationCheckWithRetrieval(
          locationCheckPromise,
          () => retrieveLibraryDocuments(false)
        );
        if (location.isGeographicLocation) {
          return applyConfirmedGeoPath();
        }
        if (retrieved.length === 0) {
          if (sendData) {
            sendData({ sourceDocs: [] });
          }
        } else if (sendData) {
          try {
            JSON.stringify(retrieved);
            sendData({ sourceDocs: retrieved });
          } catch (serializationError) {
            console.error("Failed to serialize source documents for streaming:", serializationError);
            sendData({ sourceDocs: [] });
          }
        }
        if (resolveDocs) {
          resolveDocs(retrieved);
        }
        if (timingMetrics) {
          timingMetrics.retrievalMs = Date.now() - retrievalStart;
        }
        return retrieved;
      }

      return retrieveLibraryDocuments(true);
      } finally {
        markSpanEnd(timingMetrics, "retrieval");
      }
    },
    (docs: Document[]) => {
      const restatedQuestion = capturedRestatedQuestion || originalQuestion || "";
      if (onRagReady && restatedQuestion) {
        onRagReady({ restatedQuestion, documents: docs });
      }
      return {
        documents: docs,
        combinedContent: combineDocumentsFn(docs),
      };
    },
  ]);

  // Generate an answer to the standalone question based on the chat history
  // and retrieved documents. Additionally, we return the source documents directly.

  // Define the input type for the data that goes into the prompt
  type PromptDataType = {
    context: string;
    chat_history: string;
    question: string;
    activeFiltersSummary: string;
    documents: Document[]; // also include documents for passthrough
  };

  // Helper function to estimate token count (rough approximation: ~4 chars per token)
  const estimateTokens = (text: string): number => {
    if (!text) return 0;
    // Rough approximation: OpenAI models use ~4 characters per token on average
    // This is conservative - actual tokenization can vary
    return Math.ceil(text.length / 4);
  };

  // Helper function to truncate text to fit within token budget
  const truncateToTokenLimit = (text: string, maxTokens: number): string => {
    if (!text) return text;
    const estimatedTokens = estimateTokens(text);
    if (estimatedTokens <= maxTokens) return text;

    // Truncate to fit within limit (conservative: use 3.5 chars per token for truncation)
    const maxChars = Math.floor(maxTokens * 3.5);
    return text.substring(0, maxChars) + "...";
  };

  // Get model context limit (default to 8192 for safety, but newer models have higher limits)
  const getModelContextLimit = (modelName: string): number => {
    // Claude models (Fable/Sonnet/Opus/Haiku) — use a high but practical RAG budget
    if (modelName.toLowerCase().includes("claude")) {
      return 200000;
    }
    // Grok 4.5 has 500k context; keep a practical RAG packing budget
    if (modelName.toLowerCase().includes("grok")) {
      return 200000;
    }
    // GPT-6 models have a 1.05M context window. Keep a practical RAG packing budget.
    if (modelName.includes("gpt-6")) {
      return 200000;
    }
    // GPT-4.1 models (including mini, nano variants) have 128k context
    if (modelName.includes("gpt-4.1")) {
      return 128000;
    }
    // GPT-4o and GPT-4 Turbo have 128k context
    if (modelName.includes("gpt-4o") || modelName.includes("gpt-4-turbo")) {
      return 128000;
    }
    // GPT-4 has 8k context (older versions)
    if (modelName.includes("gpt-4") && !modelName.includes("turbo") && !modelName.includes("4.1")) {
      return 8192;
    }
    // GPT-3.5-turbo has 16k context (newer versions)
    if (modelName.includes("gpt-3.5-turbo")) {
      return 16384;
    }
    // Default to 8192 for safety - log warning if model not recognized
    console.warn(
      `⚠️ Model "${modelName}" not recognized by token limit detection. Using default limit of 8192 tokens. Please update getModelContextLimit() if this model has a different context limit.`
    );
    return 8192;
  };

  const modelContextLimit = getModelContextLimit(model);

  // This chain takes PromptDataType, selects necessary fields for the prompt, and generates a string answer
  const generationChainThatTakesPromptData = RunnableSequence.from([
    (input: PromptDataType) => {
      // Estimate token usage
      const systemPromptTokens = estimateTokens(
        useCachePromptLayout ? stripVariablePromptPlaceholders(fullTemplate) : fullTemplate
      );
      const questionTokens = estimateTokens(input.question);
      const chatHistoryTokens = estimateTokens(input.chat_history);
      const contextTokens = estimateTokens(input.context);

      if (timingMetrics) {
        timingMetrics.systemPromptTokens = systemPromptTokens;
        timingMetrics.contextTokens = contextTokens;
        timingMetrics.historyTokens = chatHistoryTokens;
      }

      const totalTokens = systemPromptTokens + questionTokens + chatHistoryTokens + contextTokens;

      // If we're over the model's context limit, truncate chat history and context
      // We can't truncate system prompt or question, so we need to ensure they fit
      if (totalTokens > modelContextLimit) {
        let truncatedChatHistory = input.chat_history;
        let truncatedContext = input.context;

        // First, truncate chat history (oldest messages first - remove from beginning)
        if (chatHistoryTokens > 0) {
          const chatHistoryLines = input.chat_history.split("\n");
          let currentChatTokens = chatHistoryTokens;
          let truncatedLines = [...chatHistoryLines];
          const originalChatHistoryLength = input.chat_history.length;
          let removedTokens = 0;

          // Remove oldest messages until we're under the limit
          // Keep removing pairs of lines (Human/Assistant pairs) from the beginning
          while (
            currentChatTokens > 0 &&
            systemPromptTokens + questionTokens + currentChatTokens + contextTokens > modelContextLimit
          ) {
            if (truncatedLines.length >= 2) {
              // Remove one Q&A pair (2 lines: Human and Assistant)
              const removedText = truncatedLines[0] + "\n" + truncatedLines[1];
              const removedTokenCount = estimateTokens(removedText);
              truncatedLines = truncatedLines.slice(2);
              currentChatTokens -= removedTokenCount;
              removedTokens += removedTokenCount;
            } else if (truncatedLines.length === 1) {
              // If only one line left, remove it too
              const removedTokenCount = estimateTokens(truncatedLines[0]);
              truncatedLines = [];
              currentChatTokens -= removedTokenCount;
              removedTokens += removedTokenCount;
            } else {
              break;
            }
          }
          truncatedChatHistory = truncatedLines.join("\n");

          if (removedTokens > 0 && sendData) {
            const removedChars = originalChatHistoryLength - truncatedChatHistory.length;
            console.warn(
              `⚠️ Chat history truncated: ${removedTokens} tokens (${removedChars} characters) removed from oldest messages to fit within model limit.`
            );
          }
        }

        // Then truncate context if still needed
        const remainingOverage =
          systemPromptTokens +
          questionTokens +
          estimateTokens(truncatedChatHistory) +
          contextTokens -
          modelContextLimit;
        if (remainingOverage > 0 && contextTokens > 0) {
          const contextTokenBudget = contextTokens - remainingOverage;
          const originalContextLength = input.context.length;
          truncatedContext = truncateToTokenLimit(input.context, Math.max(0, contextTokenBudget));
          const truncatedContextLength = truncatedContext.length;
          const truncatedChars = originalContextLength - truncatedContextLength;
          const truncatedTokens = contextTokens - estimateTokens(truncatedContext);

          console.warn(
            `⚠️ Context truncated: ${truncatedTokens} tokens (${truncatedChars} characters) removed to fit within model limit.`
          );
        }

        console.warn(
          `⚠️ Token limit exceeded (${totalTokens} > ${modelContextLimit}). Truncated chat history and context to fit within model limit.`
        );

        return {
          context: truncatedContext,
          chat_history: truncatedChatHistory,
          question: input.question,
          activeFiltersSummary: input.activeFiltersSummary,
        };
      }

      return {
        context: input.context,
        chat_history: input.chat_history,
        question: input.question,
        activeFiltersSummary: input.activeFiltersSummary,
      };
    },
    answerPrompt,
    (promptValue: unknown) => promptValue,
    RunnableLambda.from(async (promptValue: unknown, config?: { callbacks?: unknown }) => {
      if (ensureAnswerModelFn) {
        await ensureAnswerModelFn();
      }
      if (timingMetrics) {
        timingMetrics.answerModelStart = Date.now();
      }
      markSpanStart(timingMetrics, "answerModelWait");
      const streamModel = answerModel as unknown as {
        stream: (
          messages: unknown,
          options?: { signal?: AbortSignal }
        ) => AsyncIterable<unknown> | Promise<AsyncIterable<unknown>>;
      };
      const handlers = tokenHandlersFromConfig(config);
      return streamHedgedAnswer(
        streamModel,
        applyArmFFinalReminder(promptValue, timingMetrics),
        timingMetrics,
        async (chunk) => {
        const text = extractStreamedTextDelta(chunk);
        if (!text) {
          return;
        }
        for (const handler of handlers) {
          await handler(text);
        }
      });
    }),
  ]);

  // Chain to prepare input for generationChain and combine its output with sourceDocuments
  const fullAnswerGenerationChain = RunnablePassthrough.assign({
    answer: generationChainThatTakesPromptData, // Use the new chain
    sourceDocuments: (input: PromptDataType) => input.documents, // input here is PromptDataType
  });

  const answerChain = RunnableSequence.from([
    // Step 1: Combine retrieval and original input
    {
      retrievalOutput: retrievalSequence,
      originalInput: new RunnablePassthrough<AnswerChainInput>(),
    },
    // Step 2: Map to the required fields
    (input: {
      retrievalOutput: { combinedContent: string; documents: Document[] };
      originalInput: AnswerChainInput;
    }) => ({
      context: input.retrievalOutput.combinedContent,
      chat_history: input.originalInput.chat_history,
      question:
        usedEnglishRestatement && originalQuestion
          ? originalQuestion
          : input.originalInput.question,
      activeFiltersSummary: appendQuoteRoleGuidance(
        buildActiveFiltersSummaryForGeneration(
          activeFilterPromptData,
          retrievalReturnedNoDocuments,
          { isDraftingQuery }
        ),
        capturedQuoteRole
      ),
      documents: input.retrievalOutput.documents, // Pass documents along
    }),
    fullAnswerGenerationChain, // This now takes the mapped input and produces { answer, sourceDocuments }
  ]);

  // Store the restated question in a closure to be accessed later
  let capturedRestatedQuestion = "";

  // Combine all chains into the final conversational retrieval QA chain
  const conversationalRetrievalQAChain = RunnableSequence.from([
    {
      question: async (input: AnswerChainInput) => {
        capturedUserUtterance = input.question;
        if (cachedRag?.restatedQuestion) {
          capturedRestatedQuestion = cachedRag.restatedQuestion;
          return cachedRag.restatedQuestion;
        }
        if (!temporarySession) {
          console.log(`🔍 ORIGINAL QUESTION: "${input.question}"`);
        }

        // TODO: Possibly remove this. Simple social pattern code. There was a query where someone said,
        // "Thank you. Would you please add me to the mailing list?" And it just said, "You're welcome."
        // Check for social messages like "thanks" and bypass reformulation.
        // This is a fallback to catch the basic cases in case the CONDENSE_TEMPLATE does not handle it correctly.
        const simpleSocialPattern =
          /^(thanks|thank you|gracias|merci|danke|thank|thx|ty|thank u|muchas gracias|vielen dank|great|awesome|perfect|good|nice|ok|okay|got it|perfect|clear)[\s!.]*$/i;
        const socialMatch = simpleSocialPattern.test(input.question.trim());
        if (socialMatch) {
          capturedRestatedQuestion = input.question; // Store for later
          return input.question; // Don't reformulate social messages
        }

        // Quote-role skip: keep a quoted passage from being rewritten as a request
        // for a quotation. Title follow-ups still condense so chat history is kept.
        capturedQuoteRole = await resolveQuoteRoleForSite(siteId, input.question, input.question);
        if (capturedQuoteRole.skipQuoteOnlyCondense) {
          capturedRestatedQuestion = input.question;
          return input.question;
        }

        if (input.chat_history.length === 0) {
          // First question: skip history rewrite (TTFB). Use the English restatement
          // when the user asked in another language so library search hits English embeddings.
          capturedRestatedQuestion = englishRetrievalQuery || input.question;
          return capturedRestatedQuestion;
        }

        // Get the reformulated standalone question
        let standaloneQuestion: string;
        const rephraseStart = Date.now();
        markSpanStart(timingMetrics, "rephrase");
        try {
          if (useAutoAuthorScope && input.chat_history.length > 0) {
            const rephraseResult = await invokeRephraseWithAuthorScope(
              rephraseModel,
              {
                chat_history: input.chat_history,
                question: input.question,
              },
              CONDENSE_TEMPLATE_WITH_AUTHOR_SCOPE,
              input.question
            );
            standaloneQuestion = rephraseResult.standaloneQuestion;
            capturedAuthorScopeHint = rephraseResult.authorScope;
          } else if (input.chat_history.length > 0) {
            standaloneQuestion = await standaloneQuestionChain.invoke(input);
          } else {
            standaloneQuestion = input.question;
          }
        } catch (invokeError) {
          console.error("Error in standaloneQuestionChain.invoke:", invokeError);
          // Fallback to original question on error
          standaloneQuestion = input.question;
        } finally {
          if (timingMetrics && input.chat_history.length > 0) {
            timingMetrics.rephraseMs = Date.now() - rephraseStart;
          }
          markSpanEnd(timingMetrics, "rephrase");
        }

        if (!temporarySession) {
          console.log(`🔍 REFORMULATED TO: "${standaloneQuestion}"`);
          if (standaloneQuestion === input.question) {
            console.warn("⚠️ REFORMULATION WARNING: Question unchanged - this may indicate missing context in history");
          }
        }

        capturedRestatedQuestion = standaloneQuestion; // Store for later
        return standaloneQuestion;
      },
      chat_history: (input: AnswerChainInput) => input.chat_history,
    },
    answerChain, // Use the answer chain directly to maintain streaming
    // Add the restated question to the final result
    (result: { answer: string; sourceDocuments: Document[] }) => {
      return {
        ...result,
        question: capturedRestatedQuestion, // This is the restated question
      };
    },
  ]);

  return conversationalRetrievalQAChain;
};

// Load follow-up prompt template for a specific type (deeper, broader, or apply)
async function loadFollowUpPrompt(type: "deeper" | "broader" | "apply", siteId?: string): Promise<string> {
  const promptsDir = path.join(process.cwd(), "site-config", "followup-prompts");
  const attemptedPaths: string[] = [];

  // Try site-specific prompt first
  if (siteId) {
    const siteSpecificPath = path.join(promptsDir, `${siteId}-${type}-followup-prompt.txt`);
    attemptedPaths.push(siteSpecificPath);
    try {
      const sitePrompt = await fs.readFile(siteSpecificPath, "utf-8");
      const trimmed = sitePrompt.trim();
      if (trimmed) {
        return trimmed;
      }
      console.warn(`Follow-up prompt file is empty, falling back to default: ${siteSpecificPath}`);
    } catch (_error) {
      // Site-specific prompt not found, fall back to default
    }
  }

  // Try default prompt for type
  const defaultPath = path.join(promptsDir, `${type}-followup-prompt.txt`);
  attemptedPaths.push(defaultPath);
  try {
    const defaultPrompt = await fs.readFile(defaultPath, "utf-8");
    const trimmed = defaultPrompt.trim();
    if (!trimmed) {
      throw new Error(`Follow-up prompt file is empty: ${defaultPath}`);
    }
    return trimmed;
  } catch (error) {
    const message = `Failed to load follow-up prompt for type "${type}"${siteId ? ` (site: ${siteId})` : ""}. Attempted: ${attemptedPaths.join(", ")}`;
    console.error(message, error);
    throw new Error(message, { cause: error instanceof Error ? error : undefined });
  }
}

// Generate follow-up question suggestions using gpt-6-luna (deeper, broader, and apply when configured)
export async function generateFollowUpSuggestions(
  originalQuestion: string,
  aiResponse: string,
  conversationHistory: ChatMessage[],
  sourceDocuments: Document[],
  siteId?: string,
  enableApplySuggestions = false
): Promise<TypedSuggestion[]> {
  const includeApplyLane = enableApplySuggestions;

  // Create a lightweight model for suggestions
  const suggestionModel = new ChatOpenAI({
    model: OPENAI_FAST_MODEL,
    temperature: 0.7,
    modelKwargs: openaiGpt6ChatCompletionsKwargs(200),
  });

  // Format conversation history for context
  const formattedHistory = conversationHistory
      .slice(-6) // Last 6 messages (3 Q&A pairs) to avoid token limits
      .map((msg) => {
        const role = msg.role === "user" ? "User" : "AI";
        return `${role}: ${msg.content}`;
      })
      .join("\n\n");

  // Format source metadata for context
  const sourceMetadata = sourceDocuments
      .slice(0, 3) // Top 3 sources
      .map((doc, idx) => {
        const title = doc.metadata?.title || doc.metadata?.source || `Source ${idx + 1}`;
        const section = doc.metadata?.section || "";
        return section ? `${title} - ${section}` : title;
      })
      .join("\n");

  const truncatedResponse = aiResponse.length > 2500 ? `${aiResponse.substring(0, 2500)}...` : aiResponse;
  const historyContext = formattedHistory || "No previous conversation";
  const sourcesContext = sourceMetadata || "No sources available";

  const buildPrompt = async (type: "deeper" | "broader" | "apply") => {
    const template = await loadFollowUpPrompt(type, siteId);
    return template
      .replace("{originalQuestion}", originalQuestion)
      .replace("{aiResponse}", truncatedResponse)
      .replace("{conversationHistory}", historyContext)
      .replace("{sourceMetadata}", sourcesContext);
  };

  const loadLanePrompt = async (type: "deeper" | "broader" | "apply"): Promise<string | null> => {
    try {
      return await buildPrompt(type);
    } catch (error) {
      console.error(`Failed to load ${type} follow-up prompt; skipping ${type} lane:`, error);
      return null;
    }
  };

  const invokeSuggestion = (prompt: string) =>
    suggestionModel.invoke([{ role: "user", content: prompt }]).then((response) =>
      response.content && typeof response.content === "string" ? extractJsonArray(response.content) : []
    );

  const invokeLane = async (prompt: string | null, type: "deeper" | "broader" | "apply"): Promise<string[]> => {
    if (!prompt) {
      return [];
    }
    try {
      return await invokeSuggestion(prompt);
    } catch (error) {
      console.error(`Failed to generate ${type} follow-up suggestions; skipping ${type} lane:`, error);
      return [];
    }
  };

  const [deeperPrompt, broaderPrompt, applyPrompt] = await Promise.all([
    loadLanePrompt("deeper"),
    loadLanePrompt("broader"),
    includeApplyLane ? loadLanePrompt("apply") : Promise.resolve(null),
  ]);

  const [deeperSuggestions, broaderSuggestions, applySuggestions] = await Promise.all([
    invokeLane(deeperPrompt, "deeper"),
    invokeLane(broaderPrompt, "broader"),
    includeApplyLane ? invokeLane(applyPrompt, "apply") : Promise.resolve([]),
  ]);

  // Filter and dedupe suggestions (max 2 per category)
  const filteredDeeper = filterSuggestionsForDiversity(deeperSuggestions, [], 2, 0.6);
  const filteredApply = includeApplyLane
    ? filterSuggestionsForDiversity(applySuggestions, filteredDeeper, 2, 0.6)
    : [];
  const filteredBroader = filterSuggestionsForDiversity(
    broaderSuggestions,
    [...filteredDeeper, ...filteredApply],
    2,
    0.6
  );

  // Convert to typed suggestions (deeper → apply → broader)
  const typedSuggestions: TypedSuggestion[] = [
    ...filteredDeeper.map((text, idx) => ({
      id: uuidv4(),
      text,
      type: "deeper" as const,
      sourceDocId: sourceDocuments[0]?.metadata?.docId,
      score: 1.0 - idx * 0.1,
    })),
    ...filteredApply.map((text, idx) => ({
      id: uuidv4(),
      text,
      type: "apply" as const,
      sourceDocId: sourceDocuments[0]?.metadata?.docId,
      score: 1.0 - idx * 0.1,
    })),
    ...filteredBroader.map((text, idx) => ({
      id: uuidv4(),
      text,
      type: "broader" as const,
      sourceDocId: sourceDocuments[0]?.metadata?.docId,
      score: 1.0 - idx * 0.1,
    })),
  ];

  return typedSuggestions;
}

const CHAIN_STREAMING_IDLE_TIMEOUT_MS = process.env.NODE_ENV === "test" ? 1000 : 90000;

export function createStreamingDeadlineGuard(idleTimeoutMs: number) {
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  let activeReject: ((error: Error) => void) | null = null;

  const clearIdleTimer = () => {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
      timeoutHandle = null;
    }
  };

  const reset = () => {
    clearIdleTimer();
    activeReject = null;
  };

  /** (Re)arm idle watchdog — call on each token or tool activity while streaming. */
  const touchStreamingActivity = () => {
    if (!activeReject) {
      return;
    }
    clearIdleTimer();
    timeoutHandle = setTimeout(() => {
      activeReject?.(new Error(`Operation timed out after ${idleTimeoutMs}ms of inactivity`));
    }, idleTimeoutMs);
  };

  const waitWithDeadline = async <T>(operation: () => Promise<T>): Promise<T> => {
    return new Promise<T>((resolve, reject) => {
      activeReject = reject;

      operation()
        .then((value) => {
          reset();
          resolve(value);
        })
        .catch((error) => {
          reset();
          reject(error);
        });
    });
  };

  return { touchStreamingActivity, armOnFirstToken: touchStreamingActivity, reset, waitWithDeadline };
}

// Export the setupAndExecuteLanguageModelChain function
export type LanguageModelChainOptions = {
  /**
   * Optional client request for a streamed follow-up after retrieval.
   * When the flag is not true, the server keeps the full hold.
   * Clients must not send this flag by default.
   */
  streamFollowUp?: boolean;
  /** Preview-only harness turn. Ignored unless the route set it after auth. */
  testTurn?: TestTurnRuntime | null;
};

export async function setupAndExecuteLanguageModelChain(
  retriever: ReturnType<PineconeStore["asRetriever"]>,
  sanitizedQuestion: string,
  history: ChatMessage[],
  sendData: (data: StreamingResponseData) => void,
  sourceCount: number = 4,
  filter?: Record<string, unknown>,
  siteConfig?: AppSiteConfig | null,
  startTime?: number,
  temporarySession: boolean = false,
  request?: NextRequest,
  timingMetrics?: any, // Accept timing metrics for detailed tracking
  modelOverride?: string, // Optional model override for testing/comparison
  selectedLibraries?: string[], // Selected libraries for filtering
  selectedCollectionKey?: string,
  selectedTitleScopeLabel?: string,
  effectiveAccessLevel: number = 0,
  promptCacheKey?: string,
  options?: LanguageModelChainOptions
): Promise<{
  fullResponse: string;
  finalDocs: Document[];
  restatedQuestion: string;
  suggestionsPromise: Promise<TypedSuggestion[]>;
  model: string;
  temperature: number;
  isLocationQuery: boolean;
}> {
  const streamFollowUp = options?.streamFollowUp === true;
  const testTurn = options?.testTurn ?? null;
  const streamingDeadline = createStreamingDeadlineGuard(CHAIN_STREAMING_IDLE_TIMEOUT_MS);
  const isDraftingQuery = isDraftingOrTranslationQuery(sanitizedQuestion);
  let tokensStreamed = 0;
  let cachedRag: CachedRagContext | undefined;

  const modelName = testTurn?.model || modelOverride || siteConfig?.modelName || "gpt-4o";
  const temperature = siteConfig?.temperature || 0.3;
  const rephraseModelName = OPENAI_FAST_MODEL;
  const rephraseTemperature = 0.1;
  let isLocationQuery = false;
  let answerModelUsed = modelName;

  const trackStreamingData = (data: StreamingResponseData) => {
    if (data.isLocationQuery) {
      isLocationQuery = true;
    }
    if (typeof data.model === "string" && data.model.trim()) {
      answerModelUsed = data.model.trim();
    }
    sendData(data);
  };

  const guardPromise = startAnswerModelGuard({
    siteConfig,
    testTurn,
    question: sanitizedQuestion,
    history,
  });
  if (timingMetrics && guardPromise) {
    timingMetrics._answerModelGuardPromise = guardPromise;
  }

  if (!guardPromise) {
    sendData({ model: modelName });
  }

  // Send site ID immediately
  if (siteConfig?.siteId) {
    const expectedSiteId = process.env.SITE_ID || "default";

    if (siteConfig.siteId !== expectedSiteId) {
      console.error(`Error: Backend is using incorrect site ID: ${siteConfig.siteId}. Expected: ${expectedSiteId}`);
    }
    sendData({ siteId: siteConfig.siteId });
  }

  const isGeoEnabled = siteConfig?.enableGeoAwareness || false;
  let geoTools: any[] = [];
  if (isGeoEnabled && request) {
    const { TOOL_DEFINITIONS } = await import("./tools");
    geoTools = TOOL_DEFINITIONS;
  }

  const retrievalFilterCapture: RetrievalFilterCapture = {};
  const effectivePromptCacheKey =
    testTurn?.promptCacheKey || promptCacheKey || siteConfig?.siteId || process.env.SITE_ID || undefined;
  const pastMessages = convertChatHistory(history);
  if (timingMetrics && testTurn) {
    timingMetrics._testTurn = testTurn;
    timingMetrics.testTurnActive = true;
  }

  try {
    return await runWithQueryEmbeddingCache(() => runWithLlmCapacityRetry({
      model: modelName,
      provider: inferProviderFromModel(modelName),
      siteId: siteConfig?.siteId || process.env.SITE_ID,
      getTokensStreamed: () => tokensStreamed,
      execute: async ({ usePriorityTier }) => {
      streamingDeadline.reset();
      const serviceTier = resolveTestServiceTier(testTurn, usePriorityTier);
      const retryAnswerChatOptions = () => {
        const routed = (timingMetrics?.routedModel as string | undefined) || modelName;
        return {
          temperature,
          model: routed,
          streaming: true as const,
          ...(effectivePromptCacheKey ? { promptCacheKey: effectivePromptCacheKey } : {}),
          ...(serviceTier ? { serviceTier } : {}),
          ...(testTurn?.reasoningEffort ? { reasoningEffort: testTurn.reasoningEffort } : {}),
          ...(testTurn?.omitReasoningEffort ? { omitReasoningEffort: true } : {}),
        };
      };
      const chain = await makeChain(
        retriever,
        {
          model: modelName,
          temperature,
          ...(serviceTier ? { serviceTier } : {}),
          ...(testTurn?.reasoningEffort ? { reasoningEffort: testTurn.reasoningEffort } : {}),
          ...(testTurn?.omitReasoningEffort ? { omitReasoningEffort: true } : {}),
        },
        sourceCount,
        filter,
        trackStreamingData,
        undefined,
        { model: rephraseModelName, temperature: rephraseTemperature },
        temporarySession,
        geoTools,
        request,
        siteConfig,
        sanitizedQuestion, // Pass original question for intent detection
        selectedLibraries, // Pass selected libraries for filtering
        selectedCollectionKey,
        selectedTitleScopeLabel,
        retrievalFilterCapture,
        timingMetrics,
        effectivePromptCacheKey,
        cachedRag,
        (ctx) => {
          cachedRag = ctx;
        }
      );

      let fullResponse = ""; // This will be populated by streaming tokens
      let firstTokenTime: number | null = null;
      let firstByteTime: number | null = null;
      /** True only after a follow-up answer token was sent to the client. */
      let followUpVisibleReleased = false;
      const techniqueRefusalFilter = new TechniqueRefusalStreamFilter(siteConfig?.siteId);

      const emitVisibleAnswerToken = (text: string) => {
        const visible = techniqueRefusalFilter.push(text);
        if (!visible) {
          return;
        }
        if (!firstTokenTime) {
          firstTokenTime = Date.now();
          firstByteTime = Date.now();
          if (timingMetrics) {
            if (typeof timingMetrics.firstTokenGenerated !== "number") {
              timingMetrics.firstTokenGenerated = firstTokenTime;
            }
            if (typeof timingMetrics.answerModelStart === "number") {
              timingMetrics.answerModelWaitMs = firstTokenTime - timingMetrics.answerModelStart;
            }
          }
          markSpanEnd(timingMetrics, "answerModelWait");
          streamingDeadline.touchStreamingActivity();
          sendData({
            token: visible,
            timing: {
              firstTokenGenerated: firstTokenTime,
              ttfb: firstByteTime && startTime ? firstByteTime - startTime : undefined,
            },
          });
        } else {
          streamingDeadline.touchStreamingActivity();
          sendData({ token: visible });
        }
        fullResponse += visible;
        tokensStreamed += visible.length;
        followUpVisibleReleased = true;
      };

      const flushTechniqueRefusalHoldback = () => {
        const leftover = techniqueRefusalFilter.finish();
        if (!leftover) {
          return;
        }
        if (!firstTokenTime) {
          firstTokenTime = Date.now();
          firstByteTime = Date.now();
          if (timingMetrics) {
            if (typeof timingMetrics.firstTokenGenerated !== "number") {
              timingMetrics.firstTokenGenerated = firstTokenTime;
            }
            if (typeof timingMetrics.answerModelStart === "number") {
              timingMetrics.answerModelWaitMs = firstTokenTime - timingMetrics.answerModelStart;
            }
          }
          markSpanEnd(timingMetrics, "answerModelWait");
          streamingDeadline.touchStreamingActivity();
          sendData({
            token: leftover,
            timing: {
              firstTokenGenerated: firstTokenTime,
              ttfb: firstByteTime && startTime ? firstByteTime - startTime : undefined,
            },
          });
        } else {
          streamingDeadline.touchStreamingActivity();
          sendData({ token: leftover });
        }
        fullResponse += leftover;
        tokensStreamed += leftover.length;
        followUpVisibleReleased = true;
      };

      const replaceVisibleAnswer = (
        text: string,
        extra?: { status?: StreamingResponseData["status"]; timing?: StreamingResponseData["timing"] }
      ) => {
        if (streamFollowUp && followUpVisibleReleased) {
          if (process.env.NODE_ENV !== "production") {
            throw new Error("replaceVisibleAnswer must not run after answer text is visible");
          }
          return;
        }
        const visible = techniqueRefusalFilter.consumeComplete(text);
        sendData({
          ...(extra?.status ? { status: extra.status } : {}),
          token: visible,
          ...(extra?.timing ? { timing: extra.timing } : {}),
        });
        fullResponse = visible;
        tokensStreamed = visible.length;
        followUpVisibleReleased = true;
      };

      // Buffer for detecting NO_SOURCES_USED marker at start of response
      const NO_SOURCES_MARKER = "<<NO_SOURCES_USED>>";
      let tokenBuffer = "";
      let markerChecked = false;
      let _suppressSources = false; // Prefixed with _ to indicate intentionally unused (actual suppression via sendData)
      const firstPassCleanupHold = streamFollowUp ? new FirstPassCleanupHold() : null;
      let firstPassHoldActive = Boolean(firstPassCleanupHold);

      const emitFirstPassVisible = (text: string) => {
        if (!text) {
          return;
        }
        if (!firstPassCleanupHold || !firstPassHoldActive) {
          emitVisibleAnswerToken(text);
          return;
        }
        const slice = firstPassCleanupHold.push(text);
        if (slice) {
          emitVisibleAnswerToken(slice);
        }
      };

      const discardFirstPassHold = () => {
        firstPassHoldActive = false;
      };

      const finishFirstPassHold = () => {
        if (!firstPassCleanupHold || !firstPassHoldActive) {
          return;
        }
        firstPassHoldActive = false;
        const slice = firstPassCleanupHold.finish();
        if (slice) {
          emitVisibleAnswerToken(slice);
        }
      };

      const chainPromise = chain.invoke(
        {
          question: sanitizedQuestion,
          chat_history: pastMessages,
        },
        {
          callbacks: [
            {
              handleLLMNewToken(token: string) {
                // Buffer initial tokens to check for NO_SOURCES_USED marker
                if (!markerChecked) {
                  tokenBuffer += token;

                  // Once we have enough characters to check for marker (or clearly don't have it)
                  // Note: We check trimmed buffer has content before using startsWith,
                  // because "".startsWith("") is true, which would cause infinite buffering
                  const trimmed = tokenBuffer.trim();
                  if (
                    tokenBuffer.length >= NO_SOURCES_MARKER.length ||
                    (trimmed.length > 0 && !NO_SOURCES_MARKER.startsWith(trimmed))
                  ) {
                    markerChecked = true;

                    // Check if buffer starts with the marker
                    const trimmedBuffer = tokenBuffer.trimStart();
                    if (trimmedBuffer.startsWith(NO_SOURCES_MARKER)) {
                      _suppressSources = true;
                      // Strip marker and any following newline from buffer
                      tokenBuffer = trimmedBuffer.slice(NO_SOURCES_MARKER.length).replace(/^\n+/, "");
                      // Send empty sources with suppressSources flag to indicate intentional suppression
                      sendData({ sourceDocs: [], suppressSources: true });
                      console.log("🔇 Sources suppressed - AI indicated answer came from system prompt only");
                    }

                    // Now flush the buffer
                    if (tokenBuffer.length > 0) {
                      emitFirstPassVisible(tokenBuffer);
                    }
                    tokenBuffer = "";
                  }
                  return; // Don't process further until marker check is complete
                }

                // Normal token streaming (after marker check)
                emitFirstPassVisible(token);
              },
              async handleToolStart(tool: any, input: string) {
                streamingDeadline.touchStreamingActivity();
                console.log(`🔧 Tool called: ${tool.name} with input: ${JSON.stringify(input)}`);
              },
              async handleToolEnd(output: string) {
                streamingDeadline.touchStreamingActivity();
                console.log(`🔧 Tool output: ${output}`);
              },
              async handleToolError(error: Error) {
                streamingDeadline.touchStreamingActivity();
                console.error(`🔧 Tool error: ${error.message}`);
              },
            } as Partial<BaseCallbackHandler>,
          ],
        }
      );

      // The result from chain.invoke will now be an object { answer: AIMessageChunk, sourceDocuments: Document[], question: string }
      const result = (await streamingDeadline.waitWithDeadline(() => chainPromise)) as {
        answer: any; // AIMessageChunk object with content property
        sourceDocuments: Document[];
        question: string;
      };

      if (timingMetrics) {
        // Tool counters only here — provider usage must come from the *final* answer turn
        // (after geo/retrieval tool loops), not the initial tool-call response.
        timingMetrics.toolRounds = timingMetrics.toolRounds ?? 0;
        timingMetrics.retrievalToolMs = timingMetrics.retrievalToolMs ?? 0;
        timingMetrics.completeListRequested = false;
        recordFirstRetrievalSourcesSafely(timingMetrics, result.sourceDocuments);
      }

      // Handle tool calls with proper loop (OpenAI tool_calls + Anthropic tool_use / JSON fallback)
      let pendingToolCalls = extractGeoToolCalls(result.answer);
      const retrievalToolsEnabled = shouldBindRetrievalTools(siteConfig, modelName, isAnthropicModel);
      // Plain-text "I'll search…" with no tool_calls never entered this loop, so the leak became the answer.
      // Strip a glued narration prefix first so a real answer is not treated as incomplete.
      // Flag-on first-pass tokens sit in the cleanup hold until narration and attribution
      // lines are stable. Classify from that raw text, not from the still-empty emit buffer.
      const firstPassRawForClass =
        firstPassCleanupHold && firstPassCleanupHold.rawText()
          ? firstPassCleanupHold.rawText()
          : fullResponse;
      const firstPassWithoutNarration = stripLeadingRetrievalNarration(firstPassRawForClass);
      const firstPassIsSearchNarration =
        retrievalToolsEnabled &&
        (isIncompleteRetrievalAnswer(firstPassWithoutNarration) ||
          isStrippedRemainderTooThin(firstPassRawForClass, firstPassWithoutNarration));
      if (pendingToolCalls.length > 0 || firstPassIsSearchNarration) {
        discardFirstPassHold();
      } else {
        finishFirstPassHold();
      }
      let retrievalRoundHappened = false;
      if (pendingToolCalls.length > 0 || firstPassIsSearchNarration) {
        markSpanStart(timingMetrics, "retrievalTool");
        console.log("🔧 Starting tool execution loop");

        const { executeTool } = await import("./tools");
        const { ToolMessage, HumanMessage, AIMessage, SystemMessage } = await import("@langchain/core/messages");

        let currentResponse = result.answer;
        const allToolMessages: InstanceType<typeof ToolMessage>[] = [];
        const maxGeoIterations = 5;
        let iteration = 0;
        let retrievalIterations = 0;

        const originalSourceDocuments = Array.isArray(result.sourceDocuments) ? [...result.sourceDocuments] : [];
        const retrievalActiveFilterPromptData = buildActiveFilterPromptData(
          siteConfig,
          filter,
          selectedCollectionKey,
          selectedLibraries,
          selectedTitleScopeLabel,
          retrievalFilterCapture.inferredAuthor,
          retrievalFilterCapture.broadenedFromAuthors
        );

        let retrievalToolContext: RetrievalToolContext | null = null;
        /** After a non-empty retrieval expansion, ignore further retrieval tool_calls (no second "Gathering..." flash). */
        let retrievalExpansionSucceeded = false;
        /** True after any search_more_sources call sets complete_list. */
        let completeListRequested = false;
        /** Prevent double answer-only recovery (buffer discard + end-of-loop safety net). */
        let retrievalAnswerForced = false;
        let retrievalFetchFailed = false;
        let retrievalRoundLimitHit = false;
        /** True after the retrieval round sends retrieving_more_sources. */
        let retrievalStatusSent = false;
        /** True after a forced-turn gate releases answer text. */
        let forcedAnswerStreamReleased = false;
        /** Last retrieval follow-up buffer. Stream mode uses this at the full-hold end. */
        let lastRetrievalFollowUpBuffer = "";
        const quoteRoleSiteId = siteConfig?.siteId || process.env.SITE_ID || "";
        const restatedQuestionForTools =
          typeof result.question === "string" && result.question.trim()
            ? result.question
            : sanitizedQuestion;
        // Classify from the raw utterance, same as Active Filters / capturedQuoteRole.
        // Search still uses restatedQuestion via searchQueryForQuoteRole.
        const quoteRole = quoteRoleSiteId
          ? await resolveQuoteRoleForSite(quoteRoleSiteId, sanitizedQuestion, sanitizedQuestion)
          : null;
        if (retrievalToolsEnabled) {
          const vectorStore = retriever.vectorStore as PineconeStore;
          const pineconeIndex = vectorStore?.pineconeIndex;
          if (pineconeIndex) {
            const knownIds = originalSourceDocuments
              .map((doc) => (typeof doc.id === "string" ? doc.id : ""))
              .filter((id) => id.length > 0);
            const searchMoreFilter = retrievalFilterCapture.filter ?? filter;
            retrievalToolContext = new RetrievalToolContext({
              pineconeIndex,
              vectorStore,
              // Prefer the author/library-scoped filter from initial retrieval so
              // search_more_sources cannot escape a named-author (e.g. Asha) hard scope.
              filter: searchMoreFilter,
              knownSourceIds: knownIds,
              effectiveAccessLevel,
              siteConfig,
              quoteRole,
              restatedQuestion: restatedQuestionForTools,
            });
          }
        }

        const emitGuardedRetrievalAnswer = (answerText: string) => {
          flushTechniqueRefusalHoldback();
          const sourceText = fullResponse || answerText;
          const finalized = finalizeRetrievalUserAnswer({
            answerText: sourceText,
            fetchFailed: retrievalFetchFailed,
            roundLimitHit: retrievalRoundLimitHit,
            afterRetrievalAttempt: retrievalIterations > 0 || retrievalAnswerForced,
            afterForcedAnswerOnlyRetry: retrievalAnswerForced,
            fetchedAdditionalSources: retrievalIterations > 0,
          });
          const visible = techniqueRefusalFilter.consumeComplete(finalized.text);
          if (streamFollowUp && followUpVisibleReleased) {
            // Z2: do not replace text that the client already received.
            return fullResponse;
          }
          if (visible === fullResponse && !(streamFollowUp && visible)) {
            return visible;
          }
          if (finalized.usedFallback) {
            console.warn(
              `⚠️ Replacing incomplete retrieval answer with user-facing fallback (${finalized.reason})`
            );
          }
          // Same SSE event: clear any streamed narration, then show the cleaned answer.
          firstTokenTime = firstTokenTime ?? Date.now();
          firstByteTime = firstByteTime ?? Date.now();
          streamingDeadline.touchStreamingActivity();
          if (streamFollowUp) {
            // Status already went out at the start of the retrieval round.
            replaceVisibleAnswer(visible);
            return visible;
          }
          replaceVisibleAnswer(visible, { status: "retrieving_more_sources" });
          return visible;
        };

        /** Answer-only recovery so the client never stuck on "Gathering additional sources...". */
        const runForcedAnswerOnlyTurn = async (reason: string) => {
          console.warn(`⚠️ Forcing retrieval answer-only turn (${reason})`);
          retrievalAnswerForced = true;
          tokenBuffer = "";
          const keepVisibleAnswer =
            streamFollowUp &&
            followUpVisibleReleased &&
            (forcedAnswerStreamReleased || retrievalRoundHappened);
          if (!(streamFollowUp && (retrievalStatusSent || keepVisibleAnswer))) {
            sendData({ status: "retrieving_more_sources" });
            retrievalStatusSent = true;
          }
          const siteTemplate = await getFullTemplate(siteConfig?.siteId || "ananda-public");
          const activeFiltersSummary = appendQuoteRoleGuidance(
            buildActiveFiltersSummaryForGeneration(
              retrievalActiveFilterPromptData,
              (result.sourceDocuments?.length ?? 0) === 0,
              { isDraftingQuery }
            ),
            quoteRole
          );
          const reinvokeMessages = buildRetrievalReinvokeMessages({
            siteTemplate,
            contextDocs: result.sourceDocuments || [],
            chatHistory: pastMessages,
            question: sanitizedQuestion,
            activeFiltersSummary,
            allowMoreTools: false,
          });
          const answerOnlyModel = getChatModel(retryAnswerChatOptions());
          answerModelUsed = modelName;
          if (!keepVisibleAnswer) {
            techniqueRefusalFilter.reset();
            fullResponse = "";
            tokensStreamed = 0;
            followUpVisibleReleased = false;
            firstTokenTime = null;
            firstByteTime = null;
          }
          if (timingMetrics) {
            timingMetrics.answerModelStart = Date.now();
          }
          markSpanStart(timingMetrics, "answerModelWait");

          const recoveryMessages = applyArmFFinalReminder(
            [
              new SystemMessage(applyTestCacheBust(reinvokeMessages.system, testTurn?.cacheBustPrefix)),
              new HumanMessage(reinvokeMessages.human),
            ],
            timingMetrics
          );
          let recoveryResponse: any = null;
          let recoveryBuffered = "";
          const forcedGate = streamFollowUp
            ? new FollowUpStreamGate(namesFromToolDefinitions([...geoTools, ...RETRIEVAL_TOOL_DEFINITIONS]))
            : null;
          const emitForcedSlice = (text: string) => {
            if (!text) {
              return;
            }
            recoveryBuffered += text;
            if (forcedGate) {
              const slice = forcedGate.push(text);
              if (slice) {
                emitVisibleAnswerToken(slice);
              }
            }
          };
          let forcedStreamFailedAfterRelease = false;
          try {
            recoveryResponse = await streamHedgedAnswer(
              answerOnlyModel as unknown as {
                stream: (
                  messages: unknown,
                  options?: { signal?: AbortSignal }
                ) => AsyncIterable<unknown> | Promise<AsyncIterable<unknown>>;
              },
              recoveryMessages,
              timingMetrics,
              async (chunk) => {
                const text = extractStreamedTextDelta(chunk);
                if (!text) {
                  return;
                }
                if (forcedGate) {
                  emitForcedSlice(text);
                } else {
                  recoveryBuffered += text;
                }
              }
            );
          } catch (error) {
            if (!forcedGate?.hasReleased()) {
              throw error;
            }
            forcedStreamFailedAfterRelease = true;
            console.warn("⚠️ Forced answer stream error after prefix release. Keep the sent text.");
          }
          if (!recoveryResponse && !forcedStreamFailedAfterRelease) {
            recoveryResponse = await answerOnlyModel.invoke(recoveryMessages);
            const fallbackText =
              typeof recoveryResponse?.content === "string"
                ? recoveryResponse.content
                : extractStreamedTextDelta(recoveryResponse);
            if (fallbackText && !recoveryBuffered) {
              if (forcedGate) {
                emitForcedSlice(fallbackText);
              } else {
                recoveryBuffered = fallbackText;
              }
            }
          }
          if (forcedGate) {
            const end = forcedGate.finish();
            if (end.emit) {
              emitVisibleAnswerToken(end.emit);
            }
            if (end.leakStopped && forcedGate.hasReleased()) {
              emitVisibleAnswerToken(`\n\n${RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE}`);
            }
            if (end.usedFullHoldEnd) {
              // Do not emit yet. emitGuardedRetrievalAnswer sends the finalized text once.
              const visibleRecovery = techniqueRefusalFilter.consumeComplete(recoveryBuffered);
              fullResponse = visibleRecovery;
              tokensStreamed = visibleRecovery.length;
            }
            if (forcedGate.hasReleased()) {
              forcedAnswerStreamReleased = true;
            }
          } else {
            // Never stream a leaked tool call. emitGuardedRetrievalAnswer replaces leftovers.
            const visibleRecovery = techniqueRefusalFilter.consumeComplete(recoveryBuffered);
            if (visibleRecovery && !isIncompleteRetrievalAnswer(visibleRecovery)) {
              emitVisibleAnswerToken(visibleRecovery);
            } else {
              fullResponse = visibleRecovery;
              tokensStreamed = visibleRecovery.length;
            }
          }
          currentResponse = recoveryResponse;
          result.answer = recoveryResponse;
          pendingToolCalls = [];
        };

        /** One extra answer-only turn when the first forced retry is still thin. No third pass. */
        const forceRetrievalAnswerOnly = async (reason: string) => {
          await runForcedAnswerOnlyTurn(reason);
          if (streamFollowUp && followUpVisibleReleased) {
            return;
          }
          const stripped = stripLeadingRetrievalNarration(fullResponse);
          if (isIncompleteRetrievalAnswer(stripped) || isForcedRetryAnswerTooThin(stripped)) {
            await runForcedAnswerOnlyTurn(`${reason}; thin first retry`);
          }
        };

        await streamingDeadline.waitWithDeadline(async () => {
          if (pendingToolCalls.length === 0 && firstPassIsSearchNarration) {
            // Narration with no tool call: force an answer-only retry so the user
            // does not see the status line. Do not claim a fetch; none ran.
            await forceRetrievalAnswerOnly("first-pass search narration with no tool calls");
            emitGuardedRetrievalAnswer(fullResponse);
            return;
          }
          while (pendingToolCalls.length > 0) {
            const isRetrievalRound = pendingToolCalls.some((call) => isRetrievalToolName(call.name));
            if (isRetrievalRound) {
              if (!retrievalToolContext || retrievalIterations >= MAX_RETRIEVAL_TOOL_ITERATIONS) {
                if (retrievalIterations >= MAX_RETRIEVAL_TOOL_ITERATIONS) {
                  retrievalRoundLimitHit = true;
                }
                await forceRetrievalAnswerOnly(
                  !retrievalToolContext ? "missing retrieval tool context" : "max retrieval iterations"
                );
                break;
              }

              // Model sometimes emits another tool_call after we already expanded and unbound tools.
              // Do not flash status or re-fetch (usually 0 new / all dupes) — answer only.
              // complete_list may use the second round to fetch a full list source.
              const roundRequestsCompleteList = pendingToolCalls.some(
                (call) => call.name === "search_more_sources" && parseCompleteListFlag(call.args)
              );
              if (roundRequestsCompleteList) {
                completeListRequested = true;
                retrievalToolContext?.applyCompleteListBudget();
                if (timingMetrics) {
                  timingMetrics.completeListRequested = true;
                }
              }
              if (
                shouldSkipFurtherRetrievalAfterExpansion({
                  expansionSucceeded: retrievalExpansionSucceeded,
                  completeListRequested,
                })
              ) {
                await forceRetrievalAnswerOnly("sources already expanded; ignoring further tool calls");
                break;
              }

              retrievalIterations++;
              retrievalRoundHappened = true;
              sendData({ status: "retrieving_more_sources" });
              retrievalStatusSent = true;
            } else if (iteration >= maxGeoIterations) {
              console.warn(`⚠️ Tool execution loop reached max iterations (${maxGeoIterations})`);
              break;
            }

            iteration++;
            streamingDeadline.touchStreamingActivity();
            console.log(
              `🔧 Tool execution iteration ${iteration}, processing ${pendingToolCalls.length} tool calls`
            );

            const toolResults: Array<{ tool_call_id: string; content: string }> = [];
            const newlyFetchedDocs: Document[] = [];
            const pendingRetrievalCallLogs: Array<{
              toolName: string;
              args: unknown;
              documents: Document[];
              durationMs: number;
              knownSourceIds: string[];
            }> = [];
            const toolRoundStart = Date.now();

            for (const toolCall of pendingToolCalls) {
              const toolCallStart = Date.now();
              let retrievalDocuments: Document[] = [];
              const knownSourceIdsAtCall =
                isRetrievalToolName(toolCall.name) && retrievalToolContext
                  ? Array.from(retrievalToolContext.knownSourceIds)
                  : [];
              try {
                console.log(`🔧 Executing tool: ${toolCall.name} with args:`, toolCall.args);
                if (isRetrievalToolName(toolCall.name)) {
                  if (!retrievalToolContext) {
                    throw new Error("Retrieval tool context unavailable");
                  }
                  const retrievalResult = await executeRetrievalTool(
                    toolCall.name,
                    toolCall.args,
                    retrievalToolContext
                  );
                  if (retrievalResult.ok === false) {
                    retrievalFetchFailed = true;
                  }
                  retrievalDocuments = retrievalResult.documents;
                  newlyFetchedDocs.push(...retrievalResult.documents);
                  toolResults.push({
                    tool_call_id: toolCall.id,
                    content: JSON.stringify(retrievalResult.content),
                  });
                  console.log(`✅ Retrieval tool ${toolCall.name} executed:`, retrievalResult.content);
                } else {
                  const toolResult = await executeTool(toolCall.name, toolCall.args, request!, {
                    originalQuestion: sanitizedQuestion,
                  });
                  toolResults.push({
                    tool_call_id: toolCall.id,
                    content: JSON.stringify(toolResult),
                  });
                  console.log(`✅ Tool ${toolCall.name} executed successfully:`, toolResult);
                }
              } catch (error) {
                console.error(`❌ Tool ${toolCall.name} failed:`, error);
                if (isRetrievalToolName(toolCall.name)) {
                  retrievalFetchFailed = true;
                }
                toolResults.push({
                  tool_call_id: toolCall.id,
                  content: JSON.stringify({ error: error instanceof Error ? error.message : "Unknown error" }),
                });
              }
              if (isRetrievalToolName(toolCall.name)) {
                pendingRetrievalCallLogs.push({
                  toolName: toolCall.name,
                  args: toolCall.args,
                  documents: retrievalDocuments,
                  durationMs: Date.now() - toolCallStart,
                  knownSourceIds: knownSourceIdsAtCall,
                });
              }
            }

            if (timingMetrics && isRetrievalRound) {
              timingMetrics.toolRounds = (Number(timingMetrics.toolRounds) || 0) + 1;
              timingMetrics.retrievalToolMs =
                (Number(timingMetrics.retrievalToolMs) || 0) + (Date.now() - toolRoundStart);
            }

            for (const callLog of pendingRetrievalCallLogs) {
              try {
                recordRetrievalToolCallSafely(timingMetrics, callLog);
              } catch (error) {
                console.warn("Failed to record retrieval tool call for performance logging:", error);
              }
            }

            if (newlyFetchedDocs.length > 0) {
              result.sourceDocuments = [...(result.sourceDocuments || []), ...newlyFetchedDocs];
              sendData({ sourceDocs: result.sourceDocuments });
              if (isRetrievalRound) {
                retrievalExpansionSucceeded = true;
              }
            }

            const toolMessages = toolResults.map(
              (toolResult) =>
                new ToolMessage({
                  content: toolResult.content,
                  tool_call_id: toolResult.tool_call_id,
                })
            );
            allToolMessages.push(...toolMessages);

            // Follow-up answer turn after tools run. Do not bind get_user_location again.
            // Geo: no RAG sources (centers only). Retrieval: merge tool docs into context and answer.
            let nextModel = getChatModel(retryAnswerChatOptions());
            answerModelUsed = modelName;

            // Only allow another retrieval tool round when the last round returned nothing usable,
            // or when complete_list still needs a full-list search.
            // If docs arrived on a normal query, force an answer turn.
            const allowMoreRetrievalTools =
              isRetrievalRound &&
              retrievalToolsEnabled &&
              shouldAllowAnotherRetrievalRound({
                completeListRequested,
                newlyFetchedCount: newlyFetchedDocs.length,
                retrievalIterations,
                remainingSourceBudget: retrievalToolContext?.remainingSourceBudget ?? 0,
              });

            if (allowMoreRetrievalTools && typeof nextModel.bindTools === "function") {
              nextModel = nextModel.bindTools(RETRIEVAL_TOOL_DEFINITIONS) as typeof nextModel;
            }

            const siteTemplate = await getFullTemplate(siteConfig?.siteId || "ananda-public");
            let systemPrompt: string;
            let humanPrompt = sanitizedQuestion;
            if (isRetrievalRound) {
              const activeFiltersSummary = appendQuoteRoleGuidance(
                buildActiveFiltersSummaryForGeneration(
                  retrievalActiveFilterPromptData,
                  (result.sourceDocuments?.length ?? 0) === 0,
                  { isDraftingQuery }
                ),
                quoteRole
              );
              const reinvoke = buildRetrievalReinvokeMessages({
                siteTemplate,
                contextDocs: result.sourceDocuments || [],
                chatHistory: pastMessages,
                question: sanitizedQuestion,
                activeFiltersSummary,
                allowMoreTools: allowMoreRetrievalTools,
              });
              systemPrompt = applyTestCacheBust(reinvoke.system, testTurn?.cacheBustPrefix);
              humanPrompt = reinvoke.human;
            } else if (isCachePromptLayoutEnabled()) {
              systemPrompt = applyTestCacheBust(
                stripVariablePromptPlaceholders(siteTemplate),
                testTurn?.cacheBustPrefix
              );
            } else {
              systemPrompt = applyTestCacheBust(siteTemplate, testTurn?.cacheBustPrefix);
            }

            const hadNativeToolCalls =
              Array.isArray(currentResponse?.tool_calls) && currentResponse.tool_calls.length > 0;
            const assistantToolCalls = hadNativeToolCalls
              ? currentResponse.tool_calls
              : pendingToolCalls.map((call) => ({
                  id: call.id,
                  name: call.name,
                  args: call.args,
                  type: "tool_call" as const,
                }));

            // Fresh answer stream after retrieval tools (first pass usually had tool_calls only).
            if (isRetrievalRound) {
              techniqueRefusalFilter.reset();
              fullResponse = "";
              tokensStreamed = 0;
              followUpVisibleReleased = false;
              firstTokenTime = null;
              firstByteTime = null;
              tokenBuffer = "";
            }

            if (timingMetrics) {
              timingMetrics.answerModelStart = Date.now();
            }
            markSpanStart(timingMetrics, "answerModelWait");

            const messages = applyArmFFinalReminder(
              [
                new SystemMessage(systemPrompt),
                new HumanMessage(humanPrompt),
                new AIMessage({
                  content:
                    hadNativeToolCalls && typeof currentResponse?.content === "string" ? currentResponse.content : "",
                  tool_calls: assistantToolCalls,
                }),
                ...allToolMessages,
              ],
              timingMetrics
            );

            // Buffer every retrieval follow-up stream so leaked tool text never hits the client.
            const bufferRetrievalFollowUp = isRetrievalRound;
            // Stream only when the flag is on and this follow-up has no tools bound.
            const enableFollowUpStream = streamFollowUp && isRetrievalRound && !allowMoreRetrievalTools;
            const followUpGate = enableFollowUpStream
              ? new FollowUpStreamGate(namesFromToolDefinitions([...geoTools, ...RETRIEVAL_TOOL_DEFINITIONS]))
              : null;

            let toolResponse: any = null;
            let bufferedAnswer = "";
            let followUpStreamFailedAfterRelease = false;
            try {
              toolResponse = await streamHedgedAnswer(
                nextModel as unknown as {
                  stream: (messages: unknown, options?: { signal?: AbortSignal }) => AsyncIterable<unknown>;
                },
                messages,
                timingMetrics,
                async (chunk) => {
                  const text = extractStreamedTextDelta(chunk);
                  if (!text) {
                    return;
                  }
                  if (bufferRetrievalFollowUp) {
                    bufferedAnswer += text;
                    if (followUpGate) {
                      const slice = followUpGate.push(text);
                      if (slice) {
                        emitVisibleAnswerToken(slice);
                      }
                    }
                    return;
                  }
                  emitVisibleAnswerToken(text);
                }
              );
            } catch (error) {
              if (!followUpGate?.hasReleased()) {
                throw error;
              }
              followUpStreamFailedAfterRelease = true;
              console.warn("⚠️ Follow-up stream error after prefix release. Keep the sent text.");
            }

            if (!toolResponse && !followUpStreamFailedAfterRelease) {
              toolResponse = await nextModel.invoke(messages);
              const fallbackText =
                typeof toolResponse?.content === "string"
                  ? toolResponse.content
                  : extractStreamedTextDelta(toolResponse);
              if (fallbackText) {
                if (bufferRetrievalFollowUp) {
                  if (!bufferedAnswer) {
                    bufferedAnswer = fallbackText;
                    if (followUpGate) {
                      const slice = followUpGate.push(fallbackText);
                      if (slice) {
                        emitVisibleAnswerToken(slice);
                      }
                    }
                  }
                } else if (!fullResponse) {
                  emitVisibleAnswerToken(fallbackText);
                }
              }
            }

            currentResponse = toolResponse;
            pendingToolCalls = extractGeoToolCalls(currentResponse);
            lastRetrievalFollowUpBuffer = bufferedAnswer;

            if (bufferRetrievalFollowUp) {
              const hasFurtherRetrievalCalls = pendingToolCalls.some((call) => isRetrievalToolName(call.name));
              if (followUpGate?.hasReleased() && hasFurtherRetrievalCalls) {
                const end = followUpGate.finish();
                if (end.emit) {
                  emitVisibleAnswerToken(end.emit);
                }
                if (end.leakStopped) {
                  emitVisibleAnswerToken(`\n\n${RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE}`);
                }
                pendingToolCalls = [];
                break;
              }
              if (hasFurtherRetrievalCalls && allowMoreRetrievalTools) {
                continue;
              }
              if (followUpGate) {
                const end = followUpGate.finish();
                if (end.emit) {
                  emitVisibleAnswerToken(end.emit);
                }
                if (end.leakStopped && followUpGate.hasReleased()) {
                  emitVisibleAnswerToken(`\n\n${RETRIEVAL_INCOMPLETE_AFTER_FETCH_USER_MESSAGE}`);
                }
                if (end.usedFullHoldEnd) {
                  const usableAnswer = stripLeadingRetrievalNarration(bufferedAnswer);
                  if (
                    hasFurtherRetrievalCalls ||
                    isIncompleteRetrievalAnswer(usableAnswer) ||
                    isForcedRetryAnswerTooThin(usableAnswer)
                  ) {
                    console.warn(
                      `⚠️ Discarding incomplete post-retrieval answer (${bufferedAnswer.length} chars). Forcing answer-only recovery.`
                    );
                    await forceRetrievalAnswerOnly(
                      hasFurtherRetrievalCalls
                        ? "answer-only turn still requested tools"
                        : "incomplete/leaked tool answer after expansion"
                    );
                    break;
                  }
                  // Do not emit here. emitGuardedRetrievalAnswer sends the finalized text once.
                }
              } else {
                const usableAnswer = stripLeadingRetrievalNarration(bufferedAnswer);
                if (
                  hasFurtherRetrievalCalls ||
                  isIncompleteRetrievalAnswer(usableAnswer) ||
                  isForcedRetryAnswerTooThin(usableAnswer)
                ) {
                  console.warn(
                    `⚠️ Discarding incomplete post-retrieval answer (${bufferedAnswer.length} chars). Forcing answer-only recovery.`
                  );
                  await forceRetrievalAnswerOnly(
                    hasFurtherRetrievalCalls
                      ? "answer-only turn still requested tools"
                      : "incomplete/leaked tool answer after expansion"
                  );
                  break;
                }
                if (usableAnswer) {
                  emitVisibleAnswerToken(usableAnswer);
                }
              }
            }

            console.log(`✅ Tool response received for iteration ${iteration}`);
          }

          // Safety net: empty answer or leaked tool JSON / search narration after retrieval rounds.
          const pendingFollowUp =
            streamFollowUp && !followUpVisibleReleased
              ? stripLeadingRetrievalNarration(lastRetrievalFollowUpBuffer || fullResponse)
              : fullResponse;
          if (
            retrievalIterations > 0 &&
            !retrievalAnswerForced &&
            (isIncompleteRetrievalAnswer(pendingFollowUp) || isForcedRetryAnswerTooThin(pendingFollowUp))
          ) {
            await forceRetrievalAnswerOnly(
              pendingFollowUp.trim() ? "loop ended with incomplete retrieval answer" : "loop ended with empty answer"
            );
          }

          emitGuardedRetrievalAnswer(
            streamFollowUp && !followUpVisibleReleased
              ? lastRetrievalFollowUpBuffer || fullResponse
              : fullResponse
          );

          result.answer = currentResponse;
          console.log(`✅ Tool execution loop completed after ${iteration} iterations`);
        });
        markSpanEnd(timingMetrics, "retrievalTool");
      }

      // Final answer message (first pass if no tools; post-tool / recovery turn otherwise).
      // Test turns already summed usage in streamHedgedAnswer; do not overwrite.
      if (!testTurn) {
        applyProviderUsageToTimingMetrics(timingMetrics, result.answer);
      }

      if (
        result.answer &&
        result.answer.content &&
        typeof result.answer.content === "string" &&
        result.answer.content.includes("I don't have any specific information")
      ) {
        const modelInfoForWarning = siteConfig?.modelName || modelName || "unknown"; // Get model name
        const warningMsg = `Warning: AI response from model ${modelInfoForWarning} indicates no relevant information was found for question: "${sanitizedQuestion.substring(0, 100)}..."`;
        console.warn(warningMsg);
      }

      const finalTiming: Partial<TimingMetrics> = {};
      const streamRate = computeStreamRate({
        completionTokens: Number(timingMetrics?.completionTokens) || 0,
        firstTokenTime: firstByteTime,
        lastTokenTime:
          typeof timingMetrics?.lastTokenTime === "number" ? timingMetrics.lastTokenTime : undefined,
        tokenChunkCount: Number(timingMetrics?.tokenChunkCount) || 0,
      });
      if (startTime) {
        finalTiming.totalTime = Date.now() - startTime;
        if (firstByteTime) {
          finalTiming.ttfb = firstByteTime - startTime;
          finalTiming.tokensPerSecond = streamRate.tokensPerSecond;
        }
      }
      finalTiming.totalTokens = Number(timingMetrics?.completionTokens) || 0;
      if (typeof timingMetrics?.firstTokenGenerated === "number") {
        finalTiming.firstTokenGenerated = timingMetrics.firstTokenGenerated;
      } else if (firstTokenTime) {
        finalTiming.firstTokenGenerated = firstTokenTime;
      }
      if (timingMetrics) {
        finalTiming.toolRounds = Number(timingMetrics.toolRounds) || 0;
        finalTiming.retrievalToolMs = Number(timingMetrics.retrievalToolMs) || 0;
      }

      // Flush leftover first-pass tokens only when no retrieval follow-up already replaced them.
      if (tokenBuffer.length > 0 && isIncompleteRetrievalAnswer(tokenBuffer) && fullResponse.trim()) {
        tokenBuffer = "";
      }
      if (tokenBuffer.length > 0) {
        // Check for marker one final time
        const trimmedBuffer = tokenBuffer.trimStart();
        if (trimmedBuffer.startsWith(NO_SOURCES_MARKER)) {
          _suppressSources = true;
          tokenBuffer = trimmedBuffer.slice(NO_SOURCES_MARKER.length).replace(/^\n+/, "");
          sendData({ sourceDocs: [], suppressSources: true });
          console.log("🔇 Sources suppressed - AI indicated answer came from system prompt only");
        }
        if (tokenBuffer.length > 0) {
          emitFirstPassVisible(tokenBuffer);
        }
        tokenBuffer = "";
        markerChecked = true;
      }
      finishFirstPassHold();

      flushTechniqueRefusalHoldback();

      // Drop pre-tool / mid-tool status sentences so they are not shown or saved.
      // If the leftover text is still only narration, replace it. Do not save it.
      // Stream mode: never replace after a follow-up token was sent (Z2).
      const skipFollowUpReplace = streamFollowUp && followUpVisibleReleased;
      if (!skipFollowUpReplace) {
        const cleanedAnswer = stripLeadingRetrievalNarration(fullResponse);
        const strippedThenThin = isStrippedRemainderTooThin(fullResponse, cleanedAnswer);
        if (cleanedAnswer !== fullResponse && cleanedAnswer.trim()) {
          const finalized = finalizeRetrievalUserAnswer({
            answerText: fullResponse,
            afterRetrievalAttempt:
              retrievalRoundHappened &&
              (isIncompleteRetrievalAnswer(cleanedAnswer) || strippedThenThin),
            fetchedAdditionalSources: retrievalRoundHappened,
          });
          replaceVisibleAnswer(finalized.text, { status: "retrieving_more_sources" });
        } else if (
          retrievalToolsEnabled &&
          retrievalRoundHappened &&
          isIncompleteRetrievalAnswer(fullResponse)
        ) {
          const finalized = finalizeRetrievalUserAnswer({
            answerText: fullResponse,
            afterRetrievalAttempt: true,
            fetchedAdditionalSources: true,
          });
          if (finalized.usedFallback) {
            sendData({ status: "retrieving_more_sources" });
            replaceVisibleAnswer(finalized.text);
          }
        }

        const withoutQuotedTitles = stripQuotedTitlesFromAttributionLines(fullResponse);
        if (withoutQuotedTitles !== fullResponse) {
          replaceVisibleAnswer(withoutQuotedTitles, { status: "retrieving_more_sources" });
        }
      }

      // Use the streamed fullResponse as the authoritative answer since it's what was sent to the frontend
      // result.sourceDocuments are the correctly filtered documents from makeChain.
      // result.question is the restated question from the chain
      // Do not fall back to first-pass tool narration after a retrieval attempt.
      const fallbackAnswerContent =
        result.answer && typeof result.answer.content === "string"
          ? stripLeadingRetrievalNarration(result.answer.content)
          : "";
      if (!fullResponse.trim() && fallbackAnswerContent && !isIncompleteRetrievalAnswer(fallbackAnswerContent)) {
        fullResponse = techniqueRefusalFilter.consumeComplete(fallbackAnswerContent);
        tokensStreamed = fullResponse.length;
      } else {
        fullResponse = techniqueRefusalFilter.consumeComplete(fullResponse);
      }

      const restatedQuestion = typeof result.question === "string" ? result.question : "";
      const rephrased =
        restatedQuestion.trim().length > 0 &&
        restatedQuestion.trim() !== sanitizedQuestion.trim();
      if (timingMetrics) {
        timingMetrics.rephrased = rephrased;
      }

      const doneEvent: StreamingResponseData = { done: true, timing: finalTiming };
      if (testTurn) {
        const usageBag = (timingMetrics || {}) as TestUsageBag;
        const retrievalToolCallCount = Array.isArray(timingMetrics?.retrievalToolCalls)
          ? timingMetrics.retrievalToolCalls.length
          : 0;
        const start = Number(timingMetrics?.startTime) || 0;
        const pineconeDone = Number(timingMetrics?.pineconeSetupComplete) || 0;
        const vectorDone = Number(timingMetrics?.vectorStoreSetupComplete) || 0;
        const chainStart = Number(timingMetrics?.chainExecutionStart) || 0;
        const firstToken = Number(timingMetrics?.firstTokenGenerated) || Number(firstTokenTime) || 0;
        const firstByte = Number(timingMetrics?.firstByteTime) || Number(firstByteTime) || 0;
        doneEvent.testSources = toTestSources(result.sourceDocuments);
        doneEvent.testMetrics = buildTestMetricsPayload({
          turn: testTurn,
          timings: {
            ttfb: Number(finalTiming.ttfb) || 0,
            answerModelWaitMs: Number(timingMetrics?.answerModelWaitMs) || 0,
            totalSessionTime: Number(finalTiming.totalTime) || 0,
            pineconeSetup: pineconeDone && start ? pineconeDone - start : 0,
            vectorStoreSetup: vectorDone && pineconeDone ? vectorDone - pineconeDone : 0,
            chainExecution: chainStart && vectorDone ? chainStart - vectorDone : 0,
            llmThinkTime: firstToken && chainStart ? firstToken - chainStart : 0,
            tokenDelivery: firstByte && firstToken ? Math.max(0, firstByte - firstToken) : 0,
            answerStreaming: 0,
            retrievalMs: Number(timingMetrics?.retrievalMs) || 0,
            retrievalToolMs: Number(timingMetrics?.retrievalToolMs) || 0,
            geoIntentMs: Number(timingMetrics?.geoIntentMs) || 0,
            promptLoadMs: Number(timingMetrics?.promptLoadMs) || 0,
            rephraseMs: Number(timingMetrics?.rephraseMs) || 0,
            suggestionsGeneration: 0,
            documentSave: 0,
            toolRounds: Number(timingMetrics?.toolRounds) || 0,
          },
          retrievalToolCallCount,
          usage: {
            promptTokens: Number(usageBag.promptTokens) || 0,
            cachedTokens: Number(usageBag.cachedTokens) || 0,
            completionTokens: Number(usageBag.completionTokens) || 0,
            reasoningTokens: Number(usageBag.reasoningTokens) || 0,
            returnedModel: usageBag.returnedModel ?? null,
            returnedServiceTier: usageBag.returnedServiceTier ?? null,
            costUsd: usageBag.costUsd ?? null,
            calls: usageBag.testCalls || [],
            finalReminderApplied: usageBag.finalReminderApplied === true,
            finalReminderCalls: Number(usageBag.finalReminderCalls) || 0,
            routedModel: (usageBag.routedModel as string | undefined) || testTurn.model,
            guardRoute: usageBag.guardRoute as TestUsageBag["guardRoute"],
            guardStatus: usageBag.guardStatus,
            classifierMs: Number(usageBag.classifierMs) || 0,
            guardWaitMs: Number(usageBag.guardWaitMs) || 0,
          },
          hedgeFired: timingMetrics?.hedgeFired === true,
          hedgeWinner: timingMetrics?.hedgeWinner === "hedge" ? "hedge" : "primary",
          rephrased,
        });
        if (timingMetrics) {
          timingMetrics.testMetrics = doneEvent.testMetrics;
        }
      }
      sendData(doneEvent);

      // Location queries and technique refusals skip Go deeper/broader/daily-life pills.
      let suggestionsPromise: Promise<TypedSuggestion[]> = Promise.resolve([]);
      const techniqueRefusalSignal = { isTechniqueRefusal: techniqueRefusalFilter.isTechniqueRefusal() };
      if (!isLocationQuery && !techniqueRefusalSignal.isTechniqueRefusal) {
        if (timingMetrics) {
          timingMetrics.suggestionsGenerationStart = Date.now();
        }

        suggestionsPromise = generateFollowUpSuggestions(
          sanitizedQuestion,
          fullResponse,
          history,
          result.sourceDocuments,
          siteConfig?.siteId,
          siteConfig?.enableApplySuggestions ?? false
        )
          .catch((error) => {
            console.error("Suggestion generation failed:", error);
            return [];
          })
          .finally(() => {
            if (timingMetrics) {
              timingMetrics.suggestionsGenerationComplete = Date.now();
            }
          });
      }

      return {
        fullResponse,
        finalDocs: result.sourceDocuments,
        restatedQuestion: result.question,
        suggestionsPromise,
        model: answerModelUsed,
        temperature: temperature, // Return the temperature used
        isLocationQuery,
      };
      },
    }));
  } catch (error) {
    if (tokensStreamed > 0) {
      console.error("Operation failed after streaming began. Cannot retry without corrupting response.");
      sendData({ error: "The response stalled before finishing. Please try again." });
    }
    throw attachLlmCallModel(error, answerModelUsed);
  }
}
