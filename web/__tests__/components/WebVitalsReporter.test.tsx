import { render } from "@testing-library/react";
import WebVitalsReporter from "@/components/WebVitalsReporter";
import { logWebVitalEvent } from "@/utils/client/analytics";

const mockUseReportWebVitals = jest.fn();

jest.mock("next/web-vitals", () => ({
  useReportWebVitals: (callback: unknown) => mockUseReportWebVitals(callback),
}));

jest.mock("@/utils/client/analytics", () => ({
  logWebVitalEvent: jest.fn(),
}));

describe("WebVitalsReporter", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("forwards a reported metric to the GA4 helper with the hook callback", () => {
    render(<WebVitalsReporter />);

    expect(mockUseReportWebVitals).toHaveBeenCalledWith(logWebVitalEvent);

    const reportedMetric = {
      id: "v3-lcp-1",
      name: "LCP",
      value: 1800.4,
      rating: "good",
      navigationType: "navigate",
    };
    mockUseReportWebVitals.mock.calls[0][0](reportedMetric);

    expect(logWebVitalEvent).toHaveBeenCalledWith(reportedMetric);
  });

  it("keeps the same hook callback on re-render so metrics are not double-sent", () => {
    const { rerender } = render(<WebVitalsReporter />);
    rerender(<WebVitalsReporter />);

    expect(mockUseReportWebVitals).toHaveBeenCalledTimes(2);
    expect(mockUseReportWebVitals.mock.calls[0][0]).toBe(logWebVitalEvent);
    expect(mockUseReportWebVitals.mock.calls[1][0]).toBe(logWebVitalEvent);

    const reportedMetric = {
      id: "v3-inp-1",
      name: "INP",
      value: 48,
      rating: "good",
      navigationType: "navigate",
    };
    mockUseReportWebVitals.mock.calls[0][0](reportedMetric);
    expect(logWebVitalEvent).toHaveBeenCalledTimes(1);
    expect(logWebVitalEvent).toHaveBeenCalledWith(reportedMetric);
  });
});
