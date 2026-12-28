import { useCallback, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import {
  PlaybackPracticeRail,
  type PlaybackPracticeRailHandle,
} from "./PlaybackPracticeRail";

const HISTORY_KEY = "tuneforgePracticeControls";
const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

export function PlaybackPracticeControlsDrawer({
  onDismiss,
  open,
}: {
  onDismiss: () => void;
  open: boolean;
}) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const practiceRailRef = useRef<PlaybackPracticeRailHandle>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const dismissFromUi = useCallback(() => {
    practiceRailRef.current?.flushPendingTempo();
    onDismiss();
  }, [onDismiss]);

  useEffect(() => {
    if (!open) {
      return;
    }

    restoreFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const marker = `practice-controls-${crypto.randomUUID()}`;
    let popped = false;
    const markDrawer = () => window.history.pushState(
      { ...window.history.state, [HISTORY_KEY]: marker }, "", window.location.href,
    );
    markDrawer();
    closeButtonRef.current?.focus();

    const dismissNestedControl = () => {
      const trigger = dialogRef.current?.querySelector<HTMLButtonElement>(
        'button[aria-haspopup="listbox"][aria-expanded="true"], .output-route-row button[aria-expanded="true"]',
      );
      if (!trigger) return false;
      trigger.click();
      trigger.focus({ preventScroll: true });
      return true;
    };
    const handlePopState = () => {
      if (dismissNestedControl()) {
        if (window.history.state?.[HISTORY_KEY] !== marker) markDrawer();
        return;
      }
      popped = true;
      dismissFromUi();
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        if (event.defaultPrevented) return;
        event.preventDefault();
        if (!dismissNestedControl()) dismissFromUi();
        return;
      }
      if (event.key !== "Tab") {
        return;
      }
      const dialog = dialogRef.current;
      if (!dialog) {
        return;
      }
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (!focusable.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (!dialog.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("popstate", handlePopState);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("popstate", handlePopState);
      document.removeEventListener("keydown", handleKeyDown);
      // A layout change can close the drawer without a button or Back event.
      if (!popped && window.history.state?.[HISTORY_KEY] === marker) {
        window.history.back();
      }
      const restoreTarget = restoreFocusRef.current;
      window.setTimeout(() => {
        if (document.querySelector("[data-mobile-practice-controls='open']")) return;
        const target = restoreTarget?.isConnected ? restoreTarget
          : document.querySelector<HTMLElement>("[data-practice-controls-variant='desktop']");
        target?.focus({ preventScroll: true });
      }, 0);
    };
  }, [dismissFromUi, open]);

  if (!open) {
    return null;
  }

  return createPortal(
    <div className="mobile-practice-controls-layer" data-mobile-practice-controls="open">
      <div
        aria-hidden="true"
        className="mobile-practice-controls__scrim"
        onClick={dismissFromUi}
      />
      <section
        aria-labelledby="mobile-practice-controls-title"
        aria-modal="true"
        className="mobile-practice-controls"
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
      >
        <div className="mobile-practice-controls__header">
          <div>
            <p className="metric-label">Playback</p>
            <h2 id="mobile-practice-controls-title">Practice Controls</h2>
          </div>
          <button
            aria-label="Close Practice Controls"
            className="button button--ghost button--small mobile-practice-controls__close"
            onClick={dismissFromUi}
            ref={closeButtonRef}
            type="button"
          >
            <X aria-hidden="true" />
          </button>
        </div>
        <PlaybackPracticeRail ref={practiceRailRef} variant="drawer" />
      </section>
    </div>,
    document.body,
  );
}
