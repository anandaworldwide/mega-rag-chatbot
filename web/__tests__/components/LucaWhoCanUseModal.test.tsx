import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import LucaWhoCanUseModal, {
  LUCA_WHO_CAN_USE_PARAGRAPHS,
  LUCA_WHO_CAN_USE_TITLE,
} from "@/components/LucaWhoCanUseModal";

describe("LucaWhoCanUseModal", () => {
  it("does not render when closed", () => {
    render(<LucaWhoCanUseModal isOpen={false} onClose={jest.fn()} />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders the exact title and paragraphs", () => {
    render(<LucaWhoCanUseModal isOpen={true} onClose={jest.fn()} />);

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleName(LUCA_WHO_CAN_USE_TITLE);
    expect(screen.getByRole("heading", { name: LUCA_WHO_CAN_USE_TITLE })).toBeInTheDocument();
    expect(screen.getByText(LUCA_WHO_CAN_USE_PARAGRAPHS[0])).toBeInTheDocument();
    expect(screen.getByText(LUCA_WHO_CAN_USE_PARAGRAPHS[1])).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Contact us" })).toHaveAttribute("href", "/contact");
  });

  it("moves focus into the dialog when it opens", () => {
    render(<LucaWhoCanUseModal isOpen={true} onClose={jest.fn()} />);

    const dialog = screen.getByRole("dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("keeps keyboard focus inside the dialog", async () => {
    const user = userEvent.setup();
    render(<LucaWhoCanUseModal isOpen={true} onClose={jest.fn()} />);

    const dialog = screen.getByRole("dialog");
    const focusable = Array.from(dialog.querySelectorAll<HTMLElement>("a[href], button"));
    expect(focusable.length).toBeGreaterThan(0);

    focusable[focusable.length - 1].focus();
    await user.tab();
    expect(document.activeElement).toBe(focusable[0]);

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(focusable[focusable.length - 1]);
  });

  it("calls onClose from the Close button", async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    render(<LucaWhoCanUseModal isOpen={true} onClose={onClose} />);

    await user.click(screen.getByText("Close"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose from the Escape key", async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    render(<LucaWhoCanUseModal isOpen={true} onClose={onClose} />);

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose from a click outside the dialog", async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    render(<LucaWhoCanUseModal isOpen={true} onClose={onClose} />);

    await user.click(screen.getByTestId("who-can-use-luca-backdrop"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
