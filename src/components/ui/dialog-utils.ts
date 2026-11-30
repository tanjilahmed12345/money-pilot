/** Pure helpers for dialog focus handling and scroll locking (kept DOM-free so they are unit-testable). */

export const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

/**
 * Where Tab / Shift+Tab should land inside a trapped dialog.
 * `current` is the index of the focused item in the focusable list, or -1 when focus is on the dialog
 * itself or outside the list. Returns the index to focus, or null to let the browser move focus normally.
 */
export function nextTrapIndex(count: number, current: number, shift: boolean): number | null {
  if (count <= 0) return null;
  if (current < 0) return shift ? count - 1 : 0;
  if (shift && current === 0) return count - 1;
  if (!shift && current === count - 1) return 0;
  return null;
}

/**
 * Reference-counted body scroll lock: nested or overlapping dialogs lock once and only the last
 * one to close restores the original overflow value.
 */
export function createScrollLock(target: { style: { overflow: string } }) {
  let count = 0;
  let saved = "";
  return {
    lock() {
      if (count === 0) {
        saved = target.style.overflow;
        target.style.overflow = "hidden";
      }
      count++;
    },
    unlock() {
      if (count === 0) return;
      count--;
      if (count === 0) target.style.overflow = saved;
    },
    get count() {
      return count;
    },
  };
}

/** Escape closes only the top-most open dialog. */
export function createDialogStack() {
  const stack: symbol[] = [];
  return {
    push(id: symbol) {
      stack.push(id);
    },
    remove(id: symbol) {
      const i = stack.indexOf(id);
      if (i >= 0) stack.splice(i, 1);
    },
    isTop(id: symbol) {
      return stack[stack.length - 1] === id;
    },
  };
}
