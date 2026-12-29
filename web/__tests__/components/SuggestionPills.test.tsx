import React from "react";
import { render, screen, fireEvent, within } from "@testing-library/react";
import SuggestionPills from "@/components/SuggestionPills";
import { TypedSuggestion } from "@/types/Suggestion";
import { logSuggestionPillLaneShown } from "@/utils/client/analytics";

jest.mock("@/utils/client/analytics", () => ({
  logSuggestionPillLaneShown: jest.fn(),
}));

type ObserverRecord = {
  callback: IntersectionObserverCallback;
  options?: IntersectionObserverInit;
  observe: jest.Mock;
  disconnect: jest.Mock;
};

function installMockIntersectionObserver() {
  const observers: ObserverRecord[] = [];

  class MockIntersectionObserver {
    callback: IntersectionObserverCallback;
    options?: IntersectionObserverInit;
    observe = jest.fn();
    unobserve = jest.fn();
    disconnect = jest.fn();

    constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      this.callback = callback;
      this.options = options;
      observers.push({
        callback,
        options,
        observe: this.observe,
        disconnect: this.disconnect,
      });
    }
  }

  Object.defineProperty(window, "IntersectionObserver", {
    writable: true,
    configurable: true,
    value: MockIntersectionObserver,
  });

  return observers;
}

function triggerIntersection(observers: ObserverRecord[], ratio: number) {
  observers.forEach(({ callback }) => {
    callback(
      [
        {
          isIntersecting: ratio >= 0.5,
          intersectionRatio: ratio,
        } as IntersectionObserverEntry,
      ],
      {} as IntersectionObserver
    );
  });
}

function pillAccessibleText(button: HTMLElement): string {
  const lane = button.querySelector(".sr-only")?.textContent ?? "";
  const visible = Array.from(button.childNodes)
    .filter((node) => node.nodeType === Node.TEXT_NODE)
    .map((node) => node.textContent ?? "")
    .join("");
  return `${lane}${visible}`;
}

