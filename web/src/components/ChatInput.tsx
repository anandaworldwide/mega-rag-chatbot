/**
 * ChatInput Component
 *
 * This component renders a chat input interface with various options and controls.
 * It handles user input, submission, and displays suggested queries and media type options.
 *
 * Key features:
 * - Text input area with auto-resizing
 * - Submit button that toggles between send and stop based on loading state
 * - Media type selection (text, audio, YouTube) if enabled
 * - Collection selector for choosing different content sources
 * - Private session toggle
 * - Suggested queries with expand/collapse functionality
 * - Mobile-responsive design with collapsible options
 * - Input validation and sanitization
 * - Analytics event logging for user interactions
 *
 * The component is highly configurable through props and site configuration,
 * allowing for easy customization of features and behavior.
 */

import React, { useState, useEffect, useLayoutEffect, useRef } from "react";
import { useHideOnScroll } from "@/hooks/useHideOnScroll";
import DOMPurify from "dompurify";
import validator from "validator";
import styles from "@/styles/Home.module.css";
import SuggestedQueries from "@/components/SuggestedQueries";
import { FilterDropdown, areContentFiltersModified } from "@/components/FilterDropdown";
import { FilterConflictCard } from "@/components/FilterConflictCard";
import { TitleScopePicker } from "@/components/TitleScopePicker";
import { SiteConfig } from "@/types/siteConfig";
import {
  getCollapseFiltersInAdvancedDrawer,
  getEnableSuggestedQueries,
  getHasContentFilters,
} from "@/utils/client/siteConfig";
import { logEvent } from "@/utils/client/analytics";
import { getChatUuid } from "@/utils/client/uuid";
import { FirestoreIndexError, useFirestoreIndexError } from "@/components/FirestoreIndexError";
import {
  FilterConflictAction,
  TitleScopeFilterConflictPayload,
  TitleScopeSelection,
  TitleScopeSuggestion,
} from "@/types/titleScope";

/** Small gap so the panel does not sit flush against the footer or viewport edge. */
export const ADVANCED_PANEL_OBSTACLE_GAP_PX = 8;

function visibleBlockRect(el: Element | null): DOMRect | null {
  if (!el) return null;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return null;
  const rect = el.getBoundingClientRect();
  if (rect.height <= 0) return null;
  return rect;
}

function getVisibleFooterTop(): number | null {
  if (typeof document === "undefined") return null;
  return visibleBlockRect(document.querySelector("footer"))?.top ?? null;
}

function getVisibleHeaderBottom(): number {
  if (typeof document === "undefined") return 0;
  return visibleBlockRect(document.querySelector("header"))?.bottom ?? 0;
}

export type AdvancedPanelOverlayChrome = {
  chromePx: number;
  headerBottom: number;
};

/**
 * Height the open Advanced panel may occupy without crossing the footer
 * (or the viewport when the footer is hidden). Overlay follow-up bars
 * (mobile) grow upward, so subtract the composer chrome and stay below
 * the header. In-flow bars (desktop) use the panel's current top.
 */
export function availableAdvancedPanelMaxHeight(
  panelTop: number,
  overlay?: AdvancedPanelOverlayChrome
): number {
  const obstacleTop = getVisibleFooterTop() ?? window.innerHeight;
  if (overlay) {
    const ceiling = Math.max(0, overlay.headerBottom);
    return Math.max(0, Math.floor(obstacleTop - ceiling - overlay.chromePx - ADVANCED_PANEL_OBSTACLE_GAP_PX));
  }
  return Math.max(0, Math.floor(obstacleTop - Math.max(0, panelTop) - ADVANCED_PANEL_OBSTACLE_GAP_PX));
}

