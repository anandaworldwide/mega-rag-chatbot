'use client';

import { event } from 'nextjs-google-analytics';
import { SuggestionType } from '@/types/Suggestion';

export type AnalyticsParams = Record<string, string | number | boolean>;

/** Core Web Vitals event names sent to GA4. Keep these names stable. */
export const WEB_VITAL_EVENT_NAMES = [
  'TTFB',
  'FCP',
  'LCP',
  'INP',
  'CLS',
] as const;

const WEB_VITAL_EVENT_NAME_SET = new Set<string>(WEB_VITAL_EVENT_NAMES);

export type WebVitalMetric = {
  id: string;
  name: string;
  value: number;
  rating?: string;
  navigationType?: string;
};

export const logEvent = (
  action: string,
  category: string,
  label: string,
  value?: number,
  params?: AnalyticsParams,
) => {
  if (process.env.NODE_ENV === 'development') {
    console.log(
      'skipping logEvent in dev mode',
      action,
      category,
      label,
      value,
      params,
    );
  } else {
    event(action, {
      category: category,
      label: label,
      value: value,
      ...params,
    });
  }
};

/**
 * Forward a Core Web Vital to GA4.
 * Event names stay TTFB, FCP, LCP, INP, and CLS so history stays aligned.
 * CLS is sent as an integer thousandths value, matching the old Pages helper.
 */
export const logWebVitalEvent = (metric: WebVitalMetric) => {
  if (!WEB_VITAL_EVENT_NAME_SET.has(metric.name)) {
    return;
  }
  const params: AnalyticsParams = { nonInteraction: true };
  if (metric.rating) {
    params.rating = metric.rating;
  }
  if (metric.navigationType) {
    params.navigation_type = metric.navigationType;
  }
  logEvent(
    metric.name,
    'Web Vitals',
    metric.id,
    Math.round(metric.name === 'CLS' ? metric.value * 1000 : metric.value),
    params,
  );
};

/** Log a guided-workflow event with a GA4-queryable task_id parameter. */
export const logTaskEvent = (
  action: string,
  taskId: string,
  value?: number,
) => {
  logEvent(action, 'Tasks', taskId, value, { task_id: taskId });
};

/** Log a follow-up suggestion pill click with a GA4-queryable suggestion_type (deeper | apply | broader). */
export const logSuggestionPillClick = (
  suggestionType: SuggestionType,
  text: string,
  position: number,
) => {
  logEvent('suggestion_pill_click', 'Engagement', text, position, {
    suggestion_type: suggestionType,
  });
};

/** Log when a follow-up suggestion lane is shown (once per answer's suggestion set). */
export const logSuggestionPillLaneShown = (
  suggestionType: SuggestionType,
  pillCount: number,
) => {
  logEvent('suggestion_pill_shown', 'Engagement', suggestionType, pillCount, {
    suggestion_type: suggestionType,
    pill_count: pillCount,
  });
};
