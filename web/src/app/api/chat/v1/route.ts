/**
 * This file implements a custom chat route for handling streaming responses on Vercel production.
 *
 * Core functionality:
 * - Implements server-sent events (SSE) for real-time streaming
 * - Manages rate limiting per user/IP
 * - Validates and sanitizes all inputs
 * - Integrates with Pinecone for vector search
 * - Supports filtering by media type and collection
 * - Optional response persistence to Firestore
 *
 * Request flow:
 * 1. Input validation and sanitization
 * 2. Rate limit checking
 * 3. Pinecone setup with filters (media type, collection, library)
 * 4. Vector store and retriever initialization
 * 5. LLM chain execution with streaming
 * 6. Optional response saving to Firestore
 *
 * Error handling:
 * - Handles Pinecone connection issues
 * - Manages OpenAI rate limits and quotas
 * - Validates JSON structure and input lengths
 * - Provides detailed error messages for debugging
 *
 * Security features:
 * - JWT authentication for secure API access
 * - XSS prevention through input sanitization
 * - Rate limiting per IP
 * - Input length restrictions
 * - Collection access validation
 *
 * Performance considerations:
 * - Uses streaming to reduce time-to-first-token
 * - Concurrent document retrieval and response generation
 * - Efficient filter application at the vector store level
 */

// Custom route required for Vercel production streaming support
// See: https://vercel.com/docs/functions/streaming/quickstart
//
// TODO: wrap this in apiMiddleware
//
import { NextRequest, NextResponse } from "next/server";
import { scheduleAfterResponse } from "@/utils/server/afterResponse";
import { canEmitModelOutput, type ChatSecurityStep } from "@/utils/server/chatSecurityGate";
import { resolveSitePromptCacheKey } from "@/utils/server/sitePromptCacheKey";
import { Document } from "@langchain/core/documents";
import { OpenAIEmbeddings } from "@langchain/openai";
import { PineconeStore } from "@langchain/pinecone";
import { MASTER_SWAMI_AUTHORS } from "@/utils/server/authorConstants";
import { setupAndExecuteLanguageModelChain } from "@/utils/server/makechain";
import { getCachedPineconeIndex } from "@/utils/server/pinecone-client";

import { getPineconeIndexName } from "@/utils/server/pinecone-config";
import * as fbadmin from "firebase-admin";
import { db } from "@/services/firebase";
import { getAnswersCollectionName } from "@/utils/server/firestoreUtils";
import { Index, RecordMetadata } from "@pinecone-database/pinecone";
import { BaseCallbackHandler } from "@langchain/core/callbacks/base";
import { loadSiteConfigSync } from "@/utils/server/loadSiteConfig";
import { isE2eMockChatEnabled, streamE2eMockChat } from "@/utils/server/e2eMockChat";
import { genericRateLimiter } from "@/utils/server/genericRateLimiter";
import { validateAndSanitizeQuestion, sanitizeChatHistory, sanitizeForLogging } from "@/utils/server/inputSanitization";
import {
  CHATBOT_UNAVAILABLE_USER_MESSAGE,
  classifyLlmProviderChatFailure,
  getSafeErrorMessage,
  sanitizeErrorForLogging,
} from "@/utils/server/errorSanitization";
import { readLlmCallModel } from "@/utils/server/llmApiKeyIdentity";
import { SiteConfig } from "@/types/siteConfig";
import { StreamingResponseData } from "@/types/StreamingResponseData";
import { getClientIp } from "@/utils/server/ipUtils";
import { resolveQueryRateLimitMax } from "@/utils/server/queryRateLimit";
import {
  attachAnonymousVisitorIdentity,
  collectUuidCookieValuesFromAppRequest,
  resolveAnonymousVisitorIdentity,
  resolvePersistUuidForRequest,
} from "@/utils/server/uuidUtils";
import { withAppRouterJwtAuth } from "@/utils/server/appRouterJwtUtils";
import type { JwtPayload } from "@/utils/server/jwtUtils";
import { ChatMessage } from "@/utils/shared/chatHistory";
import * as corsMiddleware from "@/utils/server/corsMiddleware";
import { determineActiveMediaTypes } from "@/utils/determineActiveMediaTypes";
import { firestoreSet, firestoreAdd } from "@/utils/server/firestoreRetryUtils";
import { sendOpsAlert } from "@/utils/server/emailOps";
import { analyzeFirestoreError, notifyOpsOfIndexError } from "@/utils/server/firestoreIndexErrorHandler";
import { isNetworkError, analyzeNetworkError } from "@/utils/server/networkErrorUtils";
import { v4 as uuidv4 } from "uuid";
import { generateTitle } from "@/utils/server/titleGeneration";
import { firestoreUpdate } from "@/utils/server/firestoreRetryUtils";
import { updateUserActivity } from "@/utils/server/userActivityUtils";
import { ModelPerformanceRecordContext, ModelPerformanceTracker } from "@/utils/server/modelPerformanceUtils";
import type { RetrievalToolCallLog } from "@/utils/server/retrievalToolCallLog";
import { buildTtfbMetricsPayload, logTtfbMetrics, resolveTtfbExperiment } from "@/utils/server/ttfbMetrics";
import { RequestSpanRecorder } from "@/utils/server/requestSpanRecorder";
import { computeStreamRate } from "@/utils/server/streamRate";
import { hashQuestion } from "@/utils/server/questionHash";
import { isValidMetricsJoinId, resolveRequestId } from "@/utils/server/vercelRequestId";
import {
  getTitleScopeFilterConflict,
  resolveTitleScopeSelection,
  TitleCatalogDataError,
  TitleScopeResolutionError,
} from "@/utils/server/titleCatalog";
import { buildTitleScopeForPersistence } from "@/utils/server/titleScopePersistence";
import { TitleScopeSelection } from "@/types/titleScope";
import { TypedSuggestion } from "@/types/Suggestion";
import { buildPineconeAccessFilterClauses, resolveEffectiveAccessLevelForEmail } from "@/utils/server/accessLevelUtils";
import { applyLibraryAccessGate } from "@/utils/server/libraryAccess";
import {
  acquireChatRequestLock,
  isValidClientRequestId,
  releaseChatRequestLock,
} from "@/utils/server/chatRequestIdempotency";
import {
  buildTestExperimentTag,
  isPreviewTestEnv,
  resolvePreviewTestArmRateLimitBucket,
  resolveTestArmFromBody,
  type TestMetricsPayload,
  type TestTurnRuntime,
} from "@/utils/server/testModelArms";

export const runtime = "nodejs";
export const maxDuration = 240;

// Add OPTIONS handler for CORS preflight requests
export const OPTIONS = async (req: NextRequest) => {
  const siteConfig = loadSiteConfigSync();

  if (!siteConfig) {
    return NextResponse.json({ error: "Failed to load site configuration" }, { status: 500 });
  }

  // Create a response with proper CORS headers for preflight request
  const response = new NextResponse(null, { status: 204 });

  // Use the centralized CORS handler to add headers consistently
  return corsMiddleware.addCorsHeaders(response, req, siteConfig);
};

interface MediaTypes {
  text?: boolean;
  image?: boolean;
  video?: boolean;
  audio?: boolean;
  [key: string]: boolean | undefined;
}