// Define the props interface for the ChatInput component
interface ChatInputProps {
  loading: boolean;
  disabled?: boolean;
  handleSubmit: (e: React.FormEvent, query: string) => void;
  handleStop: () => void;
  handleEnter: (e: React.KeyboardEvent<HTMLTextAreaElement>, query: string) => void;
  handleClick: (query: string) => void;
  handleCollectionChange: (newCollection: string) => void;
  collection: string;
  temporarySession: boolean;
  error: string | null;
  setError: (error: string | null) => void;
  suggestedQueries: string[];
  textAreaRef: React.RefObject<HTMLTextAreaElement>;
  mediaTypes: { text: boolean; audio: boolean; youtube: boolean };
  handleMediaTypeChange: (type: "text" | "audio" | "youtube") => void;
  selectedLibraries: string[];
  handleLibraryChange: (library: string) => void;
  siteConfig: SiteConfig | null;
  input: string;
  handleInputChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
  setShouldAutoScroll: (should: boolean) => void;
  setQuery: (query: string) => void;
  isNearBottom: boolean;
  setIsNearBottom: React.Dispatch<React.SetStateAction<boolean>>;
  isLoadingQueries: boolean;
  showTemporarySessionOptions?: boolean;
  sourceCount: number;
  setSourceCount: (count: number) => void;
  selectedTitleScope: TitleScopeSelection | null;
  setSelectedTitleScope: (scope: TitleScopeSelection | null) => void;
  titleScopeSuggestions?: TitleScopeSuggestion[];
  titleScopeError?: string | null;
  filterConflict?: TitleScopeFilterConflictPayload | null;
  onApplyFilterConflictAction?: (action: FilterConflictAction) => void;
  onDismissFilterConflict?: () => void;
  onTemporarySessionChange?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  categorizedQueries?: { general: string[]; location: string[]; resources: string[] } | null;
  shouldShowSuggestions?: boolean; // Hide suggestions after first question
  /** Scrollable answer list. Mobile follow-up box hides while this scrolls down. */
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
  /** Turn on mobile hide-on-scroll for the pinned follow-up box. */
  enableHideOnScroll?: boolean;
  /** Increment to show the follow-up box (scroll-to-bottom control). */
  revealSignal?: number;
  onMobileBarChange?: (state: { hidden: boolean; height: number }) => void;
  errorType?: string | null;
  onTryAgain?: () => void;
}

