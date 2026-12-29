// This component renders an audio player with play/pause controls, a seek bar,
// and time display. It supports lazy loading and handles audio playback states.

import React, { useEffect, useState, useCallback, useRef } from "react";
import { useAudioPlayer } from "@/hooks/useAudioPlayer";
import { useAudioContext } from "@/contexts/AudioContext";
import { logEvent } from "@/utils/client/analytics";
import { getCachedSecureAudioUrl } from "@/utils/client/getSecureAudioUrl";
import { generateSourceDeepLink, generateSourceId, getCitationSourceHref } from "@/utils/client/sourceUtils";
import { Document } from "@langchain/core/documents";
import { DocMetadata } from "@/types/DocMetadata";
import {
  beginAudioUrlFetchAttempt,
  completeAudioUrlFetchAttempt,
  forEachAudioUrlFetchUiHandler,
  getAudioUrlFetchEpoch,
  getAudioUrlFetchGuardState,
  getRetryAfterMs,
  registerAudioUrlFetchUiHandler,
  scheduleAudioUrlFetchRetry,
} from "@/utils/client/audioUrlFetchGuard";

const RATE_LIMIT_COOLDOWN_MS = 10 * 1000;

function getUrlErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "Failed to load audio";
  if (message === "Audio file not found" || /\b404\b/.test(message)) {
    return "Audio file not found";
  }
  if (message.includes("Too many requests") || /\b429\b/.test(message)) {
    return "Too many requests, wait a moment";
  }
  if (error instanceof TypeError) {
    return "Unable to load audio";
  }
  return message;
}

interface AudioPlayerProps {
  src: string;
  startTime: number;
  audioId: string;
  /** Session retry key. Distinct from playback audioId so two citations of one file share a cap. */
  fetchKey?: string;
  lazyLoad?: boolean;
  isExpanded?: boolean;
  library?: string; // Add library property for path resolution
  docId?: string;
  sourceDoc?: Document<DocMetadata>; // Source document for deep linking
  sourceLinkCopied?: string | null; // Source ID that was copied (for visual feedback)
  onCopySourceLink?: () => void; // Callback when link is copied
  enableGlobalSpaceToggle?: boolean; // Allow spacebar to toggle play/pause (e.g., in modal overlays)
}