// Add timing interface
interface TimingMetrics {
  startTime: number;
  pineconeSetupComplete?: number;
  vectorStoreSetupComplete?: number;
  chainExecutionStart?: number;
  firstTokenGenerated?: number;
  firstByteTime?: number;
  answerStreamingComplete?: number;
  suggestionsGenerationStart?: number;
  suggestionsGenerationComplete?: number;
  documentSaveStart?: number;
  documentSaveComplete?: number;
  totalTokens?: number;
  tokensPerSecond?: number;
  totalTime?: number;
  geoIntentMs?: number;
  promptLoadMs?: number;
  rephraseMs?: number;
  retrievalMs?: number;
  answerModelWaitMs?: number;
  answerModelStart?: number;
  toolRounds?: number;
  retrievalToolMs?: number;
  retrievalToolCalls?: RetrievalToolCallLog[];
  firstRetrievalSourceIds?: string[];
  firstRetrievalSourceCount?: number;
  systemPromptTokens?: number;
  contextTokens?: number;
  historyTokens?: number;
  promptTokens?: number;
  cachedTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
  lastTokenTime?: number;
  tokenChunkCount?: number;
  isBlobTurn?: boolean;
  totalCharacters?: number;
  hedgeFired?: boolean;
  hedgeWinner?: "primary" | "hedge";
  spanRecorder?: RequestSpanRecorder;
  testMetrics?: TestMetricsPayload;
}

interface ChatRequestBody {
  question: string;
  history?: ChatMessage[];
  collection?: string;
  temporarySession?: boolean;
  mediaTypes?: Partial<MediaTypes>;
  selectedLibraries?: string[]; // selected content libraries to search
  titleScope?: TitleScopeSelection;
  /** Ignored. Old clients still send this. The server uses defaultNumSources. */
  sourceCount?: number;
  siteId?: string;
  uuid: string; // required client UUID (persisted regardless of auth)
  convId?: string; // conversation ID for follow-up messages
  clientRequestId?: string; // optional idempotency key for retried POST requests
  metricsId?: string; // chat-page join id for [TTFB_METRICS]; does not turn on the request lock
  streamFollowUp?: boolean; // optional; a non-boolean value is ignored
  filterExplicitness?: {
    collection?: boolean;
    libraries?: boolean;
    mediaTypes?: boolean;
  };
  /** Preview-only harness arm. Ignored unless VERCEL_ENV === "preview". */
  testArm?: string;
  testRunId?: string;
}

// Define a minimal type that matches PineconeStore.fromExistingIndex expectations
type PineconeStoreOptions = {
  pineconeIndex: Index<RecordMetadata>;
  textKey: string;
  // We omit filter since we're handling it at runtime
};

// Define a custom type for our filter structure
type PineconeFilter = {
  $and: Array<{
    [key: string]: { $in: string[] } | { $nin: string[] } | any; // Allow more operators like $nin and make it more flexible
  }>;
};

// Helper function to determine active media types based on input and config
// Export for testing

async function validateAndPreprocessInput(
  req: NextRequest,
  siteConfig: SiteConfig
): Promise<
  | {
      sanitizedInput: ChatRequestBody;
      displayQuestion: string;
    }
  | NextResponse
> {
  // Parse and validate request body
  let requestBody: ChatRequestBody;
  try {
    requestBody = await req.json();
  } catch (_error) {
    const response = NextResponse.json({ error: "Invalid JSON in request body" }, { status: 400 });
    return corsMiddleware.addCorsHeaders(response, req, siteConfig);
  }

  const { collection, question } = requestBody;

  // Validate collection first - it's expected by tests
  if (typeof collection !== "string") {
    const response = NextResponse.json({ error: "Collection must be a string value" }, { status: 400 });
    return corsMiddleware.addCorsHeaders(response, req, siteConfig);
  }

  // Only validate collection against available options if there are multiple collections configured
  if (
    siteConfig.collectionConfig &&
    Object.keys(siteConfig.collectionConfig).length > 1 &&
    !Object.keys(siteConfig.collectionConfig).includes(collection)
  ) {
    const availableCollections = Object.keys(siteConfig.collectionConfig).join(", ");
    const response = NextResponse.json(
      {
        error: `Invalid collection provided. Available collections: ${availableCollections}`,
      },
      { status: 400 }
    );
    return corsMiddleware.addCorsHeaders(response, req, siteConfig);
  }

  // Split the question: display keeps punctuation; model path strips injection characters.
  let modelQuestion: string;
  let displayQuestion: string;
  try {
    const sanitizedQuestion = validateAndSanitizeQuestion(question, 4000);
    modelQuestion = sanitizedQuestion.model;
    displayQuestion = sanitizedQuestion.display;
  } catch (error: any) {
    const errorMessage = error.message || "Invalid question format";
    const response = NextResponse.json({ error: `Invalid question: ${errorMessage}` }, { status: 400 });
    return corsMiddleware.addCorsHeaders(response, req, siteConfig);
  }

  // Require a valid v4 UUID when the client sends one.
  // No-login sites may omit it. The signed cookie or visitor token supplies the id.
  const rawUuid = typeof requestBody.uuid === "string" ? requestBody.uuid.trim() : "";
  const uuidV4Regex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (rawUuid && !uuidV4Regex.test(rawUuid)) {
    const response = NextResponse.json({ error: "UUID is required and must be a valid v4 UUID" }, { status: 400 });
    return corsMiddleware.addCorsHeaders(response, req, siteConfig);
  }
  if (!rawUuid && siteConfig.requireLogin === true) {
    const response = NextResponse.json({ error: "UUID is required and must be a valid v4 UUID" }, { status: 400 });
    return corsMiddleware.addCorsHeaders(response, req, siteConfig);
  }
  const sanitizedUuid = rawUuid;

  const rawClientRequestId =
    typeof requestBody.clientRequestId === "string" ? requestBody.clientRequestId.trim() : undefined;
  if (rawClientRequestId && !isValidClientRequestId(rawClientRequestId)) {
    const response = NextResponse.json(
      { error: "clientRequestId must be a valid v4 UUID when provided" },
      { status: 400 }
    );
    return corsMiddleware.addCorsHeaders(response, req, siteConfig);
  }
  const sanitizedClientRequestId = rawClientRequestId;

  const rawMetricsId = typeof requestBody.metricsId === "string" ? requestBody.metricsId : undefined;
  if (rawMetricsId !== undefined && !isValidMetricsJoinId(rawMetricsId)) {
    const response = NextResponse.json({ error: "metricsId is invalid" }, { status: 400 });
    return corsMiddleware.addCorsHeaders(response, req, siteConfig);
  }
  const sanitizedMetricsId = rawMetricsId;
  const streamFollowUp =
    typeof requestBody.streamFollowUp === "boolean" ? requestBody.streamFollowUp : undefined;

  const titleScope: unknown = requestBody.titleScope;
  if (titleScope !== undefined && titleScope !== null) {
    if (!siteConfig.enableTitleScopeSelection) {
      const response = NextResponse.json({ error: "Title scope filtering is not enabled for this site" }, { status: 400 });
      return corsMiddleware.addCorsHeaders(response, req, siteConfig);
    }

    if (typeof titleScope !== "object" || Array.isArray(titleScope)) {
      const response = NextResponse.json({ error: "titleScope must be an object" }, { status: 400 });
      return corsMiddleware.addCorsHeaders(response, req, siteConfig);
    }
    const titleScopeObject = titleScope as Record<string, unknown>;

    const canonicalPrefix =
      typeof titleScopeObject.canonicalPrefix === "string" ? titleScopeObject.canonicalPrefix.trim() : undefined;
    const displayTitle =
      typeof titleScopeObject.displayTitle === "string" ? titleScopeObject.displayTitle.trim() : undefined;
    const userInput = typeof titleScopeObject.userInput === "string" ? titleScopeObject.userInput.trim() : undefined;

    if (canonicalPrefix && canonicalPrefix.length > 500) {
      const response = NextResponse.json({ error: "titleScope.canonicalPrefix is too long" }, { status: 400 });
      return corsMiddleware.addCorsHeaders(response, req, siteConfig);
    }

    if (displayTitle && displayTitle.length > 500) {
      const response = NextResponse.json({ error: "titleScope.displayTitle is too long" }, { status: 400 });
      return corsMiddleware.addCorsHeaders(response, req, siteConfig);
    }

    if (userInput && userInput.length > 200) {
      const response = NextResponse.json({ error: "titleScope.userInput is too long" }, { status: 400 });
      return corsMiddleware.addCorsHeaders(response, req, siteConfig);
    }

    requestBody.titleScope = {
      canonicalPrefix,
      displayTitle,
      userInput,
    };
  }

  let sanitizedHistory: ChatMessage[] | undefined;
  try {
    sanitizedHistory = sanitizeChatHistory(requestBody.history);
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : "Invalid history format";
    const response = NextResponse.json({ error: `Invalid history: ${errorMessage}` }, { status: 400 });
    return corsMiddleware.addCorsHeaders(response, req, siteConfig);
  }

  const rawFilterExplicitness = requestBody.filterExplicitness;
  let filterExplicitness: ChatRequestBody["filterExplicitness"];
  if (rawFilterExplicitness !== undefined) {
    if (typeof rawFilterExplicitness !== "object" || rawFilterExplicitness === null || Array.isArray(rawFilterExplicitness)) {
      const response = NextResponse.json({ error: "filterExplicitness must be an object" }, { status: 400 });
      return corsMiddleware.addCorsHeaders(response, req, siteConfig);
    }
    filterExplicitness = {
      collection: typeof rawFilterExplicitness.collection === "boolean" ? rawFilterExplicitness.collection : undefined,
      libraries: typeof rawFilterExplicitness.libraries === "boolean" ? rawFilterExplicitness.libraries : undefined,
      mediaTypes: typeof rawFilterExplicitness.mediaTypes === "boolean" ? rawFilterExplicitness.mediaTypes : undefined,
    };
  }

  return {
    sanitizedInput: {
      ...requestBody,
      question: modelQuestion,
      history: sanitizedHistory,
      uuid: sanitizedUuid,
      clientRequestId: sanitizedClientRequestId,
      metricsId: sanitizedMetricsId,
      streamFollowUp,
      filterExplicitness,
    },
    displayQuestion,
  };
}