export const ChatInput: React.FC<ChatInputProps> = ({
  loading,
  disabled = false,
  handleSubmit,
  handleStop,
  handleEnter,
  handleClick,
  handleCollectionChange,
  collection,
  temporarySession,
  error,
  setError,
  suggestedQueries,
  textAreaRef,
  mediaTypes,
  handleMediaTypeChange,
  selectedLibraries,
  handleLibraryChange,
  siteConfig,
  input,
  handleInputChange,
  setQuery,
  setIsNearBottom,
  isLoadingQueries,
  onTemporarySessionChange,
  sourceCount,
  setSourceCount,
  selectedTitleScope,
  setSelectedTitleScope,
  titleScopeSuggestions = [],
  titleScopeError = null,
  filterConflict = null,
  onApplyFilterConflictAction,
  onDismissFilterConflict,
  categorizedQueries,
  shouldShowSuggestions = true,
  scrollContainerRef,
  enableHideOnScroll = false,
  revealSignal = 0,
  onMobileBarChange,
  errorType = null,
  onTryAgain,
}) => {
  // State variables for managing component behavior
  const [, setLocalQuery] = useState<string>("");
  const [hasInteracted, setHasInteracted] = useState<boolean>(false);
  const [isFirstQuery, setIsFirstQuery] = useState<boolean>(true);
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth < 768 : false
  );
  const [isFocused, setIsFocused] = useState(false);
  const [advancedFiltersOpen, setAdvancedFiltersOpen] = useState(false);
  const [advancedPanelMaxHeight, setAdvancedPanelMaxHeight] = useState<number | null>(null);
  const advancedToggleRef = useRef<HTMLButtonElement>(null);
  const advancedPanelRef = useRef<HTMLDivElement>(null);
  const [reduceMotion, setReduceMotion] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });
  const barRef = useRef<HTMLDivElement>(null);
  const onMobileBarChangeRef = useRef(onMobileBarChange);
  onMobileBarChangeRef.current = onMobileBarChange;
  //const inputRef = useRef<HTMLTextAreaElement>(null);

  // Analyze error to determine if it's a Firestore index error
  const { isIndexError, isBuilding, errorMessage } = useFirestoreIndexError(error);

  // Effect to ensure a persistent UUID exists for this user (cookie-based)
  useEffect(() => {
    try {
      getChatUuid();
    } catch {
      // Silently ignore UUID creation errors - not critical for functionality
    }
  }, []);

  // Effect to reset input after submission
  useEffect(() => {
    if (!loading && hasInteracted) {
      setLocalQuery("");
      if (textAreaRef.current) {
        // 1. Reset to auto - now textarea temporarily collapses to fit content
        textAreaRef.current.style.height = "auto";
        // 2. Now we can get the true height needed
        textAreaRef.current.style.height = `${textAreaRef.current.scrollHeight}px`;
      }
    }
  }, [loading, hasInteracted, textAreaRef]);

  // Effect to handle mobile responsiveness
  useEffect(() => {
    const handleResize = () => {
      const newIsMobile = window.innerWidth < 768;
      setIsMobile(newIsMobile);
    };

    handleResize(); // Set initial value
    window.addEventListener("resize", handleResize);

    return () => {
      window.removeEventListener("resize", handleResize);
    };
  }, []);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduceMotion(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);

  const hideOnScrollEnabled = Boolean(enableHideOnScroll && isMobile);
  const inputHasText = input.trim().length > 0;
  const { hidden: hiddenByScroll, reveal } = useHideOnScroll(scrollContainerRef, {
    enabled: hideOnScrollEnabled,
    // Loading is omitted on purpose: scrolling down to read a streaming answer
    // must hide the bar. Focus and unsent text still keep it on screen.
    forceVisible: isFocused || inputHasText,
    threshold: 12,
    bottomOffset: 48,
  });
  const followUpHidden = hideOnScrollEnabled && hiddenByScroll;
  const revealSignalRef = useRef(revealSignal);

  useEffect(() => {
    if (revealSignalRef.current === revealSignal) return;
    revealSignalRef.current = revealSignal;
    reveal();
  }, [revealSignal, reveal]);

  useLayoutEffect(() => {
    const scroller = scrollContainerRef?.current;
    const bar = barRef.current;
    if (!hideOnScrollEnabled || !scroller || !bar) {
      if (scroller) scroller.style.paddingBottom = "";
      onMobileBarChangeRef.current?.({ hidden: false, height: 0 });
      return;
    }

    const apply = () => {
      const height = bar.offsetHeight;
      // Always reserve the bar height, including while it is hidden. Otherwise the
      // user can reach the true content bottom and the bottom-reveal overlay covers
      // the last content (SuggestionPills).
      scroller.style.paddingBottom = `${height}px`;
      onMobileBarChangeRef.current?.({ hidden: followUpHidden, height });
    };

    apply();
    if (typeof ResizeObserver === "undefined") {
      return () => {
        scroller.style.paddingBottom = "";
      };
    }
    const observer = new ResizeObserver(apply);
    observer.observe(bar);
    return () => {
      observer.disconnect();
      scroller.style.paddingBottom = "";
    };
  }, [followUpHidden, hideOnScrollEnabled, scrollContainerRef, input, loading]);

  // Effect to reset input and update first query state
  useEffect(() => {
    if (!loading) {
      setLocalQuery("");
      if (textAreaRef.current) {
        textAreaRef.current.style.height = "auto";
      }
      if (isFirstQuery) {
        setIsFirstQuery(false);
      }
    }
  }, [loading, isFirstQuery, textAreaRef]);

  // Function to focus on the input field
  const focusInput = () => {
    setTimeout(() => {
      if (textAreaRef.current) {
        textAreaRef.current.focus();
      }
    }, 0);
  };

  // Parent skips refocus below 768px, but this component was calling focusInput()
  // after every send. On a phone that leaves the textarea focused for the whole
  // stream, and isFocused would pin the follow-up bar. Blur instead so a
  // scroll-down can hide it while the answer is still streaming.
  const settleFocusAfterSend = () => {
    if (isMobile) {
      textAreaRef.current?.blur();
      setIsFocused(false);
      return;
    }
    focusInput();
  };

  // Function to sanitize user input
  const sanitizeInput = (input: string) => {
    return DOMPurify.sanitize(input).toString();
  };

  // Function to validate user input
  const validateInput = (input: string) => {
    if (validator.isEmpty(input)) {
      return "Input cannot be empty";
    }
    if (!validator.isLength(input, { min: 1, max: 4000 })) {
      return "Input must be between 1 and 4000 characters";
    }
    return null;
  };

  // Function to handle form submission
  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) {
      handleStop();
      logEvent("stop_query", "Engagement", "");
    } else {
      const sanitizedInput = sanitizeInput(input);

      // Skip validation for empty inputs - let parent handle gracefully
      if (sanitizedInput.trim() === "") {
        handleSubmit(e, sanitizedInput);
        return;
      }

      const validationError = validateInput(sanitizedInput);
      if (validationError) {
        setError(validationError);
        return;
      }
      setIsNearBottom(true);
      handleSubmit(e, sanitizedInput);
      setQuery("");
      settleFocusAfterSend();
      logEvent("submit_query", "Engagement", sanitizedInput);
    }
  };

  // Function to handle Enter key press
  const onEnter = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      if (!loading) {
        e.preventDefault();
        const sanitizedInput = sanitizeInput(input);

        // Skip validation for empty inputs - let parent handle gracefully
        if (sanitizedInput.trim() === "") {
          handleEnter(e, sanitizedInput);
          return;
        }

        const validationError = validateInput(sanitizedInput);
        if (validationError) {
          setError(validationError);
          return;
        }
        logEvent("submit_query_enter", "Engagement", sanitizedInput);
        setHasInteracted(true);
        setIsNearBottom(true);
        handleEnter(e, sanitizedInput);
        setQuery("");
        settleFocusAfterSend();
      }
    }
  };

  // Get configuration options from siteConfig
  const showSuggestedQueries = getEnableSuggestedQueries(siteConfig) && shouldShowSuggestions;
  const collapseFilters = getCollapseFiltersInAdvancedDrawer(siteConfig);
  const hasContentFilters = getHasContentFilters(siteConfig);
  const showAdvancedDrawer = collapseFilters && hasContentFilters;
  const filtersModified = areContentFiltersModified(
    siteConfig,
    mediaTypes,
    collection,
    selectedLibraries,
    sourceCount
  );

  useEffect(() => {
    if (!showAdvancedDrawer) {
      setAdvancedFiltersOpen(false);
    }
  }, [showAdvancedDrawer]);

  useLayoutEffect(() => {
    if (!showAdvancedDrawer || !advancedFiltersOpen) {
      setAdvancedPanelMaxHeight(null);
      return;
    }

    const updateMaxHeight = () => {
      const panel = advancedPanelRef.current;
      if (!panel) return;
      const bar = panel.closest("[data-testid='follow-up-bar']") as HTMLElement | null;
      const barPosition = bar ? window.getComputedStyle(bar).position : "";
      const overlay = Boolean(bar && (barPosition === "absolute" || barPosition === "fixed"));
      if (overlay && bar) {
        const chromePx = Math.max(0, bar.getBoundingClientRect().height - panel.getBoundingClientRect().height);
        setAdvancedPanelMaxHeight(
          availableAdvancedPanelMaxHeight(panel.getBoundingClientRect().top, {
            chromePx,
            headerBottom: getVisibleHeaderBottom(),
          })
        );
        return;
      }
      setAdvancedPanelMaxHeight(availableAdvancedPanelMaxHeight(panel.getBoundingClientRect().top));
    };

    updateMaxHeight();
    window.addEventListener("resize", updateMaxHeight);
    window.visualViewport?.addEventListener("resize", updateMaxHeight);
    return () => {
      window.removeEventListener("resize", updateMaxHeight);
      window.visualViewport?.removeEventListener("resize", updateMaxHeight);
    };
  }, [showAdvancedDrawer, advancedFiltersOpen]);

  const handleAdvancedKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== "Escape" || !advancedFiltersOpen) return;
    event.preventDefault();
    event.stopPropagation();
    setAdvancedFiltersOpen(false);
    advancedToggleRef.current?.focus();
  };

  const toggleAdvancedFilters = () => {
    setAdvancedFiltersOpen((open) => !open);
    logEvent(advancedFiltersOpen ? "close_advanced_filters" : "open_advanced_filters", "UI", "advanced_drawer_toggle");
  };

  // Function to handle clicking on a suggested query
  const onQueryClick = (q: string) => {
    setLocalQuery(q);
    setIsNearBottom(true);
    handleClick(q);
  };

  // Dynamic placeholder text based on conversation state
  const placeholderText = shouldShowSuggestions ? "Ask a question..." : "Ask a follow-up question...";

  // Function to adjust textarea height
  const adjustTextAreaHeight = () => {
    if (textAreaRef.current) {
      // 1. Reset to auto - now textarea temporarily collapses to fit content
      textAreaRef.current.style.height = "auto";
      // 2. Now we can get the true height needed
      textAreaRef.current.style.height = `${textAreaRef.current.scrollHeight}px`;
    }
  };

  const mobileBarStyle: React.CSSProperties | undefined = hideOnScrollEnabled
    ? {
        position: "absolute",
        // Break out of the column padding so the white strip is the full page width,
        // including the side gutters and the safe-area padding below the composer.
        left: "-1rem",
        right: "-1rem",
        bottom: 0,
        zIndex: 10,
        margin: 0,
        width: "auto",
        backgroundColor: "#fff",
        paddingLeft: "1rem",
        paddingRight: "1rem",
        transform: followUpHidden ? "translateY(100%)" : "translateY(0)",
        transition: reduceMotion ? "none" : "transform 300ms ease-out",
        pointerEvents: followUpHidden ? "none" : "auto",
      }
    : undefined;

  // Render the chat input interface
  return (
    <div
      ref={barRef}
      data-testid="follow-up-bar"
      data-hidden={followUpHidden ? "true" : "false"}
      aria-hidden={followUpHidden ? true : undefined}
      className={`${styles.center} w-full px-2 md:px-0 ${shouldShowSuggestions ? "mt-0" : "mt-2 md:mt-4"} ${
        hideOnScrollEnabled ? "![padding-bottom:calc(1rem+env(safe-area-inset-bottom))]" : ""
      }`}
      style={mobileBarStyle}
    >
      <div className="w-full">
        <form onSubmit={onSubmit}>
          {/* Temporary session indicator - hidden on mobile to save screen real estate (primary banner is in index.tsx) */}
          {temporarySession && (
            <div className="hidden md:flex items-center justify-center mb-3 px-3 py-2 bg-purple-100 border border-purple-300 rounded-lg">
              <span className="material-icons text-purple-600 text-lg mr-2">lock</span>
              <span className="text-purple-800 text-sm font-medium">
                Temporary Session Active
                <button
                  onClick={onTemporarySessionChange}
                  className="ml-2 px-2 py-1 text-xs bg-purple-200 hover:bg-purple-300 text-purple-800 rounded border border-purple-300 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  disabled={!onTemporarySessionChange}
                >
                  End
                </button>
              </span>
            </div>
          )}

          {/* Suggested queries section - above input */}
          {!isLoadingQueries && showSuggestedQueries && (suggestedQueries.length > 0 || categorizedQueries) && (
            <div className="w-full mb-4">
              <SuggestedQueries
                queries={suggestedQueries}
                onQueryClick={onQueryClick}
                isLoading={loading}
                isMobile={isMobile}
                siteConfig={siteConfig}
                categorizedQueries={categorizedQueries}
              />
            </div>
          )}

          {/* Input container with textarea and options row */}
          <div className="mb-4 border border-gray-300 rounded-xl overflow-hidden">
            {/* Input textarea and submit button */}
            <div className="relative">
              <label htmlFor="userInput" className="sr-only">
                Chat message
              </label>
              <textarea
                onKeyDown={onEnter}
                onFocus={() => setIsFocused(true)}
                onBlur={() => setIsFocused(false)}
                onChange={(e) => {
                  handleInputChange(e);
                  adjustTextAreaHeight();
                }}
                value={input}
                ref={textAreaRef}
                autoFocus={false}
                rows={1}
                maxLength={4000}
                id="userInput"
                name="userInput"
                aria-label="Chat message"
                placeholder={disabled ? "View-only mode" : hasInteracted ? "" : placeholderText}
                disabled={disabled}
                className={`w-full p-3 pr-12 resize-none focus:outline-none min-h-[48px] overflow-hidden border-0 ${
                  disabled ? "bg-gray-100 cursor-not-allowed" : ""
                }`}
                style={{ height: "auto" }}
              />
              <button
                type="submit"
                disabled={disabled}
                aria-label={loading ? "Stop generating" : "Send message"}
                className={`absolute right-3 top-1/2 transform -translate-y-1/2 p-2 rounded-xl flex items-center justify-center w-8 h-8 ${
                  disabled ? "bg-gray-400 text-gray-600 cursor-not-allowed" : "bg-blue-500 text-white hover:bg-blue-600"
                }`}
              >
                {loading ? (
                  <span className="material-icons text-lg leading-none" aria-hidden="true">
                    stop
                  </span>
                ) : (
                  <span className="material-icons text-lg leading-none" aria-hidden="true">
                    arrow_upward
                  </span>
                )}
              </button>
            </div>

            {/* Options row inside input box */}
            <div className="flex flex-wrap gap-2 items-center px-3 py-2">
              {/* Source scope picker */}
              {siteConfig?.enableTitleScopeSelection && (
                <TitleScopePicker
                  disabled={disabled || loading}
                  value={selectedTitleScope}
                  onChange={setSelectedTitleScope}
                  externalSuggestions={titleScopeSuggestions}
                  externalError={titleScopeError}
                />
              )}

              {/* Content Filters - media types, authors, libraries, extra sources */}
              {showAdvancedDrawer ? (
                <>
                  <button
                    ref={advancedToggleRef}
                    type="button"
                    data-testid="advanced-filters-toggle"
                    aria-expanded={advancedFiltersOpen}
                    aria-controls="advanced-filters-panel"
                    aria-label={filtersModified ? "Advanced, filters differ from defaults" : "Advanced"}
                    onClick={toggleAdvancedFilters}
                    onKeyDown={handleAdvancedKeyDown}
                    className="relative flex items-center gap-1 px-2 py-1 text-sm text-gray-700 border border-gray-300 rounded-md hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    Advanced
                    {filtersModified ? (
                      <span
                        data-testid="advanced-filters-modified"
                        className="inline-block w-2 h-2 rounded-full bg-amber-400"
                        aria-hidden="true"
                      />
                    ) : null}
                    <span className="material-icons text-base" aria-hidden="true">
                      {advancedFiltersOpen ? "expand_less" : "expand_more"}
                    </span>
                  </button>
                  {advancedFiltersOpen ? (
                    <div
                      ref={advancedPanelRef}
                      id="advanced-filters-panel"
                      className="w-full overflow-y-auto"
                      style={
                        advancedPanelMaxHeight != null ? { maxHeight: `${advancedPanelMaxHeight}px` } : undefined
                      }
                      data-testid="advanced-filters-panel"
                      onKeyDown={handleAdvancedKeyDown}
                    >
                      <FilterDropdown
                        siteConfig={siteConfig}
                        mediaTypes={mediaTypes}
                        handleMediaTypeChange={handleMediaTypeChange}
                        collection={collection}
                        handleCollectionChange={handleCollectionChange}
                        selectedLibraries={selectedLibraries}
                        handleLibraryChange={handleLibraryChange}
                        sourceCount={sourceCount}
                        setSourceCount={setSourceCount}
                        variant="inline"
                      />
                    </div>
                  ) : null}
                </>
              ) : (
                <FilterDropdown
                  siteConfig={siteConfig}
                  mediaTypes={mediaTypes}
                  handleMediaTypeChange={handleMediaTypeChange}
                  collection={collection}
                  handleCollectionChange={handleCollectionChange}
                  selectedLibraries={selectedLibraries}
                  handleLibraryChange={handleLibraryChange}
                  sourceCount={sourceCount}
                  setSourceCount={setSourceCount}
                />
              )}
            </div>
          </div>

          {filterConflict && onApplyFilterConflictAction ? (
            <FilterConflictCard
              payload={filterConflict}
              onApplyAction={onApplyFilterConflictAction}
              onDismiss={onDismissFilterConflict}
            />
          ) : null}

          {/* Error display */}
          {error &&
            (isIndexError ? (
              <FirestoreIndexError error={errorMessage} isBuilding={isBuilding} className="mb-4" />
            ) : (
              <div className="bg-red-100 border border-red-400 text-red-700 px-4 py-3 rounded relative mb-4">
                {errorType === "llm_capacity" ? (
                  <>
                    <span className="block sm:inline">{error}</span>
                    {onTryAgain ? (
                      <button
                        type="button"
                        onClick={onTryAgain}
                        className="mt-2 sm:mt-0 sm:ml-3 underline font-semibold"
                      >
                        Try again
                      </button>
                    ) : null}
                  </>
                ) : (
                  <>
                    <strong className="font-bold">An error occurred: </strong>
                    <span className="block sm:inline">{error}</span>
                  </>
                )}
              </div>
            ))}
        </form>
      </div>
    </div>
  );
};
