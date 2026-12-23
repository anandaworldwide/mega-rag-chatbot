import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import LoginAccessInfoModal from "@/components/LoginAccessInfoModal";

const APPROVED_TITLE = "Who can use Luca?";
const APPROVED_PARAGRAPHS = [
  "Any Ananda devotee can use Luca if they are a regular participant. That means they've at least come to a Sunday service or a meditation group several times, or have had other recurring participation. Access is at the discretion of the center leaders. You are not required to have taken discipleship to use Luca.", // pragma: allowlist secret
  "To request access, enter your email address on this page. If your email isn't recognized yet, you'll be asked for your full name and to choose an admin from your region to review your request.",
] as const;

function renderOpen(onClose = jest.fn(), showContactUs = true) {
  return render(
    <LoginAccessInfoModal
      isOpen={true}
      onClose={onClose}
      title={APPROVED_TITLE}
      paragraphs={APPROVED_PARAGRAPHS}
      showContactUs={showContactUs}
    />
  );
}

describe("LoginAccessInfoModal", () => {
  it("does not render when closed", () => {
    render(
      <LoginAccessInfoModal
        isOpen={false}
        onClose={jest.fn()}
        title={APPROVED_TITLE}
        paragraphs={APPROVED_PARAGRAPHS}
      />
    );

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders the exact title and paragraphs", () => {
    renderOpen();

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleName("Who can use Luca?");
    expect(screen.getByRole("heading", { name: "Who can use Luca?" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "Any Ananda devotee can use Luca if they are a regular participant. That means they've at least come to a Sunday service or a meditation group several times, or have had other recurring participation. Access is at the discretion of the center leaders. You are not required to have taken discipleship to use Luca." // pragma: allowlist secret
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "To request access, enter your email address on this page. If your email isn't recognized yet, you'll be asked for your full name and to choose an admin from your region to review your request."
      )
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Contact us" })).toHaveAttribute("href", "/contact");
  });

  it("hides Contact us when showContactUs is false", () => {
    renderOpen(jest.fn(), false);

    expect(screen.queryByRole("link", { name: "Contact us" })).not.toBeInTheDocument();
  });

  it("moves focus into the dialog when it opens", () => {
    renderOpen();

    const dialog = screen.getByRole("dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("sets tabIndex -1 on the dialog", () => {
    renderOpen();

    expect(screen.getByRole("dialog")).toHaveAttribute("tabindex", "-1");
  });

  it("locks body scroll while the dialog is open", () => {
    document.body.style.overflow = "auto";
    renderOpen();

    expect(document.body.style.overflow).toBe("hidden");
    document.body.style.overflow = "";
  });

  it("restores body overflow after the dialog closes", () => {
    document.body.style.overflow = "auto";
    const { rerender } = render(
      <LoginAccessInfoModal isOpen={true} onClose={jest.fn()} title={APPROVED_TITLE} paragraphs={APPROVED_PARAGRAPHS} />
    );

    expect(document.body.style.overflow).toBe("hidden");

    rerender(
      <LoginAccessInfoModal
        isOpen={false}
        onClose={jest.fn()}
        title={APPROVED_TITLE}
        paragraphs={APPROVED_PARAGRAPHS}
      />
    );

    expect(document.body.style.overflow).toBe("auto");
    document.body.style.overflow = "";
  });

  it("returns focus to the dialog when Tab is pressed outside it", async () => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button">Outside</button>
        <LoginAccessInfoModal
          isOpen={true}
          onClose={jest.fn()}
          title={APPROVED_TITLE}
          paragraphs={APPROVED_PARAGRAPHS}
          showContactUs
        />
      </>
    );

    const dialog = screen.getByRole("dialog");
    const outside = screen.getByRole("button", { name: "Outside" });
    const focusable = Array.from(dialog.querySelectorAll<HTMLElement>("a[href], button"));
    expect(focusable.length).toBeGreaterThan(0);

    outside.focus();
    expect(dialog.contains(document.activeElement)).toBe(false);

    await user.tab();
    expect(document.activeElement).toBe(focusable[0]);

    outside.focus();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(focusable[focusable.length - 1]);
  });

  it("keeps keyboard focus inside the dialog", async () => {
    const user = userEvent.setup();
    renderOpen();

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
    renderOpen(onClose);

    await user.click(screen.getByText("Close"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes from the header X button with aria-label Close", async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    renderOpen(onClose);

    const xButton = screen.getByLabelText("Close");
    expect(xButton).toHaveAttribute("aria-label", "Close");
    const icon = xButton.querySelector(".material-icons");
    expect(icon).toHaveTextContent("close");
    expect(icon).toHaveAttribute("aria-hidden", "true");

    await user.click(xButton);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose from the Escape key", async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    renderOpen(onClose);

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose from a click outside the dialog", async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    renderOpen(onClose);

    await user.click(screen.getByTestId("login-access-info-backdrop"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
