import React, { useEffect, useRef } from "react";
import { TypedSuggestion, SuggestionType } from "@/types/Suggestion";
import { logSuggestionPillLaneShown } from "@/utils/client/analytics";

interface SuggestionPillsProps {
  suggestions: TypedSuggestion[];
  onSuggestionClick: (suggestion: TypedSuggestion, position: number) => void;
  loading?: boolean;
}

const LANE_LABELS: Record<SuggestionType, string> = {
  deeper: "Go deeper",
  apply: "Take into daily life",
  broader: "Go broader",
};

const LANE_ICONS: Record<SuggestionType, string> = {
  deeper: "keyboard_double_arrow_down",
  apply: "self_improvement",
  broader: "explore",
};

const LANE_ORDER: SuggestionType[] = ["deeper", "apply", "broader"];
const LANE_LIMITS: Record<SuggestionType, number> = {
  deeper: 2,
  apply: 1,
  broader: 1,
};

function selectDisplaySuggestions(suggestions: TypedSuggestion[]): TypedSuggestion[] {
  return LANE_ORDER.flatMap((type) =>
    suggestions.filter((suggestion) => suggestion.type === type).slice(0, LANE_LIMITS[type])
  );
}

function countByLane(suggestions: TypedSuggestion[]): Array<{ type: SuggestionType; count: number }> {
  return LANE_ORDER.flatMap((type) => {
    const count = suggestions.filter((suggestion) => suggestion.type === type).length;
    return count > 0 ? [{ type, count }] : [];
  });
}

const SuggestionPills: React.FC<SuggestionPillsProps> = ({ suggestions, onSuggestionClick, loading = false }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const loggedKeyRef = useRef<string>("");
  const displaySuggestions = selectDisplaySuggestions(suggestions);
  const suggestionKey = displaySuggestions.map((suggestion) => suggestion.id).join(",");

  useEffect(() => {
    if (displaySuggestions.length === 0) {
      return;
    }

    let cancelled = false;
    const lanes = countByLane(displaySuggestions);

    const logImpressions = () => {
      if (cancelled || loggedKeyRef.current === suggestionKey) {
        return;
      }
      loggedKeyRef.current = suggestionKey;
      lanes.forEach(({ type, count }) => {
        logSuggestionPillLaneShown(type, count);
      });
    };

    if (typeof IntersectionObserver === "undefined") {
      logImpressions();
      return;
    }

    const node = containerRef.current;
    if (!node) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const isHalfVisible = entries.some((entry) => entry.isIntersecting && entry.intersectionRatio >= 0.5);
        if (isHalfVisible) {
          logImpressions();
          observer.disconnect();
        }
      },
      { threshold: 0.5 }
    );

    observer.observe(node);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [suggestionKey]); // eslint-disable-line react-hooks/exhaustive-deps -- log once per suggestion set when 50% visible

  if (displaySuggestions.length === 0) {
    return null;
  }

  return (
    <div ref={containerRef} className="mt-4 flex flex-wrap gap-2" data-testid="suggestion-pills">
      {displaySuggestions.map((suggestion, position) => (
        <button
          key={suggestion.id}
          onClick={() => onSuggestionClick(suggestion, position)}
          disabled={loading}
          className={`
            inline-flex items-center min-h-[44px] max-w-full px-3 py-2 rounded-xl text-sm font-medium text-left
            bg-gray-100 text-gray-700 border border-gray-200
            hover:bg-gray-200 hover:border-gray-300 hover:text-gray-900
            active:bg-gray-300 active:border-gray-400
            transition-all duration-150 ease-in-out
            disabled:opacity-50 disabled:cursor-not-allowed
            focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-1
          `}
          title={LANE_LABELS[suggestion.type]}
        >
          <span className="material-icons text-gray-500 mr-1.5 text-sm shrink-0" aria-hidden="true">
            {LANE_ICONS[suggestion.type]}
          </span>
          <span className="sr-only">{LANE_LABELS[suggestion.type]}: </span>
          {suggestion.text}
        </button>
      ))}
    </div>
  );
};

export default SuggestionPills;
