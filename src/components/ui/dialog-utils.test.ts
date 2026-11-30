import { describe, expect, it } from "vitest";
import { createDialogStack, createScrollLock, FOCUSABLE_SELECTOR, nextTrapIndex } from "./dialog-utils";

describe("nextTrapIndex", () => {
  it("wraps forward from the last item and backward from the first", () => {
    expect(nextTrapIndex(3, 2, false)).toBe(0);
    expect(nextTrapIndex(3, 0, true)).toBe(2);
  });

  it("lets the browser move focus inside the list", () => {
    expect(nextTrapIndex(3, 1, false)).toBeNull();
    expect(nextTrapIndex(3, 1, true)).toBeNull();
  });

  it("pulls focus in when it is on the dialog itself or outside (-1)", () => {
    expect(nextTrapIndex(3, -1, false)).toBe(0);
    expect(nextTrapIndex(3, -1, true)).toBe(2);
  });

  it("does nothing with no focusable items, and wraps a single item to itself", () => {
    expect(nextTrapIndex(0, -1, false)).toBeNull();
    expect(nextTrapIndex(1, 0, false)).toBe(0);
    expect(nextTrapIndex(1, 0, true)).toBe(0);
  });
});

describe("createScrollLock", () => {
  it("locks once, restores the original value after the last unlock", () => {
    const body = { style: { overflow: "scroll" } };
    const lock = createScrollLock(body);
    lock.lock();
    lock.lock();
    expect(body.style.overflow).toBe("hidden");
    lock.unlock();
    expect(body.style.overflow).toBe("hidden");
    lock.unlock();
    expect(body.style.overflow).toBe("scroll");
    expect(lock.count).toBe(0);
  });

  it("ignores an unbalanced unlock", () => {
    const body = { style: { overflow: "" } };
    const lock = createScrollLock(body);
    lock.unlock();
    expect(lock.count).toBe(0);
    expect(body.style.overflow).toBe("");
  });
});

describe("createDialogStack", () => {
  it("only the top-most dialog handles Escape", () => {
    const stack = createDialogStack();
    const a = Symbol("a");
    const b = Symbol("b");
    stack.push(a);
    stack.push(b);
    expect(stack.isTop(a)).toBe(false);
    expect(stack.isTop(b)).toBe(true);
    stack.remove(b);
    expect(stack.isTop(a)).toBe(true);
    stack.remove(a);
    expect(stack.isTop(a)).toBe(false);
  });
});

describe("FOCUSABLE_SELECTOR", () => {
  it("excludes disabled controls and tabindex=-1", () => {
    expect(FOCUSABLE_SELECTOR).toContain("button:not([disabled])");
    expect(FOCUSABLE_SELECTOR).toContain("[tabindex]:not([tabindex='-1'])");
  });
});