async function applyRateLimiting(req: NextRequest, siteConfig: SiteConfig): Promise<NextResponse | null> {
  // Auth already ran. Preview + valid testArm uses a separate Firestore doc
  // (`query-test-arms-r4`) so the shared production `query` counter is untouched.
  // Same get+set/update round trip; only the document id and max change.
  const testArmBucket = await resolvePreviewTestArmRateLimitBucket(req);
  const isAllowed = await genericRateLimiter(
    req,
    null,
    {
      windowMs: 24 * 60 * 60 * 1000, // 24 hours
      max: testArmBucket?.max ?? resolveQueryRateLimitMax(siteConfig.queriesPerUserPerDay),
      name: testArmBucket?.name ?? "query",
    },
    getClientIp(req)
  );

  if (!isAllowed) {
    const response = NextResponse.json(
      { error: "Daily query limit reached. Please try again tomorrow." },
      { status: 429 }
    );
    return corsMiddleware.addCorsHeaders(response, req, siteConfig);
  }

  return null; // Rate limiting passed
}

async function setupPineconeAndFilter(
  collection: string,
  mediaTypes: Partial<MediaTypes> | undefined,
  siteConfig: SiteConfig,
  effectiveAccessLevel: number,
  exactTitles?: string[]
): Promise<{ index: Index<RecordMetadata>; filter: PineconeFilter }> {
  // Use cached Pinecone index instead of creating a new one each time
  const indexName = getPineconeIndexName() || "";
  const index = (await getCachedPineconeIndex(indexName)) as Index<RecordMetadata>;

  // Determine active types using the helper function
  const activeTypes = determineActiveMediaTypes(mediaTypes, siteConfig.enabledMediaTypes);

  // Create a cleaner filter structure - initialize with empty $and array
  const filter: PineconeFilter = {
    $and: [],
  };

  // Add media type filter
  filter.$and.push({ type: { $in: activeTypes } });

  filter.$and.push(...buildPineconeAccessFilterClauses(effectiveAccessLevel, siteConfig));

  // Apply collection-specific filters only if the collection exists in siteConfig
  if (siteConfig.collectionConfig && siteConfig.collectionConfig[collection]) {
    // Auto mode resolves author scope per query in makechain; do not hard-filter here.
    if (collection === "master_swami") {
      filter.$and.push({
        author: { $in: [...MASTER_SWAMI_AUTHORS] },
      });
    }
  }

  if (exactTitles && exactTitles.length > 0) {
    filter.$and.push({
      title: exactTitles.length === 1 ? { $eq: exactTitles[0] } : { $in: exactTitles },
    });
  }

  // If you need to pass filter to makeChain in the future, you might need to add library filters here
  // But don't add redundant library filters if makeChain is already handling it

  return { index, filter };
}

async function setupVectorStoreAndRetriever(
  index: Index<RecordMetadata>,
  filter: PineconeFilter | undefined,
  sendData: (data: StreamingResponseData) => void,
  requestedSourceCount: number = 4 // Final number of sources needed
): Promise<{
  vectorStore: PineconeStore;
  retriever: ReturnType<PineconeStore["asRetriever"]>;
  documentPromise: Promise<Document[]>;
  resolveWithDocuments: (docs: Document[]) => void;
}> {
  // Create the promise and resolver
  let resolveWithDocuments!: (docs: Document[]) => void;
  const documentPromise = new Promise<Document[]>((resolve) => {
    resolveWithDocuments = resolve;
  });

  const vectorStoreOptions: PineconeStoreOptions = {
    pineconeIndex: index,
    textKey: "text",
  };

  const vectorStore = await PineconeStore.fromExistingIndex(
    new OpenAIEmbeddings({
      model:
        process.env.OPENAI_EMBEDDINGS_MODEL ||
        (() => {
          console.warn("OPENAI_EMBEDDINGS_MODEL not set, using default text-embedding-ada-002");
          return "text-embedding-ada-002";
        })(),
    }),
    vectorStoreOptions
  );

  // Use the vector store as-is without debug logging

  // Configure retriever to fetch the expanded number of documents
  const retriever = vectorStore.asRetriever({
    callbacks: [
      {
        handleRetrieverError(error) {
          console.error("Retriever error:", error);
          resolveWithDocuments([]); // Resolve with empty array on error
        },
        handleRetrieverEnd(docs: Document[]) {
          // Now, simply resolve the promise with the expanded list of documents.
          resolveWithDocuments(docs); // Resolve with the full list retrieved
        },
      } as Partial<BaseCallbackHandler>,
    ],
    k: requestedSourceCount,
    filter,
  });

  return { vectorStore, retriever, documentPromise, resolveWithDocuments };
}