export function AudioPlayer({
  src,
  startTime,
  audioId,
  fetchKey,
  lazyLoad = false,
  isExpanded = false,
  library,
  docId,
  sourceDoc,
  sourceLinkCopied,
  onCopySourceLink,
  enableGlobalSpaceToggle = false,
}: AudioPlayerProps) {
  const guardKey = fetchKey || audioId;
  const [isLoaded, setIsLoaded] = useState(!lazyLoad);
  const [secureAudioUrl, setSecureAudioUrl] = useState<string | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [isLoadingUrl, setIsLoadingUrl] = useState(false);
  const [isCoolingDown, setIsCoolingDown] = useState(false);
  const rateLimitedUntilRef = useRef(0);
  const cooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { currentlyPlayingId, setCurrentlyPlayingId } = useAudioContext();
  const [error, setError] = useState<string | null>(null);

  const startRateLimitCoolDown = useCallback((waitMs: number) => {
    rateLimitedUntilRef.current = Date.now() + waitMs;
    setIsCoolingDown(true);
    if (cooldownTimerRef.current !== null) {
      clearTimeout(cooldownTimerRef.current);
    }
    cooldownTimerRef.current = setTimeout(() => {
      rateLimitedUntilRef.current = 0;
      setIsCoolingDown(false);
      cooldownTimerRef.current = null;
    }, waitMs);
  }, []);

  useEffect(() => {
    return () => {
      if (cooldownTimerRef.current !== null) {
        clearTimeout(cooldownTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    return registerAudioUrlFetchUiHandler(guardKey, {
      onSuccess: (url) => {
        setSecureAudioUrl(url);
        setUrlError(null);
        setIsLoadingUrl(false);
      },
      onFailure: ({ message }) => {
        setUrlError(message);
        setIsLoadingUrl(false);
      },
      onLoading: (loading) => {
        setIsLoadingUrl(loading);
      },
      onReset: () => {
        rateLimitedUntilRef.current = 0;
        if (cooldownTimerRef.current !== null) {
          clearTimeout(cooldownTimerRef.current);
          cooldownTimerRef.current = null;
        }
        setIsCoolingDown(false);
        setUrlError(null);
        setSecureAudioUrl(null);
        setIsLoadingUrl(false);
        setError(null);
      },
    });
  }, [guardKey]);

  // Custom hook for managing audio playback
  const {
    audioRef,
    isPlaying,
    currentTime,
    duration,
    togglePlayPause,
    setAudioTime,
    error: audioError,
    isSeeking,
  } = useAudioPlayer({
    src: secureAudioUrl, // Use secure URL instead of direct S3 URL
    startTime,
  });

  // Fetch the signed URL. Attempts are capped per fetchKey for the whole session.
  const fetchSecureAudioUrl = useCallback(async () => {
    if (!src) {
      setUrlError("No audio source provided");
      return;
    }

    // After HTTP 429, wait before a new fetch.
    if (Date.now() < rateLimitedUntilRef.current) {
      setUrlError("Too many requests, wait a moment");
      return;
    }

    const requestEpoch = getAudioUrlFetchEpoch();
    if (!beginAudioUrlFetchAttempt(guardKey)) {
      const state = getAudioUrlFetchGuardState(guardKey);
      if (state.exhausted && state.lastErrorMessage) {
        setUrlError(state.lastErrorMessage);
      }
      return;
    }

    forEachAudioUrlFetchUiHandler(guardKey, (ui) => ui.onLoading(true));

    try {
      const url = await getCachedSecureAudioUrl(src, library, docId);
      const result = completeAudioUrlFetchAttempt(guardKey, null, getUrlErrorMessage, requestEpoch);
      if (result.outcome === "stale") {
        return;
      }
      forEachAudioUrlFetchUiHandler(guardKey, (ui) => ui.onSuccess(url));
      logEvent("audio_url_fetch_success", "Engagement", audioId);
    } catch (error) {
      const result = completeAudioUrlFetchAttempt(guardKey, error, getUrlErrorMessage, requestEpoch);
      if (result.outcome === "stale") {
        return;
      }
      if (result.outcome === "retry") {
        if (result.errorCode === "429") {
          startRateLimitCoolDown(getRetryAfterMs(error) ?? RATE_LIMIT_COOLDOWN_MS);
        }
        forEachAudioUrlFetchUiHandler(guardKey, (ui) =>
          ui.onFailure({
            message: result.message,
            errorCode: result.errorCode,
            isFinal: false,
            shouldLog: false,
          })
        );
        scheduleAudioUrlFetchRetry(guardKey, result.delayMs, () => {
          void fetchSecureAudioUrl();
        });
        return;
      }
      if (result.outcome === "final") {
        if (result.errorCode === "429") {
          startRateLimitCoolDown(getRetryAfterMs(error) ?? RATE_LIMIT_COOLDOWN_MS);
        }
        forEachAudioUrlFetchUiHandler(guardKey, (ui) =>
          ui.onFailure({
            message: result.message,
            errorCode: result.errorCode,
            isFinal: true,
            shouldLog: result.shouldLog,
          })
        );
        if (result.shouldLog) {
          logEvent("audio_url_fetch_error", "Error", audioId, undefined, {
            error_code: result.errorCode,
          });
        }
        console.error("Failed to fetch secure audio URL:", error);
      }
    } finally {
      if (requestEpoch === getAudioUrlFetchEpoch()) {
        forEachAudioUrlFetchUiHandler(guardKey, (ui) => ui.onLoading(false));
      }
    }
  }, [src, library, docId, audioId, guardKey, startRateLimitCoolDown]);

  // Load the signed URL on mount or when the player opens.
  // Session guard state survives remount, so a capped failure cannot restart.
  useEffect(() => {
    const shouldLoad = !lazyLoad || isExpanded;
    if (!shouldLoad || secureAudioUrl) {
      return;
    }

    const state = getAudioUrlFetchGuardState(guardKey);
    if (state.exhausted) {
      if (state.lastErrorMessage && !urlError) {
        setUrlError(state.lastErrorMessage);
      }
      setIsLoaded(true);
      return;
    }

    if (state.inFlight || state.retryScheduled) {
      if (state.inFlight) {
        setIsLoadingUrl(true);
      } else if (state.lastErrorMessage && !urlError) {
        setUrlError(state.lastErrorMessage);
      }
      if (state.remainingRetryDelayMs > 0) {
        scheduleAudioUrlFetchRetry(guardKey, state.remainingRetryDelayMs, () => {
          void fetchSecureAudioUrl();
        });
      }
      setIsLoaded(true);
      return;
    }

    if (!isLoadingUrl && !urlError) {
      fetchSecureAudioUrl();
      setIsLoaded(true);
    }
  }, [lazyLoad, isExpanded, secureAudioUrl, isLoadingUrl, urlError, fetchSecureAudioUrl, guardKey]);

  // Pause this audio if another audio starts playing
  useEffect(() => {
    if (currentlyPlayingId && currentlyPlayingId !== audioId && isPlaying) {
      togglePlayPause();
    }
  }, [currentlyPlayingId, audioId, isPlaying, togglePlayPause]);

  // Format time in HH:MM:SS or MM:SS format
  const formatTime = (time: number) => {
    const hours = Math.floor(time / 3600);
    const minutes = Math.floor((time % 3600) / 60);
    const seconds = Math.floor(time % 60);
    return hours > 0
      ? `${hours}:${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`
      : `${minutes}:${seconds.toString().padStart(2, "0")}`;
  };

  // A play click can start one more fetch after a failure.
  const handleTogglePlayPause = useCallback(async () => {
    if (!secureAudioUrl && !isLoadingUrl) {
      await fetchSecureAudioUrl();
      return;
    }

    if (secureAudioUrl && isLoaded) {
      // Only toggle if loaded and URL exists
      if (!isPlaying) {
        setCurrentlyPlayingId(audioId);
        logEvent("play_audio", "Engagement", audioId);
      } else {
        setCurrentlyPlayingId(null);
        logEvent("pause_audio", "Engagement", audioId);
      }
      togglePlayPause();
    }
  }, [
    audioId,
    fetchSecureAudioUrl,
    isLoaded,
    isLoadingUrl,
    isPlaying,
    secureAudioUrl,
    setCurrentlyPlayingId,
    togglePlayPause,
  ]);

  // Enable spacebar play/pause when requested (e.g., modal overlay)
  useEffect(() => {
    if (!enableGlobalSpaceToggle) return;

    const handleSpaceToggle = (event: KeyboardEvent) => {
      if (event.code !== "Space" && event.key !== " " && event.key !== "Spacebar") return;

      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        const isFormControl = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON";
        if (isFormControl || target.isContentEditable) return;
      }

      event.preventDefault(); // Prevent page scroll
      handleTogglePlayPause();
    };

    window.addEventListener("keydown", handleSpaceToggle);
    return () => window.removeEventListener("keydown", handleSpaceToggle);
  }, [enableGlobalSpaceToggle, handleTogglePlayPause]);

  // Handle seek bar change
  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newTime = parseFloat(e.target.value);
    setAudioTime(newTime);
    logEvent("seek_audio", "Engagement", `${audioId}:${newTime}`);
  };

  // Handle audio playback errors (from useAudioPlayer hook)
  useEffect(() => {
    if (audioError) {
      logEvent("audio_playback_error", "Error", `${audioId}:${audioError}`);
    }
  }, [audioError, audioId]);

  // Handle download button click
  const handleDownload = () => {
    if (secureAudioUrl) {
      // Pause playback if currently playing
      if (isPlaying) {
        togglePlayPause();
        setCurrentlyPlayingId(null);
      }

      // Create a temporary link element for secure download (mobile Safari compatible)
      const link = document.createElement("a");
      link.href = secureAudioUrl;
      link.download = src || "audio.mp3";
      link.target = "_blank"; // Open download in new tab
      link.rel = "noopener noreferrer"; // Security best practice
      link.style.display = "none";

      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      // Log the download attempt
      logEvent("download_audio", "Engagement", audioId);
    }
  };

  // Local state for link copy feedback
  const [localLinkCopied, setLocalLinkCopied] = useState(false);

  // Handle copy source link button click
  const handleCopySourceLink = async () => {
    if (!docId || !sourceDoc) {
      return;
    }

    try {
      const deepLink = generateSourceDeepLink(docId, sourceDoc);
      await navigator.clipboard.writeText(deepLink);
      logEvent("copy_source_link", "Engagement", audioId);

      // Show local feedback immediately
      setLocalLinkCopied(true);

      // Clear feedback after 1.5 seconds
      setTimeout(() => {
        setLocalLinkCopied(false);
      }, 1500);

      // Notify parent component (for any other purposes)
      if (onCopySourceLink) {
        onCopySourceLink();
      }
    } catch (error) {
      console.error("Failed to copy source link:", error);
      logEvent("copy_source_link_error", "Error", audioId);
    }
  };

  // Determine if this source link was copied (for visual feedback)
  // Use local state for immediate feedback, fallback to parent state
  const sourceId = sourceDoc ? generateSourceId(sourceDoc) : null;
  const isLinkCopied = localLinkCopied || sourceLinkCopied === sourceId;

  const hasPlaybackError = !!error || !!audioError;
  const fetchGuard = getAudioUrlFetchGuardState(guardKey);
  const isPlayDisabled =
    isLoadingUrl || isSeeking || hasPlaybackError || isCoolingDown || (!!urlError && fetchGuard.exhausted);
  const isDisabled = !secureAudioUrl || isPlayDisabled || !!urlError;
  const sourceHref = getCitationSourceHref(sourceDoc);

  return (
    <div className="audio-player bg-gray-100 rounded-xl w-full md:w-1/2">
      <audio
        ref={audioRef}
        preload="metadata"
        onLoadedMetadata={() => {
          setAudioTime(startTime);
          logEvent("audio_loaded", "Engagement", audioId);
        }}
        onEnded={() => logEvent("audio_completed", "Engagement", audioId)}
        onError={() => {
          setError("Failed to load audio. Please try again.");
          logEvent("audio_load_error", "Error", audioId);
        }}
      />

      {/* Error display */}
      {error && <div className="text-red-500 mb-1 text-sm px-2">{error}</div>}
      {audioError && <div className="text-red-500 mb-1 text-sm px-2">{audioError}</div>}
      {urlError && (
        <div className="text-red-500 mb-1 text-sm px-2" role="alert">
          Audio access error: {urlError}
          {sourceHref ? (
            <>
              {" "}
              <a
                href={sourceHref}
                target="_blank"
                rel="noopener noreferrer"
                className="underline text-blue-600 hover:text-blue-800"
              >
                Open source
              </a>
            </>
          ) : null}
        </div>
      )}

      {/* Loading indicator */}
      {isLoadingUrl && (
        <div className="text-blue-500 mb-1 text-sm px-2 flex items-center">
          <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-500 mr-2"></div>
          Loading audio...
        </div>
      )}

      <div className="flex items-center justify-between px-2">
        <button
          onClick={handleTogglePlayPause}
          className={`text-blue-500 p-1 rounded-full hover:bg-blue-100 focus:outline-none ${
            isPlayDisabled ? "opacity-50 cursor-not-allowed" : ""
          }`}
          disabled={isPlayDisabled}
          aria-label={isPlaying ? "Pause audio" : "Play audio"}
        >
          <span className="material-icons text-2xl">
            {isLoadingUrl ? "hourglass_empty" : isPlaying ? "pause" : "play_arrow"}
          </span>
        </button>
        <div className="text-xs">
          {formatTime(currentTime)} / {formatTime(duration)}
        </div>
        <div className="flex items-center gap-1">
          {docId && sourceDoc && (
            <button
              onClick={handleCopySourceLink}
              className={`p-1 rounded-full hover:bg-gray-200 focus:outline-none ${
                isDisabled ? "opacity-50 cursor-not-allowed" : ""
              } ${isLinkCopied ? "text-black" : "text-gray-500"}`}
              disabled={isDisabled}
              aria-label="Copy source link"
              title="Copy link to this source"
            >
              <span className="material-icons text-2xl">{isLinkCopied ? "check" : "link"}</span>
            </button>
          )}
          <button
            onClick={handleDownload}
            className={`text-gray-500 p-1 rounded-full hover:bg-gray-200 focus:outline-none ${
              isDisabled ? "opacity-50 cursor-not-allowed" : ""
            }`}
            disabled={isDisabled}
            aria-label="Download audio"
          >
            <span className="material-icons text-2xl">download</span>
          </button>
        </div>
      </div>
      <div className="px-2 pb-2">
        <input
          type="range"
          min={0}
          max={duration}
          value={currentTime}
          onChange={handleSeek}
          className="w-full"
          disabled={isDisabled}
          aria-label="Audio playback position"
        />
      </div>
    </div>
  );
}