describe("SuggestionPills", () => {
  const mockOnSuggestionClick = jest.fn();
  let observers: ObserverRecord[];

  beforeEach(() => {
    jest.clearAllMocks();
    observers = installMockIntersectionObserver();
  });

  it("renders nothing when suggestions array is empty", () => {
    const { container } = render(<SuggestionPills suggestions={[]} onSuggestionClick={mockOnSuggestionClick} />);
    expect(container.firstChild).toBeNull();
  });

  it("renders one row of 2 deeper, 1 apply, and 1 broader pills in that order", () => {
    const suggestions: TypedSuggestion[] = [
      { id: "d1", text: "What are specific examples?", type: "deeper" },
      { id: "d2", text: "How does this work?", type: "deeper" },
      { id: "d3", text: "Extra deeper pill", type: "deeper" },
      { id: "a1", text: "A morning practice for this?", type: "apply" },
      { id: "a2", text: "What if I forget?", type: "apply" },
      { id: "b1", text: "Related topics?", type: "broader" },
      { id: "b2", text: "What else should I know?", type: "broader" },
    ];

    render(<SuggestionPills suggestions={suggestions} onSuggestionClick={mockOnSuggestionClick} />);

    const buttons = within(screen.getByTestId("suggestion-pills")).getAllByRole("button");
    expect(buttons).toHaveLength(4);
    expect(buttons.map((button) => pillAccessibleText(button))).toEqual([
      "Go deeper: What are specific examples?",
      "Go deeper: How does this work?",
      "Take into daily life: A morning practice for this?",
      "Go broader: Related topics?",
    ]);
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(screen.queryByText("Extra deeper pill")).not.toBeInTheDocument();
    expect(screen.queryByText("What if I forget?")).not.toBeInTheDocument();
    expect(screen.queryByText("What else should I know?")).not.toBeInTheDocument();
  });

  it("renders fewer pills when a lane is empty", () => {
    const suggestions: TypedSuggestion[] = [
      { id: "1", text: "Specific examples?", type: "deeper" },
      { id: "2", text: "Related topics?", type: "broader" },
    ];

    render(<SuggestionPills suggestions={suggestions} onSuggestionClick={mockOnSuggestionClick} />);

    const buttons = within(screen.getByTestId("suggestion-pills")).getAllByRole("button");
    expect(buttons).toHaveLength(2);
    expect(buttons.map((button) => pillAccessibleText(button))).toEqual([
      "Go deeper: Specific examples?",
      "Go broader: Related topics?",
    ]);
    expect(screen.queryByText("Take into daily life", { exact: false })).not.toBeInTheDocument();
  });

  it("names each lane with an icon title and accessible label", () => {
    const suggestions: TypedSuggestion[] = [
      { id: "1", text: "Specific examples?", type: "deeper" },
      { id: "2", text: "A morning practice for this?", type: "apply" },
      { id: "3", text: "Related topics?", type: "broader" },
    ];

    render(<SuggestionPills suggestions={suggestions} onSuggestionClick={mockOnSuggestionClick} />);

    const buttons = within(screen.getByTestId("suggestion-pills")).getAllByRole("button");
    expect(buttons[0]).toHaveAttribute("title", "Go deeper");
    expect(buttons[1]).toHaveAttribute("title", "Take into daily life");
    expect(buttons[2]).toHaveAttribute("title", "Go broader");
    expect(buttons[0].querySelector(".material-icons")).toHaveTextContent("keyboard_double_arrow_down");
    expect(buttons[1].querySelector(".material-icons")).toHaveTextContent("self_improvement");
    expect(buttons[2].querySelector(".material-icons")).toHaveTextContent("explore");
  });

  it("omits whitespace-nowrap so pills wrap and keeps a 44px tap target", () => {
    const suggestions: TypedSuggestion[] = [{ id: "1", text: "What are examples?", type: "deeper" }];

    render(<SuggestionPills suggestions={suggestions} onSuggestionClick={mockOnSuggestionClick} />);

    const row = screen.getByTestId("suggestion-pills");
    expect(row.className).toMatch(/flex-wrap/);
    expect(row.className).not.toMatch(/whitespace-nowrap/);

    const button = screen.getByRole("button");
    expect(button.className).toMatch(/min-h-\[44px\]/);
    expect(button.className).not.toMatch(/whitespace-nowrap/);
  });

  it("calls onSuggestionClick with single-row positions", () => {
    const suggestions: TypedSuggestion[] = [
      { id: "1", text: "What are examples?", type: "deeper" },
      { id: "2", text: "How does this work?", type: "deeper" },
      { id: "3", text: "A morning practice for this?", type: "apply" },
      { id: "4", text: "Related topics?", type: "broader" },
    ];

    render(<SuggestionPills suggestions={suggestions} onSuggestionClick={mockOnSuggestionClick} />);

    fireEvent.click(screen.getByText("How does this work?"));
    expect(mockOnSuggestionClick).toHaveBeenCalledWith({ id: "2", text: "How does this work?", type: "deeper" }, 1);

    fireEvent.click(screen.getByText("A morning practice for this?"));
    expect(mockOnSuggestionClick).toHaveBeenCalledWith(
      { id: "3", text: "A morning practice for this?", type: "apply" },
      2
    );

    fireEvent.click(screen.getByText("Related topics?"));
    expect(mockOnSuggestionClick).toHaveBeenCalledWith({ id: "4", text: "Related topics?", type: "broader" }, 3);
  });

  it("keeps click positions in the remaining row when a lane is empty", () => {
    const suggestions: TypedSuggestion[] = [
      { id: "1", text: "Specific examples?", type: "deeper" },
      { id: "2", text: "Related topics?", type: "broader" },
    ];

    render(<SuggestionPills suggestions={suggestions} onSuggestionClick={mockOnSuggestionClick} />);

    fireEvent.click(screen.getByText("Related topics?"));
    expect(mockOnSuggestionClick).toHaveBeenCalledWith({ id: "2", text: "Related topics?", type: "broader" }, 1);
  });

  it("disables buttons when loading is true", () => {
    const suggestions: TypedSuggestion[] = [{ id: "1", text: "What are examples?", type: "deeper" }];

    render(<SuggestionPills suggestions={suggestions} onSuggestionClick={mockOnSuggestionClick} loading={true} />);

    expect(screen.getByRole("button")).toBeDisabled();
  });

  it("does not log impressions on mount before intersection", () => {
    const suggestions: TypedSuggestion[] = [
      { id: "1", text: "Specific examples?", type: "deeper" },
      { id: "2", text: "A morning practice for this?", type: "apply" },
      { id: "3", text: "Related topics?", type: "broader" },
    ];

    render(<SuggestionPills suggestions={suggestions} onSuggestionClick={mockOnSuggestionClick} />);

    expect(observers[0]?.options).toEqual({ threshold: 0.5 });
    expect(logSuggestionPillLaneShown).not.toHaveBeenCalled();
  });

  it("logs lane impression events once when the row is at least 50% visible", () => {
    const suggestions: TypedSuggestion[] = [
      { id: "1", text: "Specific examples?", type: "deeper" },
      { id: "2", text: "How does this work?", type: "deeper" },
      { id: "3", text: "A morning practice for this?", type: "apply" },
      { id: "4", text: "Related topics?", type: "broader" },
    ];

    render(<SuggestionPills suggestions={suggestions} onSuggestionClick={mockOnSuggestionClick} />);

    triggerIntersection(observers, 0.4);
    expect(logSuggestionPillLaneShown).not.toHaveBeenCalled();

    triggerIntersection(observers, 0.5);
    expect(logSuggestionPillLaneShown).toHaveBeenCalledTimes(3);
    expect(logSuggestionPillLaneShown).toHaveBeenCalledWith("deeper", 2);
    expect(logSuggestionPillLaneShown).toHaveBeenCalledWith("apply", 1);
    expect(logSuggestionPillLaneShown).toHaveBeenCalledWith("broader", 1);

    triggerIntersection(observers, 0.9);
    expect(logSuggestionPillLaneShown).toHaveBeenCalledTimes(3);
  });

  it("logs impressions only once per answer when the same set stays mounted", () => {
    const suggestions: TypedSuggestion[] = [
      { id: "1", text: "Specific examples?", type: "deeper" },
      { id: "2", text: "Related topics?", type: "broader" },
    ];

    const { rerender } = render(
      <SuggestionPills suggestions={suggestions} onSuggestionClick={mockOnSuggestionClick} />
    );
    triggerIntersection(observers, 0.5);
    expect(logSuggestionPillLaneShown).toHaveBeenCalledTimes(2);

    rerender(<SuggestionPills suggestions={suggestions} onSuggestionClick={mockOnSuggestionClick} />);
    triggerIntersection(observers, 0.8);
    expect(logSuggestionPillLaneShown).toHaveBeenCalledTimes(2);
  });

  it("logs impressions again for a new answer suggestion set", () => {
    const first: TypedSuggestion[] = [{ id: "1", text: "Specific examples?", type: "deeper" }];
    const second: TypedSuggestion[] = [{ id: "2", text: "A later follow-up?", type: "deeper" }];

    const { rerender } = render(<SuggestionPills suggestions={first} onSuggestionClick={mockOnSuggestionClick} />);
    triggerIntersection(observers, 0.5);
    expect(logSuggestionPillLaneShown).toHaveBeenCalledTimes(1);

    rerender(<SuggestionPills suggestions={second} onSuggestionClick={mockOnSuggestionClick} />);
    triggerIntersection(observers, 0.5);
    expect(logSuggestionPillLaneShown).toHaveBeenCalledTimes(2);
    expect(logSuggestionPillLaneShown).toHaveBeenLastCalledWith("deeper", 1);
  });

  it("falls back to logging once on mount when IntersectionObserver is missing", () => {
    Object.defineProperty(window, "IntersectionObserver", {
      writable: true,
      configurable: true,
      value: undefined,
    });

    const suggestions: TypedSuggestion[] = [
      { id: "1", text: "Specific examples?", type: "deeper" },
      { id: "2", text: "Related topics?", type: "broader" },
    ];

    render(<SuggestionPills suggestions={suggestions} onSuggestionClick={mockOnSuggestionClick} />);

    expect(logSuggestionPillLaneShown).toHaveBeenCalledTimes(2);
    expect(logSuggestionPillLaneShown).toHaveBeenCalledWith("deeper", 1);
    expect(logSuggestionPillLaneShown).toHaveBeenCalledWith("broader", 1);
  });

  it("handles suggestions with sourceDocId and score", () => {
    const suggestions: TypedSuggestion[] = [
      {
        id: "1",
        text: "What are examples?",
        type: "deeper",
        sourceDocId: "doc123",
        score: 0.95,
      },
    ];

    render(<SuggestionPills suggestions={suggestions} onSuggestionClick={mockOnSuggestionClick} />);

    expect(screen.getByText("What are examples?")).toBeInTheDocument();
  });
});