// Updated function to handle both creation (if docId is missing) and update
async function saveOrUpdateDocument(
  docId: string | undefined | null, // Make docId optional
  displayQuestion: string,
  fullResponse: string,
  finalDocuments: Document[], // Use the final documents
  collection: string,
  mediaTypes: MediaTypes | undefined,
  selectedLibraries: string[] | undefined,
  sourceCount: number,
  titleScope: TitleScopeSelection | undefined,
  history: ChatMessage[],
  clientIP: string,
  restatedQuestion: string,
  uuid?: string | undefined,
  convId?: string | undefined, // Accept convId from frontend
  suggestions?: TypedSuggestion[], // Accept typed suggestions for saving
  model?: string | undefined, // Model used for this response
  temperature?: number | undefined, // Temperature used for this response
  isLocationQuery?: boolean // Geo-awareness path
): Promise<string | null> {
  if (!db) {
    return null;
  }

  // Use provided convId or generate new one for first message
  const finalConvId = convId || uuidv4();

  // Save the display question. It already passed XSS checks and keeps user punctuation.

  // Sanitize suggestions: remove undefined values (Firestore doesn't accept undefined)
  const sanitizedSuggestions = suggestions ? sanitizeSuggestionsForFirestore(suggestions) : [];

  const dataToSave: Record<string, any> = {
    question: displayQuestion,
    answer: fullResponse,
    collection: collection,
    mediaTypes: mediaTypes || null,
    selectedLibraries: selectedLibraries || [],
    sourceCount,
    sources: JSON.stringify(finalDocuments), // Save the correct final documents

    history: history,
    ip: clientIP,
    timestamp: fbadmin.firestore.FieldValue.serverTimestamp(), // Update timestamp on save/update
    relatedQuestionsV2: [], // Reset or handle related questions as needed
    restatedQuestion: restatedQuestion,
    uuid: uuid || null, // legacy DB rows may be null; new writes always provide uuid
    convId: finalConvId, // Add conversation ID for grouping
    suggestions: sanitizedSuggestions, // Save follow-up suggestions (typed, with undefined values removed)
  };
  const sanitizedTitleScope =
    titleScope && (titleScope.canonicalPrefix || titleScope.displayTitle || titleScope.userInput)
      ? {
          ...(titleScope.canonicalPrefix ? { canonicalPrefix: titleScope.canonicalPrefix } : {}),
          ...(titleScope.displayTitle ? { displayTitle: titleScope.displayTitle } : {}),
          ...(titleScope.userInput ? { userInput: titleScope.userInput } : {}),
        }
      : null;
  dataToSave.titleScope = sanitizedTitleScope;

  // Add model and temperature if provided
  if (model !== undefined) {
    dataToSave.model = model;
  }
  if (temperature !== undefined) {
    dataToSave.temperature = temperature;
  }
  if (isLocationQuery) {
    dataToSave.isLocationQuery = true;
  }

  try {
    const answerRef = db.collection(getAnswersCollectionName());
    if (docId) {
      // Update existing document
      try {
        await firestoreSet(
          answerRef.doc(docId),
          dataToSave,
          { merge: true },
          "chat document update",
          `docId: ${docId}, question: ${sanitizeForLogging(displayQuestion, 50)}`
        );
        return docId;
      } catch (_updateError) {
        // Fall through to creation as a fallback
        docId = null; // Force creation path below
      }
    }

    if (!docId) {
      // Create new document if docId was not provided or creation failed initially
      try {
        const newDocRef = await firestoreAdd(
          answerRef,
          dataToSave,
          "chat document creation",
          `question: ${sanitizeForLogging(displayQuestion, 50)}`
        );
        return newDocRef.id;
      } catch (_createError) {
        return null;
      }
    }

    // This should never be reached, but just in case
    return docId || null;
  } catch (_error) {
    return null;
  }
}

function sanitizeSuggestionsForFirestore(suggestions: TypedSuggestion[]): Record<string, unknown>[] {
  return suggestions.map((s) => {
    const sanitized: Record<string, unknown> = {
      id: s.id,
      text: s.text,
      type: s.type,
    };
    if (s.sourceDocId !== undefined) {
      sanitized.sourceDocId = s.sourceDocId;
    }
    if (s.score !== undefined) {
      sanitized.score = s.score;
    }
    return sanitized;
  });
}

async function patchDocumentSuggestions(docId: string, suggestions: TypedSuggestion[]): Promise<void> {
  if (!db || suggestions.length === 0) {
    return;
  }

  await firestoreUpdate(
    db.collection(getAnswersCollectionName()).doc(docId),
    { suggestions: sanitizeSuggestionsForFirestore(suggestions) },
    "suggestion patch after parallel generation",
    `docId: ${docId}`
  );
}

// Function for handling errors and sending appropriate error messages
function handleError(error: unknown, sendData: (data: StreamingResponseData) => void, modelName?: string) {
  if (!(error instanceof Error)) {
    sendData({ error: "An unknown error occurred" });
    return;
  }

  if (error.name === "PineconeNotFoundError") {
    sendData({
      error: "The specified Pinecone index does not exist. Please notify your administrator.",
    });
    return;
  }

  if (error.message.includes("Pinecone") || error.name.includes("Pinecone")) {
    // Keep infrastructure details out of the chat UI even in development.
    sendData({
      error: CHATBOT_UNAVAILABLE_USER_MESSAGE,
    });

    const sanitizedError = sanitizeErrorForLogging(error);
    console.error("Pinecone vector database connection failed during chat request processing.", {
      error: sanitizedError.message,
      name: sanitizedError.name,
      code: sanitizedError.code,
      type: sanitizedError.type,
      errorType: "pinecone_connection_failure",
      apiEndpoint: "/api/chat/v1",
      timestamp: new Date().toISOString(),
    });

    sendOpsAlert(
      `CRITICAL: Pinecone Vector Database Connection Failure`,
      `Pinecone vector database connection failed during chat request processing.

This prevents the system from:
- Retrieving relevant documents for user queries
- Performing semantic search operations
- Accessing the knowledge base
- Generating contextual responses

IMMEDIATE ACTION REQUIRED:
1. Check Pinecone service status and connectivity
2. Verify API keys and environment configuration
3. Check network connectivity to Pinecone endpoints

Error details: ${error.message}`,
      {
        error,
        context: {
          errorType: "pinecone_connection_failure",
          timestamp: new Date().toISOString(),
          apiEndpoint: "/api/chat/v1",
        },
      }
    ).catch((emailError) => {
      console.error("Failed to send Pinecone ops alert:", emailError);
    });
    return;
  }

  const llmFailure = classifyLlmProviderChatFailure(error, readLlmCallModel(error) ?? modelName);
  if (llmFailure) {
    sendData({
      error: llmFailure.userMessage,
      ...(llmFailure.kind === "capacity" ? { type: "llm_capacity" } : {}),
      ...(llmFailure.kind === "quota" ? { type: "llm_quota" } : {}),
    });

    const sanitizedError = sanitizeErrorForLogging(error);
    console.error("LLM provider failure during chat request processing.", {
      error: sanitizedError.message,
      name: sanitizedError.name,
      code: sanitizedError.code,
      type: sanitizedError.type,
      provider: llmFailure.provider,
      apiKeyEnv: llmFailure.apiKeyEnv,
      apiKeySuffix: llmFailure.apiKeySuffix,
      errorType: llmFailure.errorType,
      apiEndpoint: "/api/chat/v1",
      timestamp: new Date().toISOString(),
    });

    if (llmFailure.kind !== "capacity") {
      sendOpsAlert(
        llmFailure.opsSubject,
        llmFailure.opsBody,
        {
          context: {
            errorType: llmFailure.errorType,
            provider: llmFailure.provider,
            apiKeyEnv: llmFailure.apiKeyEnv,
            apiKeySuffix: llmFailure.apiKeySuffix,
            kind: llmFailure.kind,
            timestamp: new Date().toISOString(),
            apiEndpoint: "/api/chat/v1",
          },
        },
        { throttleKey: llmFailure.throttleKey, throttleMs: 15 * 60 * 1000 }
      ).catch((emailError) => {
        console.error("Failed to send LLM provider ops alert:", emailError);
      });
    }
    return;
  }

  if (isNetworkError(error)) {
    const networkAnalysis = analyzeNetworkError(error);
    sendData({
      error: networkAnalysis.userMessage,
      type: "network_error",
    });

    console.error("Network error during chat request:", {
      error: error.message,
      code: (error as any).code,
      operation: "chat streaming",
      timestamp: new Date().toISOString(),
    });
    return;
  }

  const indexAnalysis = analyzeFirestoreError(error);
  if (indexAnalysis.isIndexError) {
    sendData({
      error: indexAnalysis.userMessage,
      type: "firestore_index_error",
      isBuilding: indexAnalysis.isBuilding,
    });

    if (indexAnalysis.shouldNotifyOps) {
      notifyOpsOfIndexError(error, {
        endpoint: "/api/chat/v1",
        collection: "chatLogs",
        query: "Chat conversation save/update",
      }).catch(console.error);
    }
    return;
  }

  const safeMessage = getSafeErrorMessage(error, "Something went wrong");
  sendData({ error: safeMessage });
}

