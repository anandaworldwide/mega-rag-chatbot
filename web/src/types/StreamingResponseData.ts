import { Document } from "@langchain/core/documents";
import { TypedSuggestion } from "./Suggestion";
import { TitleScopeFilterConflictPayload, TitleScopeSuggestion } from "./titleScope";
import type { TestMetricsPayload, TestSourceDoc } from "@/types/testArmMetrics";

// Force TypeScript cache invalidation
export interface StreamingResponseData {
  token?: string;
  /** Non-answer UI status; must not count toward TTFB / tokensStreamed */
  status?: "searching_locations" | "retrieving_more_sources";
  /**
   * A frame `{ replace: true, token }` sets the answer text to `token`.
   * This field carries no `status`.
   * Zero-leak rule: use `replace` only in the held case.
   * The client must have no visible answer prose yet.
   * Do not use `replace` to remove or change prose that the user already saw.
   * This PR does not send `replace` from the server.
   */
  replace?: boolean;
  sourceDocs?: Document[];
  done?: boolean;
  error?: string;
  docId?: string;
  convId?: string; // Conversation ID for grouping related messages
  title?: string; // AI-generated conversation title
  model?: string;
  siteId?: string;
  warning?: string;
  toolResponse?: boolean; // Flag to indicate this response came from tool execution
  isLocationQuery?: boolean; // Flag to indicate this is a location-based query using geo-awareness tools
  suppressSources?: boolean; // Flag to indicate sources were intentionally suppressed (answer from system prompt only)
  type?: string; // Error type for specific error handling (e.g., "firestore_index_error")
  isBuilding?: boolean; // Flag to indicate if Firestore indexes are currently building
  requestId?: string;
  metricsId?: string;
  clientRequestId?: string;
  timing?: {
    ttfb?: number;
    total?: number;
    tokensPerSecond?: number;
    totalTokens?: number;
    totalCharacters?: number;
    completionTokens?: number;
    isBlobTurn?: boolean;
    firstTokenGenerated?: number;
  };
  suggestions?: TypedSuggestion[]; // Follow-up question suggestions (deeper / apply / broader)
  /** Preview-only harness fields. Present on the final `done` event for testArm turns. */
  testMetrics?: TestMetricsPayload;
  testSources?: TestSourceDoc[];
  titleScopeSuggestions?: TitleScopeSuggestion[];
  /** Present when selected source cannot match current author/library/media filters. */
  filterConflict?: TitleScopeFilterConflictPayload;
  log?: string;
}
