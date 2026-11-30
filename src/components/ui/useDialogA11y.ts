"use client";

import { useEffect, useRef, type RefObject } from "react";
import { createDialogStack, createScrollLock, FOCUSABLE_SELECTOR, nextTrapIndex } from "./dialog-utils";

let scrollLock: ReturnType<typeof createScrollLock> | null = null;
const dialogStack = createDialogStack();

function getFocusable(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getClientRects().length > 0
  );
}

/**
 * Shared dialog behaviour for Modal and Drawer: focus moves into the dialog on open, Tab is trapped,
 * Escape closes the top-most dialog, body scroll is locked, and focus returns to the trigger on close.
 */
export function useDialogA11y(open: boolean, onClose: () => void, dialogRef: RefObject<HTMLElement | null>) {
  // Callers pass inline closures; keep the latest one without re-running the open/close effect.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;

    const id = Symbol("dialog");
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogStack.push(id);
    scrollLock ??= createScrollLock(document.body);
    scrollLock.lock();

    // Prefer the first field in the body over the header's close button.
    const focusable = getFocusable(dialog);
    const closeBtn = dialog.querySelector<HTMLElement>("[data-dialog-close]");
    (focusable.find((el) => el !== closeBtn) ?? focusable[0] ?? dialog).focus({ preventScroll: true });

    const onKeyDown = (e: KeyboardEvent) => {
      if (!dialogStack.isTop(id)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = getFocusable(dialog);
      if (items.length === 0) {
        e.preventDefault();
        dialog.focus();
        return;
      }
      const active = document.activeElement as HTMLElement | null;
      const inside = !!active && dialog.contains(active);
      const target = nextTrapIndex(items.length, inside ? items.indexOf(active) : -1, e.shiftKey);
      if (target !== null) {
        e.preventDefault();
        items[target].focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);

    return () => {
      document.removeEventListener("keydown", onKeyDown);
      dialogStack.remove(id);
      scrollLock?.unlock();
      // Return focus to whatever opened the dialog, if it is still on the page.
      if (trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [open, dialogRef]);
}
