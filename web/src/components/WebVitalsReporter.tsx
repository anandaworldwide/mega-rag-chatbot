"use client";

import { useReportWebVitals } from "next/web-vitals";
import { logWebVitalEvent } from "@/utils/client/analytics";

/**
 * Subscribe to Core Web Vitals with the Next.js 15+ API.
 * Mount this in pages/_app. The Pages export reportWebVitals no longer
 * receives TTFB, FCP, LCP, INP, or CLS.
 */
export default function WebVitalsReporter() {
  useReportWebVitals(logWebVitalEvent);
  return null;
}