export const POST = async (req: NextRequest, context: unknown = {}) => {
  const requestId = resolveRequestId(req.headers.get("x-vercel-id"));
  const spans = new RequestSpanRecorder(requestId);
  spans.start("auth");
  const handler = withAppRouterJwtAuth(async (authReq: NextRequest, _context: unknown, token: JwtPayload) => {
    if (spans.isOpen("auth")) {
      spans.end("auth");
    }
    return handleChatRequest(authReq, token, spans);
  });
  try {
    return await handler(req, context);
  } finally {
    if (spans.isOpen("auth")) {
      spans.end("auth");
    }
  }
};

/**
 * Main handler for chat requests
 */
async function handleChatRequest(req: NextRequest, token: JwtPayload, spans: RequestSpanRecorder) {
  // Start timing with stages for component timing
  const timingMetrics: TimingMetrics = {
    startTime: Date.now(),
    spanRecorder: spans,
  };

  // Load site configuration
  const loadedSiteConfig = loadSiteConfigSync();
  let siteConfig = loadedSiteConfig;

  if (!siteConfig) {
    const response = NextResponse.json({ error: "Failed to load site configuration" }, { status: 500 });
    // Return without CORS headers since we don't have site config
    return response;
  }

  // Store the model name for logging. Preview testArm may replace this after validation.
  let modelName = siteConfig.modelName || "unknown";
  let testTurn: TestTurnRuntime | null = null;

  // Check CORS restrictions
  const corsCheckResult = corsMiddleware.handleCors(req, siteConfig);
  if (corsCheckResult) {
    return corsCheckResult;
  }

  // Security order: JWT auth (POST wrapper) → rate limit → access.
  // Auth, rate limit, and access must pass before any model call or any model
  // output leaves the server. A failed check returns JSON and sends no tokens.
  const securityCompleted: ChatSecurityStep[] = ["auth"];
  const rateLimitSiteConfig = siteConfig;
  const rateLimitResult = await spans.measure("rateLimit", () => applyRateLimiting(req, rateLimitSiteConfig));
  if (rateLimitResult) {
    return corsMiddleware.addCorsHeaders(rateLimitResult, req, siteConfig);
  }
  securityCompleted.push("rateLimit");

  // Validate and preprocess the input
  const validationResult = await validateAndPreprocessInput(req, siteConfig);
  if (validationResult instanceof NextResponse) {
    return corsMiddleware.addCorsHeaders(validationResult, req, siteConfig);
  }

  const { sanitizedInput, displayQuestion } = validationResult;
  if (isPreviewTestEnv()) {
    const resolvedArm = resolveTestArmFromBody({
      testArm: sanitizedInput.testArm,
      testRunId: sanitizedInput.testRunId,
    });
    if (!resolvedArm.ok) {
      return corsMiddleware.addCorsHeaders(
        NextResponse.json({ error: resolvedArm.error }, { status: 400 }),
        req,
        siteConfig
      );
    }
    testTurn = resolvedArm.turn;
    if (testTurn) {
      modelName = testTurn.model;
    }
  }
  const questionHash = hashQuestion(displayQuestion || sanitizedInput.question);
  // Access comes from the Bearer JWT email (issued from the auth cookie by
  // /api/web-token). Do not read x-library-access here: middleware may not
  // forward that request header to this App Router streaming route.
  let effectiveAccess;
  spans.start("access");
  try {
    const libraryGate = applyLibraryAccessGate(siteConfig, token.email, sanitizedInput.selectedLibraries);
    siteConfig = libraryGate.siteConfig;
    sanitizedInput.selectedLibraries = libraryGate.selectedLibraries;
    effectiveAccess = await resolveEffectiveAccessLevelForEmail(token.email, siteConfig);
    securityCompleted.push("access");
  } catch (accessError) {
    console.error("Access check failed:", accessError);
    spans.end("access");
    return corsMiddleware.addCorsHeaders(
      NextResponse.json({ error: "Access check failed" }, { status: 403 }),
      req,
      siteConfig
    );
  }
  spans.end("access");
  if (!canEmitModelOutput(securityCompleted)) {
    return corsMiddleware.addCorsHeaders(
      NextResponse.json({ error: "Security checks incomplete" }, { status: 403 }),
      req,
      siteConfig
    );
  }

  const sourceCount = siteConfig.defaultNumSources || 4;
  const clientIP = getClientIp(req);
  const clientRequestId = sanitizedInput.clientRequestId;
  const metricsId = sanitizedInput.metricsId;

  // Take the request lock only after UUID checks succeed
  // so a 4xx or throw cannot hold the lock for the 300s TTL.
  const uuidBundle = await spans.measure("uuid", async () => {
    let persistUuidResult;
    let verifiedAnonymousUuid: string | null = null;
    if (siteConfig.requireLogin === true) {
      persistUuidResult = await resolvePersistUuidForRequest(true, token, sanitizedInput.uuid);
    } else {
      const identity = resolveAnonymousVisitorIdentity(
        collectUuidCookieValuesFromAppRequest(req),
        req.headers.get("x-visitor-token")
      );
      if (identity.status === "invalid") {
        return { ok: false as const, identity, persistUuidResult: null, verifiedAnonymousUuid };
      }
      if (identity.status === "verified") {
        verifiedAnonymousUuid = identity.uuid;
        persistUuidResult = await resolvePersistUuidForRequest(
          false,
          token,
          sanitizedInput.uuid,
          identity.uuid,
          identity.uuid
        );
      } else {
        persistUuidResult = { success: true as const, uuid: uuidv4() };
      }
    }
    return { ok: true as const, persistUuidResult, verifiedAnonymousUuid };
  });

  if (!uuidBundle.ok) {
    return corsMiddleware.addCorsHeaders(
      NextResponse.json({ error: uuidBundle.identity.error }, { status: uuidBundle.identity.statusCode }),
      req,
      siteConfig
    );
  }
  const persistUuidResult = uuidBundle.persistUuidResult;
  const verifiedAnonymousUuid = uuidBundle.verifiedAnonymousUuid;
  if (!persistUuidResult?.success) {
    const errorResponse = NextResponse.json(
      { error: persistUuidResult?.error },
      { status: persistUuidResult?.statusCode }
    );
    if (verifiedAnonymousUuid) {
      attachAnonymousVisitorIdentity(errorResponse.headers, verifiedAnonymousUuid);
    }
    return corsMiddleware.addCorsHeaders(errorResponse, req, siteConfig);
  }
  const persistUuid = persistUuidResult.uuid;

  const chatRequestLock = await spans.measure("lock", () =>
    acquireChatRequestLock(siteConfig.siteId || "unknown", clientRequestId)
  );

  if (chatRequestLock === "duplicate") {
    return corsMiddleware.addCorsHeaders(
      NextResponse.json(
        {
          error: "duplicate_request",
          message: "This message is already being processed. Please wait a moment before trying again.",
        },
        { status: 409 }
      ),
      req,
      siteConfig
    );
  }

  // Set up streaming response
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let isControllerClosed = false;
      let tokensStreamed = 0;
      let firstTokenSent = false;
      let performanceLogged = false;
      let titleGenerationPromise: Promise<string | null> | undefined;
      let requestStatus: "success" | "error" = "success";
      let persistAfterClose: (() => Promise<void>) | null = null;
      let savedDocIdForAfter: string | null = null;

      const sendData = (data: StreamingResponseData) => {
        if (!isControllerClosed) {
          try {
            // DEBUG: Add logging for sources debugging
            if (data.sourceDocs) {
              // Test JSON stringification before sending
              try {
                const testSerialization = JSON.stringify(data);
                const serializedSize = new Blob([testSerialization]).size;
                if (serializedSize > 2000000) {
                  // 2MB threshold for SSE
                  console.warn(`⚠️ SSE SOURCES WARNING: Very large SSE payload: ${serializedSize} bytes`);
                }
              } catch (serializeError) {
                console.error(`❌ SSE SOURCES ERROR: Failed to serialize SSE data:`, serializeError);
                console.error(`❌ SSE SOURCES ERROR: This explains the bug - answer will stream but sources will fail`);
                console.error(`❌ SSE SOURCES ERROR: Serialization error details:`, {
                  name: serializeError instanceof Error ? serializeError.name : "Unknown",
                  message: serializeError instanceof Error ? serializeError.message : String(serializeError),
                  sourceCount: data.sourceDocs?.length || 0,
                });
                // Don't send sourceDocs if serialization fails
                data = { ...data, sourceDocs: [] };
              }
            }

            if (data.timing?.firstTokenGenerated && !timingMetrics.firstTokenGenerated) {
              timingMetrics.firstTokenGenerated = data.timing.firstTokenGenerated;
            }
            // Status messages (e.g. searching_locations) must not start TTFB / streaming clocks
            if (!firstTokenSent && data.token) {
              firstTokenSent = true;
              timingMetrics.firstByteTime = Date.now();
              data.timing = {
                ...(data.timing || {}),
                ttfb: timingMetrics.firstByteTime - timingMetrics.startTime,
              };
            }
            if (data.token) {
              tokensStreamed += data.token.length;
              timingMetrics.tokenChunkCount = (timingMetrics.tokenChunkCount || 0) + 1;
              timingMetrics.lastTokenTime = Date.now();
            }
            if (data.done && !performanceLogged) {
              performanceLogged = true;
              const streamRate = computeStreamRate({
                completionTokens: Number(timingMetrics.completionTokens) || 0,
                firstTokenTime: timingMetrics.firstByteTime,
                lastTokenTime: timingMetrics.lastTokenTime,
                tokenChunkCount: timingMetrics.tokenChunkCount || 0,
              });
              timingMetrics.totalCharacters = tokensStreamed;
              timingMetrics.totalTokens = Number(timingMetrics.completionTokens) || 0;
              timingMetrics.tokensPerSecond = streamRate.tokensPerSecond;
              timingMetrics.isBlobTurn = streamRate.isBlobTurn;
              data.timing = {
                ttfb: timingMetrics.firstByteTime ? timingMetrics.firstByteTime - timingMetrics.startTime : 0,
                total: timingMetrics.totalTime,
                tokensPerSecond: timingMetrics.tokensPerSecond || 0,
                totalTokens: timingMetrics.totalTokens || 0,
                totalCharacters: tokensStreamed,
                completionTokens: Number(timingMetrics.completionTokens) || 0,
                isBlobTurn: streamRate.isBlobTurn,
                firstTokenGenerated: timingMetrics.firstTokenGenerated,
              };
            }
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
          } catch (error) {
            // DEBUG: Enhanced error logging
            if (data.sourceDocs) {
              console.error(`❌ SSE SOURCES ERROR: Failed to send sources via SSE:`, error);
            }
            if (error instanceof TypeError && error.message.includes("Controller is already closed")) {
              isControllerClosed = true;
            } else {
              // Re-throwing might close the stream prematurely if not caught elsewhere
              throw error;
            }
          }
        }
      };

      try {
        // Send site ID and request ids first so the client can join browser TTFB
        sendData({
          siteId: siteConfig.siteId,
          requestId: spans.requestId,
          ...(metricsId ? { metricsId } : {}),
          ...(clientRequestId ? { clientRequestId } : {}),
        });
        if (isE2eMockChatEnabled()) {
          await streamE2eMockChat(sendData);
          sendData({ done: true });
          timingMetrics.totalTime = Date.now() - timingMetrics.startTime;
          controller.close();
          return;
        }
        const resolvedTitleScope = await spans.measure("titleScope", async () => {
          const selection = await resolveTitleScopeSelection(siteConfig.siteId, sanitizedInput.titleScope);
          if (siteConfig.enableTitleScopeSelection && selection) {
            const filterConflict = await getTitleScopeFilterConflict(
              siteConfig.siteId,
              selection.canonicalPrefix,
              siteConfig,
              {
                collection: sanitizedInput.collection || "whole_library",
                selectedLibraries: sanitizedInput.selectedLibraries,
                mediaTypes: sanitizedInput.mediaTypes,
                filterExplicitness: sanitizedInput.filterExplicitness,
              }
            );
            return { selection, filterConflict };
          }
          return { selection, filterConflict: null };
        });
        if (resolvedTitleScope.filterConflict) {
          sendData({ filterConflict: resolvedTitleScope.filterConflict });
          sendData({ done: true });
          timingMetrics.totalTime = Date.now() - timingMetrics.startTime;
          controller.close();
          return;
        }

        // FRONT-LOAD CONVERSATION SETUP FOR NEW CONVERSATIONS
        // Generate convId immediately and start title generation in parallel
        let conversationId: string | undefined;

        if (!sanitizedInput.temporarySession && !sanitizedInput.convId) {
          // This is a new conversation - generate convId immediately
          conversationId = uuidv4();

          // Send convId to frontend immediately so sidebar can be updated
          sendData({
            convId: conversationId,
          });

          // Only generate titles for sites that require login (have conversation sidebar)
          // Sites without login don't have conversation history, so title generation is unnecessary
          if (siteConfig.requireLogin) {
            // Start title generation in parallel (non-blocking)
            // This runs concurrently with LLM chain execution for better performance
            titleGenerationPromise = (async () => {
              try {
                const title = await generateTitle(sanitizedInput.question);
                if (title) {
                  sendData({ convId: conversationId, title });
                  // Store the generated title for later database update
                  return title;
                }
                return null;
              } catch (err) {
                console.error("Parallel title generation failed:", err);
                // Continue without title - it's not critical for functionality
                return null;
              }
            })();
          }
        }

        const { index, filter } = await spans.measure("pinecone", () =>
          setupPineconeAndFilter(
            sanitizedInput.collection || "whole_library",
            sanitizedInput.mediaTypes,
            siteConfig,
            effectiveAccess.level,
            resolvedTitleScope.selection?.exactTitles
          )
        );
        timingMetrics.pineconeSetupComplete = Date.now();

        // --- Call the Encapsulated RAG Chain Function ---
        const { retriever /*, documentPromise, resolveWithDocuments*/ } = await spans.measure(
          "vectorStore",
          () =>
            setupVectorStoreAndRetriever(
              index,
              filter,
              sendData, // Pass sendData for internal progress updates
              sourceCount
            )
        );
        timingMetrics.vectorStoreSetupComplete = Date.now();

        // Execute the full chain
        timingMetrics.chainExecutionStart = Date.now();
        const promptCacheKey = resolveSitePromptCacheKey(siteConfig.siteId);
        const { fullResponse, finalDocs, restatedQuestion, suggestionsPromise, model, temperature, isLocationQuery } =
          await spans.measure("chain", () =>
            setupAndExecuteLanguageModelChain(
              retriever,
              sanitizedInput.question, // Model-path question for rephrase, retrieval, and answer
              sanitizedInput.history || [],
              sendData,
              sourceCount,
              filter,
              siteConfig,
              timingMetrics.startTime,
              sanitizedInput.temporarySession || false,
              req,
              timingMetrics,
              modelName,
              sanitizedInput.selectedLibraries,
              sanitizedInput.collection || "whole_library",
              resolvedTitleScope.selection?.displayTitle,
              effectiveAccess.level,
              promptCacheKey,
              {
                streamFollowUp: sanitizedInput.streamFollowUp,
                ...(testTurn ? { testTurn } : {}),
              }
            )
          );
        // --- End of Encapsulated Call ---
        if (typeof model === "string" && model.trim()) {
          modelName = model;
        }
        timingMetrics.answerStreamingComplete = Date.now();

        if (!sanitizedInput.temporarySession && sanitizedInput.convId && !conversationId) {
          sendData({
            convId: sanitizedInput.convId,
          });
        }

        // Keep the stream open until docId and suggestions are sent. Do not wait
        // for first byte: tokens and done already went to the client.
        try {
          if (sanitizedInput.temporarySession) {
            const suggestions = await suggestionsPromise;
            if (suggestions.length > 0) {
              sendData({ suggestions });
            }
          } else {
            timingMetrics.documentSaveStart = Date.now();
            const finalConversationId = conversationId || sanitizedInput.convId || uuidv4();
            const titleScopeForPersistence = buildTitleScopeForPersistence(
              resolvedTitleScope.selection,
              sanitizedInput.titleScope
            );
            const savePromise = saveOrUpdateDocument(
              null,
              displayQuestion,
              fullResponse,
              finalDocs,
              sanitizedInput.collection || "whole_library",
              sanitizedInput.mediaTypes,
              sanitizedInput.selectedLibraries,
              sourceCount,
              titleScopeForPersistence,
              sanitizedInput.history || [],
              clientIP,
              restatedQuestion,
              persistUuid,
              finalConversationId,
              undefined,
              model,
              temperature,
              isLocationQuery
            ).then((savedDocId) => {
              if (savedDocId) {
                sendData({ docId: savedDocId });
              }
              return savedDocId;
            });
            const [savedDocId, suggestions] = await Promise.all([savePromise, suggestionsPromise]);
            savedDocIdForAfter = savedDocId;
            if (savedDocId && suggestions.length > 0) {
              sendData({ suggestions });
              void patchDocumentSuggestions(savedDocId, suggestions).catch((patchError) => {
                console.error("Failed to patch suggestions onto saved document:", patchError);
              });
            }
            timingMetrics.documentSaveComplete = Date.now();
          }
        } catch (saveError) {
          timingMetrics.documentSaveComplete = Date.now();
          console.error("Document save failed:", saveError);
        }

        persistAfterClose = async () => {
          if (!savedDocIdForAfter) {
            return;
          }
          try {
            if (persistUuid) {
              try {
                await Promise.race([
                  updateUserActivity(persistUuid, "chat-v1-api"),
                  new Promise<void>((resolve) => {
                    const timer = setTimeout(resolve, 3000);
                    if (typeof timer.unref === "function") {
                      timer.unref();
                    }
                  }),
                ]);
              } catch (activityError) {
                console.error("After-response activity tracking failed:", activityError);
              }
            }
            if (conversationId && titleGenerationPromise) {
              try {
                const generatedTitle = await titleGenerationPromise;
                if (generatedTitle && db) {
                  const docRef = db.collection(getAnswersCollectionName()).doc(savedDocIdForAfter);
                  await firestoreUpdate(
                    docRef,
                    { title: generatedTitle },
                    "title generation update",
                    `docId: ${savedDocIdForAfter}, title: ${generatedTitle}`
                  );
                }
              } catch (titleUpdateError) {
                console.error(`After-response title update failed for ${savedDocIdForAfter}:`, titleUpdateError);
              }
            }
          } catch (afterError) {
            console.error("After-response save work failed:", afterError);
          }
        };
      } catch (error: unknown) {
        requestStatus = "error";
        if (error instanceof TitleScopeResolutionError) {
          sendData({
            error: error.message,
            titleScopeSuggestions: error.suggestions,
          });
          return;
        }
        if (error instanceof TitleCatalogDataError) {
          console.error("Title catalog data error:", error.message);
          sendData({ error: error.message });
          return;
        }
        handleError(error, sendData, modelName);
      } finally {
        timingMetrics.totalTime = Date.now() - timingMetrics.startTime;
        if (timingMetrics.totalCharacters === undefined) {
          timingMetrics.totalCharacters = tokensStreamed;
        }
        if (timingMetrics.tokensPerSecond === undefined) {
          const streamRate = computeStreamRate({
            completionTokens: Number(timingMetrics.completionTokens) || 0,
            firstTokenTime: timingMetrics.firstByteTime,
            lastTokenTime: timingMetrics.lastTokenTime,
            tokenChunkCount: timingMetrics.tokenChunkCount || 0,
          });
          timingMetrics.tokensPerSecond = streamRate.tokensPerSecond;
          timingMetrics.isBlobTurn = streamRate.isBlobTurn;
        }
        if (timingMetrics.totalTokens === undefined) {
          timingMetrics.totalTokens = Number(timingMetrics.completionTokens) || 0;
        }

        if (!isControllerClosed) {
          controller.close();
          isControllerClosed = true;
        }

        const performanceContext: ModelPerformanceRecordContext = {
          modelName,
          siteId: siteConfig.siteId || "unknown",
          collection: sanitizedInput.collection || "whole_library",
          sourceCount,
          requestType: "chat",
          status: requestStatus,
          totalTokens: timingMetrics.totalTokens || 0,
          tokensPerSecond: timingMetrics.tokensPerSecond || 0,
          experiment: testTurn
            ? buildTestExperimentTag(testTurn.arm, testTurn.testRunId)
            : resolveTtfbExperiment(),
          isTemporarySession: sanitizedInput.temporarySession === true,
          deploymentEnv: process.env.VERCEL_ENV,
          ...(savedDocIdForAfter && sanitizedInput.temporarySession !== true
            ? { chatLogDocId: savedDocIdForAfter }
            : {}),
          ...(testTurn
            ? {
                experimentTag: buildTestExperimentTag(testTurn.arm, testTurn.testRunId),
                testMetrics: timingMetrics.testMetrics,
              }
            : {}),
        };

        scheduleAfterResponse(async () => {
          if (persistAfterClose) {
            await persistAfterClose();
          }
          if (titleGenerationPromise) {
            try {
              await titleGenerationPromise;
            } catch (titleError) {
              console.error("After-response title generation failed:", titleError);
            }
          }
          try {
            await logPerformanceMetrics(timingMetrics, performanceContext, {
              requestId: spans.requestId,
              metricsId: metricsId || null,
              clientRequestId: clientRequestId || null,
              questionHash,
            });
          } catch (metricsError) {
            console.error("After-response metrics failed:", metricsError);
          }
          if (chatRequestLock === "acquired") {
            try {
              await releaseChatRequestLock(siteConfig.siteId || "unknown", clientRequestId);
            } catch (lockError) {
              console.error("After-response lock release failed:", lockError);
            }
          }
        });
      }
    },
  });

  const response = new NextResponse(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "x-request-id": spans.requestId,
    },
  });
  if (siteConfig.requireLogin !== true) {
    attachAnonymousVisitorIdentity(response.headers, persistUuid);
  }
  return corsMiddleware.addCorsHeaders(response, req, siteConfig);
}

