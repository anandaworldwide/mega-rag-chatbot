import {
  logEvent,
  logSuggestionPillClick,
  logSuggestionPillLaneShown,
  logWebVitalEvent,
  resetWebVitalQueueForTests,
} from "@/utils/client/analytics";
import { event } from "nextjs-google-analytics";

// Mock nextjs-google-analytics
jest.mock("nextjs-google-analytics", () => ({
  event: jest.fn(),
}));

describe("analytics utils", () => {
  const consoleSpy = jest.spyOn(console, "log").mockImplementation();
  const originalEnv = { ...process.env };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
    resetWebVitalQueueForTests();
    delete (window as Window & { gtag?: unknown }).gtag;
  });

  afterAll(() => {
    consoleSpy.mockRestore();
    Object.defineProperty(process, "env", {
      value: originalEnv,
      writable: true,
    });
  });

  it("logs to console in development mode", () => {
    Object.defineProperty(process, "env", {
      value: { ...originalEnv, NODE_ENV: "development" },
      writable: true,
    });

    logEvent("test_action", "test_category", "test_label", 123);

    expect(consoleSpy).toHaveBeenCalledWith(
      "skipping logEvent in dev mode",
      "test_action",
      "test_category",
      "test_label",
      123,
      undefined
    );
    expect(event).not.toHaveBeenCalled();
  });

  it("sends event to Google Analytics in production mode", () => {
    Object.defineProperty(process, "env", {
      value: { ...originalEnv, NODE_ENV: "production" },
      writable: true,
    });

    logEvent("test_action", "test_category", "test_label", 123);

    expect(event).toHaveBeenCalledWith("test_action", {
      category: "test_category",
      label: "test_label",
      value: 123,
    });
    expect(consoleSpy).not.toHaveBeenCalled();
  });

  it("handles events without value parameter", () => {
    Object.defineProperty(process, "env", {
      value: { ...originalEnv, NODE_ENV: "production" },
      writable: true,
    });

    logEvent("test_action", "test_category", "test_label");

    expect(event).toHaveBeenCalledWith("test_action", {
      category: "test_category",
      label: "test_label",
      value: undefined,
    });
  });

  it("forwards optional GA4 event parameters", () => {
    Object.defineProperty(process, "env", {
      value: { ...originalEnv, NODE_ENV: "production" },
      writable: true,
    });

    logEvent("task_popover_submit", "Tasks", "research", undefined, {
      task_id: "research",
    });

    expect(event).toHaveBeenCalledWith("task_popover_submit", {
      category: "Tasks",
      label: "research",
      value: undefined,
      task_id: "research",
    });
  });

  it("logs suggestion pill clicks with suggestion_type for GA4 filtering", () => {
    Object.defineProperty(process, "env", {
      value: { ...originalEnv, NODE_ENV: "production" },
      writable: true,
    });

    logSuggestionPillClick("apply", "A morning practice for this?", 0);

    expect(event).toHaveBeenCalledWith("suggestion_pill_click", {
      category: "Engagement",
      label: "A morning practice for this?",
      value: 0,
      suggestion_type: "apply",
    });
  });

  it("logs suggestion pill lane impressions with suggestion_type and pill_count", () => {
    Object.defineProperty(process, "env", {
      value: { ...originalEnv, NODE_ENV: "production" },
      writable: true,
    });

    logSuggestionPillLaneShown("apply", 2);

    expect(event).toHaveBeenCalledWith("suggestion_pill_shown", {
      category: "Engagement",
      label: "apply",
      value: 2,
      suggestion_type: "apply",
      pill_count: 2,
    });
  });

  it("forwards a Core Web Vital to the GA4 helper with name, value, id, rating, and navigation type", () => {
    Object.defineProperty(process, "env", {
      value: { ...originalEnv, NODE_ENV: "production" },
      writable: true,
    });
    (window as Window & { gtag: () => void }).gtag = jest.fn();

    logWebVitalEvent({
      id: "v3-ttfb-1",
      name: "TTFB",
      value: 412.6,
      rating: "good",
      navigationType: "navigate",
    });

    expect(event).toHaveBeenCalledWith("TTFB", {
      category: "Web Vitals",
      label: "v3-ttfb-1",
      value: 413,
      rating: "good",
      navigation_type: "navigate",
      nonInteraction: true,
    });
  });

  it("sends CLS as an integer thousandths value", () => {
    Object.defineProperty(process, "env", {
      value: { ...originalEnv, NODE_ENV: "production" },
      writable: true,
    });
    (window as Window & { gtag: () => void }).gtag = jest.fn();

    logWebVitalEvent({
      id: "v3-cls-1",
      name: "CLS",
      value: 0.1234,
      rating: "needs-improvement",
      navigationType: "reload",
    });

    expect(event).toHaveBeenCalledWith("CLS", {
      category: "Web Vitals",
      label: "v3-cls-1",
      value: 123,
      rating: "needs-improvement",
      navigation_type: "reload",
      nonInteraction: true,
    });
  });

  it("does not forward Next.js custom metrics as Web Vitals events", () => {
    Object.defineProperty(process, "env", {
      value: { ...originalEnv, NODE_ENV: "production" },
      writable: true,
    });
    (window as Window & { gtag: () => void }).gtag = jest.fn();

    logWebVitalEvent({
      id: "custom-1",
      name: "Next.js-hydration",
      value: 80,
    });

    expect(event).not.toHaveBeenCalled();
  });

  it("queues an early metric when gtag is absent and sends it when gtag appears", () => {
    jest.useFakeTimers();
    Object.defineProperty(process, "env", {
      value: { ...originalEnv, NODE_ENV: "production" },
      writable: true,
    });

    logWebVitalEvent({
      id: "v3-ttfb-early",
      name: "TTFB",
      value: 120.4,
      rating: "good",
      navigationType: "navigate",
    });

    expect(event).not.toHaveBeenCalled();

    (window as Window & { gtag: () => void }).gtag = jest.fn();
    jest.advanceTimersByTime(50);

    expect(event).toHaveBeenCalledTimes(1);
    expect(event).toHaveBeenCalledWith("TTFB", {
      category: "Web Vitals",
      label: "v3-ttfb-early",
      value: 120,
      rating: "good",
      navigation_type: "navigate",
      nonInteraction: true,
    });
  });
});
