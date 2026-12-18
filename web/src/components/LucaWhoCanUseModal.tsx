import React, { useEffect, useId, useRef } from "react";
import LucaContactUsLink from "@/components/LucaContactUsLink";

export const LUCA_WHO_CAN_USE_TITLE = "Who can use Luca?";

export const LUCA_WHO_CAN_USE_PARAGRAPHS = [
  "Any Ananda devotee can use Luca if they are a regular participant. That means they've at least come to a Sunday service or a meditation group several times, or have had other recurring participation. Access is at the discretion of the center leaders. You are not required to have taken discipleship to use Luca.",
  "To request access, enter your email address on this page. If your email isn't recognized yet, you'll be asked for your full name and to choose an admin from your region to review your request.",
] as const;

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface LucaWhoCanUseModalProps {
  isOpen: boolean;
  onClose: () => void;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => element.getAttribute("aria-hidden") !== "true"
  );
}

export default function LucaWhoCanUseModal({ isOpen, onClose }: LucaWhoCanUseModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const titleId = useId();

  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const dialog = dialogRef.current;
    if (dialog) {
      const focusable = getFocusableElements(dialog);
      (focusable[0] ?? dialog).focus();
    }

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== "Tab") {
        return;
      }

      const container = dialogRef.current;
      if (!container) {
        return;
      }

      const focusable = getFocusableElements(container);
      if (focusable.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (event.shiftKey) {
        if (active === first || !container.contains(active)) {
          event.preventDefault();
          last.focus();
        }
        return;
      }

      if (active === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocusRef.current?.focus();
    };
  }, [isOpen]);

  if (!isOpen) {
    return null;
  }

  return (
    <>
      <div
        className="fixed inset-0 bg-black bg-opacity-50 z-[100] transition-opacity"
        onClick={onClose}
        aria-hidden="true"
        data-testid="who-can-use-luca-backdrop"
      />

      <div className="fixed inset-0 z-[101] flex items-center justify-center p-4" onClick={onClose}>
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          className="bg-white rounded-lg shadow-xl max-w-lg w-full max-h-[90vh] overflow-y-auto outline-none"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="bg-blue-50 border-b border-blue-200 px-6 py-4 rounded-t-lg">
            <div className="flex items-center justify-between">
              <div className="flex items-center">
                <span className="material-icons text-blue-600 mr-3" aria-hidden="true">
                  info
                </span>
                <h2 id={titleId} className="text-lg font-semibold text-blue-900">
                  {LUCA_WHO_CAN_USE_TITLE}
                </h2>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="text-gray-400 hover:text-gray-600 transition-colors"
                aria-label="Close"
              >
                <span className="material-icons" aria-hidden="true">
                  close
                </span>
              </button>
            </div>
          </div>

          <div className="p-6 space-y-4">
            {LUCA_WHO_CAN_USE_PARAGRAPHS.map((paragraph) => (
              <p key={paragraph} className="text-sm text-gray-700 leading-relaxed">
                {paragraph}
              </p>
            ))}
          </div>

          <div className="bg-gray-50 px-6 py-4 rounded-b-lg border-t border-gray-200 space-y-3">
            <p className="text-sm text-gray-600 text-center">
              <LucaContactUsLink />
            </p>
            <button
              type="button"
              onClick={onClose}
              className="w-full px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 transition-colors"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
