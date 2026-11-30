"use client";

import { useEffect, useRef, type RefObject } from "react";
import { createDialogStack, createScrollLock, FOCUSABLE_SELECTOR, nextTrapIndex } from "./dialog-utils";

let scrollLock: ReturnType<typeof createScrollLock> | null = null;
const dialogStack = createDialogStack();

function isVisible(el: HTMLElement): boolean {
  // checkVisibility covers visibility:hidden and display:none ancestors where supported.
  if (typeof el.checkVisibility === "function") return el.checkVisibility({ visibilityProperty: true });
  return el.getClientRects().length > 0;
}

function getFocusable(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.closest("[inert]") && isVisible(el)
  );
}

/** Where focus goes when the element that opened the dialog is gone: the page's main region, else its h1. */
function fallbackFocusTarget(): HTMLElement | null {
  const target = document.querySelector<HTMLElement>("main") ?? document.querySelector<HTMLElement>("h1");
  if (target && !target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  return target;
}

/**
 * Shared dialog behaviour for Modal, Drawer and the mobile nav: focus moves into the dialog on open,
 * Tab is trapped, Escape closes the top-most dialog, body scroll is locked, and focus returns to the
 * trigger on close (or to main / the h1 if the trigger no longer exists).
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
    const focusInitial = () => {
      const focusable = getFocusable(dialog);
      const closeBtn = dialog.querySelector<HTMLElement>("[data-dialog-close]");
      (focusable.find((el) => el !== closeBtn) ?? focusable[0] ?? dialog).focus({ preventScroll: true });
    };
    focusInitial();
    // If the dialog was not focusable yet (e.g. mid-transition), try once more next frame.
    const raf = requestAnimationFrame(() => {
      if (!dialog.contains(document.activeElement)) focusInitial();
    });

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
      cancelAnimationFrame(raf);
      document.removeEventListener("keydown", onKeyDown);
      dialogStack.remove(id);
      scrollLock?.unlock();
      // Return focus to whatever opened the dialog; fall back if it is gone or was just <body>.
      const usable = trigger && trigger !== document.body && trigger.isConnected && isVisible(trigger);
      (usable ? trigger : fallbackFocusTarget())?.focus({ preventScroll: true });
    };
  }, [open, dialogRef]);
}
