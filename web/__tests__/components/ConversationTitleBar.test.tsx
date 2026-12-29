import React from "react";
import { render, screen } from "@testing-library/react";
import ConversationTitleBar from "@/components/ConversationTitleBar";

describe("ConversationTitleBar", () => {
  describe("Rendering", () => {
    it("should render with conversation ID and title", () => {
      render(<ConversationTitleBar convId="test-conv-id" title="Test Conversation" />);

      expect(screen.getByText("Test Conversation")).toBeInTheDocument();
    });

    it("should not render when convId is null", () => {
      const { container } = render(<ConversationTitleBar convId={null} title="Test" />);

      expect(container.firstChild).toBeNull();
    });

    it("should not render when convId is undefined", () => {
      const { container } = render(
        <ConversationTitleBar convId={undefined as unknown as string} title="Test" />
      );

      expect(container.firstChild).toBeNull();
    });

    it("should display 'Untitled Conversation' when title is null", () => {
      render(<ConversationTitleBar convId="test-conv-id" title={null} />);

      expect(screen.getByText("Untitled Conversation")).toBeInTheDocument();
    });

    it("should display 'Untitled Conversation' when title is empty string", () => {
      render(<ConversationTitleBar convId="test-conv-id" title="" />);

      expect(screen.getByText("Untitled Conversation")).toBeInTheDocument();
    });

    it("should display the provided title when available", () => {
      render(<ConversationTitleBar convId="test-conv-id" title="My Custom Title" />);

      expect(screen.getByText("My Custom Title")).toBeInTheDocument();
      expect(screen.queryByText("Untitled Conversation")).not.toBeInTheDocument();
    });

    it("should apply correct CSS classes", () => {
      const { container } = render(<ConversationTitleBar convId="test-conv-id" title="Test" />);

      const wrapper = container.firstChild as HTMLElement;
      expect(wrapper).toHaveClass(
        "bg-white",
        "border-b",
        "border-gray-200",
        "py-2",
        "mb-4",
        "flex",
        "items-center",
        "gap-3"
      );
    });
  });

  describe("star control", () => {
    it("renders no star control on the conversation title bar", () => {
      render(<ConversationTitleBar convId="test-conv-id" title="Test Conversation" />);

      expect(screen.queryByRole("button", { name: /^star conversation$/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^unstar conversation$/i })).not.toBeInTheDocument();
      expect(screen.queryByText("★")).not.toBeInTheDocument();
      expect(screen.queryByText("☆")).not.toBeInTheDocument();
      expect(screen.getByText("Test Conversation")).toBeInTheDocument();
    });
  });

  describe("Accessibility", () => {
    it("should have proper heading structure", () => {
      render(<ConversationTitleBar convId="test-conv-id" title="Test Conversation" />);

      const heading = screen.getByRole("heading", { level: 2 });
      expect(heading).toBeInTheDocument();
      expect(heading).toHaveTextContent("Test Conversation");
    });

    it("should have truncate class on title for long text", () => {
      render(
        <ConversationTitleBar
          convId="test-conv-id"
          title="Very Long Conversation Title That Should Be Truncated"
        />
      );

      const heading = screen.getByRole("heading", { level: 2 });
      expect(heading).toHaveClass("truncate");
    });
  });

  describe("Edge Cases", () => {
    it("should handle very long conversation titles", () => {
      const longTitle = "A".repeat(200);
      render(<ConversationTitleBar convId="test-conv-id" title={longTitle} />);

      expect(screen.getByText(longTitle)).toBeInTheDocument();
    });

    it("should handle special characters in title", () => {
      const specialTitle = "Test & Conversation <with> 'quotes' and \"double quotes\"";
      render(<ConversationTitleBar convId="test-conv-id" title={specialTitle} />);

      expect(screen.getByText(specialTitle)).toBeInTheDocument();
    });
  });
});