// Comprehensive performance logging function
async function logPerformanceMetrics(
  metrics: TimingMetrics,
  context: ModelPerformanceRecordContext,
  ids: { requestId: string; metricsId: string | null; clientRequestId: string | null; questionHash: string }
) {
  try {
    const performanceTracker = new ModelPerformanceTracker();
    const timings = performanceTracker.buildTimingBreakdown(metrics);
    const spanFields = metrics.spanRecorder?.toLogFields() || {};
    const pineconeSetupMs = metrics.spanRecorder?.getDurationMs("pinecone") ?? 0;
    const vectorStoreSetupMs = metrics.spanRecorder?.getDurationMs("vectorStore") || timings.vectorStoreSetup;
    const chainExecutionMs = metrics.spanRecorder?.getDurationMs("chain") || timings.chainExecution;

    const setupSpanMs =
      (metrics.spanRecorder?.getDurationMs("auth") || 0) +
      (metrics.spanRecorder?.getDurationMs("rateLimit") || 0) +
      (metrics.spanRecorder?.getDurationMs("access") || 0) +
      (metrics.spanRecorder?.getDurationMs("uuid") || 0) +
      (metrics.spanRecorder?.getDurationMs("lock") || 0) +
      (metrics.spanRecorder?.getDurationMs("titleScope") || 0) +
      pineconeSetupMs;

    // Calculate what's unaccounted for in TTFB
    const accountedTTFB = setupSpanMs + vectorStoreSetupMs + timings.chainExecution + timings.llmThinkTime + timings.tokenDelivery;
    const unaccountedTTFB = timings.ttfb - accountedTTFB;

    const ttfbPayload = buildTtfbMetricsPayload({
      model: context.modelName,
      ttfbMs: timings.ttfb,
      pineconeSetupMs,
      vectorStoreSetupMs,
      chainExecutionMs,
      llmThinkTimeMs: timings.llmThinkTime,
      tokenDeliveryMs: timings.tokenDelivery,
      splits: {
        geoIntentMs: timings.geoIntentMs,
        promptLoadMs: timings.promptLoadMs,
        rephraseMs: timings.rephraseMs,
        retrievalMs: timings.retrievalMs,
        answerModelWaitMs: timings.answerModelWaitMs,
        toolRounds: timings.toolRounds,
        retrievalToolMs: timings.retrievalToolMs,
      },
      promptSizes: {
        systemPromptTokens: timings.systemPromptTokens,
        contextTokens: timings.contextTokens,
        historyTokens: timings.historyTokens,
      },
      usage: {
        promptTokens: timings.promptTokens,
        cachedTokens: timings.cachedTokens,
        completionTokens: timings.completionTokens,
        reasoningTokens: timings.reasoningTokens,
      },
      requestId: ids.requestId,
      metricsId: ids.metricsId,
      clientRequestId: ids.clientRequestId,
      questionHash: ids.questionHash,
      isBlobTurn: metrics.isBlobTurn === true,
      totalCharacters: metrics.totalCharacters || 0,
      tokensPerSecond: context.tokensPerSecond || 0,
      hedgeFired: metrics.hedgeFired === true,
      hedgeWinner: metrics.hedgeWinner === "hedge" ? "hedge" : "primary",
      spanFields,
    });
    logTtfbMetrics(ttfbPayload);

    // Build setup phase section — always print split lines for measurement
    const setupPhaseLines = [
      `        Auth: ${((metrics.spanRecorder?.getDurationMs("auth") || 0) / 1000).toFixed(2)}s`,
      `        Rate limit: ${((metrics.spanRecorder?.getDurationMs("rateLimit") || 0) / 1000).toFixed(2)}s`,
      `        Access: ${((metrics.spanRecorder?.getDurationMs("access") || 0) / 1000).toFixed(2)}s`,
      `        UUID: ${((metrics.spanRecorder?.getDurationMs("uuid") || 0) / 1000).toFixed(2)}s`,
      `        Lock: ${((metrics.spanRecorder?.getDurationMs("lock") || 0) / 1000).toFixed(2)}s`,
      `        Title scope: ${((metrics.spanRecorder?.getDurationMs("titleScope") || 0) / 1000).toFixed(2)}s`,
      `        Pinecone: ${(pineconeSetupMs / 1000).toFixed(2)}s`,
      `        Vector store setup: ${(vectorStoreSetupMs / 1000).toFixed(2)}s`,
      `        Chain execution: ${(chainExecutionMs / 1000).toFixed(2)}s`,
    ];

    const aiProcessingLines = [
      `        Geo intent: ${(timings.geoIntentMs / 1000).toFixed(2)}s`,
      `        Prompt load: ${(timings.promptLoadMs / 1000).toFixed(2)}s`,
      `        Rephrase: ${(timings.rephraseMs / 1000).toFixed(2)}s`,
      `        Retrieval: ${(timings.retrievalMs / 1000).toFixed(2)}s`,
      `        Answer model wait (prefill+reason): ${(timings.answerModelWaitMs / 1000).toFixed(2)}s`,
      `        LLM think time (blob): ${(timings.llmThinkTime / 1000).toFixed(2)}s`,
      `        Token delivery: ${(timings.tokenDelivery / 1000).toFixed(2)}s`,
      `        Tool rounds: ${timings.toolRounds} (${(timings.retrievalToolMs / 1000).toFixed(2)}s)`,
      `        Prompt est tokens: sys=${timings.systemPromptTokens} ctx=${timings.contextTokens} hist=${timings.historyTokens}`,
      `        Provider usage: prompt=${timings.promptTokens} cached=${timings.cachedTokens} completion=${timings.completionTokens} reasoning=${timings.reasoningTokens}`,
    ];
    if (unaccountedTTFB > 100) {
      aiProcessingLines.push(`        Unaccounted TTFB: ${(unaccountedTTFB / 1000).toFixed(2)}s`);
    }

    console.log(`
    ⚡️ Chat Performance Breakdown:
      Model: ${context.modelName}
      Experiment: ${context.experiment || resolveTtfbExperiment()}
      
      🔧 Setup Phase:
${setupPhaseLines.join("\n")}
      
      🤖 AI Processing:
${aiProcessingLines.join("\n")}
        → Time to first byte: ${(timings.ttfb / 1000).toFixed(2)}s
      
      📡 Streaming & Processing:
        Answer streaming: ${(timings.answerStreaming / 1000).toFixed(2)}s (${context.tokensPerSecond || 0} tokens/sec${metrics.isBlobTurn ? ", blob" : ""})
        ${timings.suggestionsGeneration > 0 ? `Suggestions generation: ${(timings.suggestionsGeneration / 1000).toFixed(2)}s` : "Suggestions: skipped"}
        Document save: ${(timings.documentSave / 1000).toFixed(2)}s
      
      📊 Summary:
        Answer complete: ${metrics.answerStreamingComplete ? ((metrics.answerStreamingComplete - metrics.startTime) / 1000).toFixed(2) : "N/A"}s
        Total session: ${(timings.totalSessionTime / 1000).toFixed(2)}s (${context.totalTokens || 0} completion tokens, ${metrics.totalCharacters || 0} characters)
      `);

    if (context.testMetrics) {
      context.testMetrics = {
        ...context.testMetrics,
        ttfbMs: timings.ttfb,
        modelWaitMs: timings.answerModelWaitMs,
        totalMs: timings.totalSessionTime,
        pineconeSetupMs: timings.pineconeSetup,
        vectorStoreSetupMs: timings.vectorStoreSetup,
        chainExecutionMs: timings.chainExecution,
        llmThinkTimeMs: timings.llmThinkTime,
        tokenDeliveryMs: timings.tokenDelivery,
        answerStreamingMs: timings.answerStreaming,
        retrievalMs: timings.retrievalMs,
        retrievalToolMs: timings.retrievalToolMs,
        geoIntentMs: timings.geoIntentMs,
        promptLoadMs: timings.promptLoadMs,
        rephraseMs: timings.rephraseMs,
        suggestionsGenerationMs: timings.suggestionsGeneration,
        documentSaveMs: timings.documentSave,
        totalSessionMs: timings.totalSessionTime,
        toolRounds: timings.toolRounds,
        inputTokens: timings.promptTokens,
        cachedTokens: timings.cachedTokens,
        outputTokens: timings.completionTokens,
        reasoningTokens: timings.reasoningTokens,
      };
    }

    const record = performanceTracker.buildRecord(metrics, context);
    await performanceTracker.recordChatPerformance(record);
  } catch (error) {
    console.warn("Failed to record model performance metrics:", error);
  }
}
