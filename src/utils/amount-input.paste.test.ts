import { afterEach, describe, expect, it, vi } from "vitest";
import {
  amountToInput,
  focusFirstInvalid,
  nextAmountText,
  sanitizeAmountInput,
  validateAmount,
} from "./amount-input";

describe("sanitizeAmountInput: pasted Bengali digits and currency words", () => {
  it("maps Bengali digits to Latin", () => {
    expect(sanitizeAmountInput("১২৩৪")).toBe("1234");
    expect(sanitizeAmountInput("০")).toBe("0");
    expect(sanitizeAmountInput("৳১,২৩,৪৫৬.৫০")).toBe("123456.50");
    expect(sanitizeAmountInput("১২,৫০")).toBe("12.50");
    expect(sanitizeAmountInput("৯৯৯.৯")).toBe("999.9");
  });

  it("strips a leading currency symbol or word", () => {
    for (const text of ["৳500", "Tk 500", "Tk. 500", "tk500", "BDT 500", "bdt500", "$500", "€ 500", "৳ Tk 500"]) {
      expect(sanitizeAmountInput(text), text).toBe("500");
    }
    expect(sanitizeAmountInput("Tk 1,23,456.50")).toBe("123456.50");
  });

  it("does not accept signs or trailing words (the CSV parser does, the form does not)", () => {
    for (const bad of ["-5", "+5", "(5)", "500 BDT", "500Tk", "Rs 500", "Tk -5"]) {
      expect(sanitizeAmountInput(bad), bad).toBeNull();
    }
  });
});

describe("nextAmountText", () => {
  it("returns the cleaned draft for usable text, whatever the kind", () => {
    expect(nextAmountText("", "Tk 1,200", "paste")).toBe("1200");
    expect(nextAmountText("12", "123", "type")).toBe("123");
    expect(nextAmountText("123", "12", "delete")).toBe("12");
  });

  it("ignores an unusable typed keystroke while the field holds a usable value", () => {
    expect(nextAmountText("12", "12a", "type")).toBeNull();
    expect(nextAmountText("", "-", "type")).toBeNull();
  });

  it("keeps an unusable paste as raw text so validation can explain it", () => {
    expect(nextAmountText("", "abc", "paste")).toBe("abc");
    expect(nextAmountText("12", "12-5", "paste")).toBe("12-5");
    expect(nextAmountText("", "-5", "paste")).toBe("-5");
    expect(validateAmount("abc")).toEqual({ ok: false, error: "Enter a valid number, like 250 or 250.50" });
  });

  it("caps a huge raw paste", () => {
    expect(nextAmountText("", "x".repeat(500), "paste")).toHaveLength(64);
  });

  it("lets the user edit their way out of unusable text", () => {
    expect(nextAmountText("abc", "abcd", "type")).toBe("abcd");
    expect(nextAmountText("abc", "ab", "delete")).toBe("ab");
    expect(nextAmountText("ab", "", "delete")).toBe("");
  });
});

describe("validateAmount: negative and pasted amounts", () => {
  it('says "-5" must be greater than zero', () => {
    const msg = { ok: false, error: "Amount must be greater than zero" };
    expect(validateAmount("-5")).toEqual(msg);
    expect(validateAmount("-5.50")).toEqual(msg);
    expect(validateAmount("- 5")).toEqual(msg);
    expect(validateAmount("-৳5")).toEqual(msg);
    expect(validateAmount("-০")).toEqual(msg);
    expect(validateAmount("−5")).toEqual(msg); // U+2212 minus
  });

  it("still calls a lone or malformed minus invalid", () => {
    expect(validateAmount("-")).toEqual({ ok: false, error: "Enter a valid number, like 250 or 250.50" });
    expect(validateAmount("--5").ok).toBe(false);
    expect(validateAmount("-abc").ok).toBe(false);
    expect(validateAmount("5-").ok).toBe(false);
  });

  it("accepts pasted Bengali digits and currency words", () => {
    expect(validateAmount("৳১২৫০")).toEqual({ ok: true, value: 1250 });
    expect(validateAmount("Tk 1,23,456.50")).toEqual({ ok: true, value: 123456.5 });
    expect(validateAmount("BDT 99")).toEqual({ ok: true, value: 99 });
  });
});

describe("amountToInput", () => {
  it("rounds to 2 decimals for edit forms", () => {
    expect(amountToInput(12.345)).toBe("12.35");
    expect(amountToInput(0.1 + 0.2)).toBe("0.3");
    expect(amountToInput(1.005)).toBe("1.01");
    expect(amountToInput(250)).toBe("250");
    expect(amountToInput(250.5)).toBe("250.5");
    expect(amountToInput(1e12)).toBe("1000000000000");
  });

  it("produces text validateAmount accepts", () => {
    for (const n of [12.345, 0.30000000000000004, 99.999, 1234567.891]) {
      expect(validateAmount(amountToInput(n)).ok, String(n)).toBe(true);
    }
  });
});

describe("focusFirstInvalid", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubDocument(present: Record<string, { focus: () => void }>) {
    vi.stubGlobal("document", { getElementById: (id: string) => present[id] ?? null });
  }

  it("focuses the first invalid field that exists", () => {
    const focus = vi.fn();
    const other = vi.fn();
    stubDocument({ a: { focus }, c: { focus: other } });
    focusFirstInvalid({ amount: "x", category: "y" }, { amount: "a", category: "c" });
    expect(focus).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
  });

  it("skips an invalid field that is not in the DOM and focuses the next one", () => {
    const focus = vi.fn();
    stubDocument({ d: { focus } });
    focusFirstInvalid({ category: "x", date: "y" }, { category: "c", date: "d" });
    expect(focus).toHaveBeenCalledOnce();
  });

  it("does nothing without errors or without a document", () => {
    const focus = vi.fn();
    stubDocument({ a: { focus } });
    focusFirstInvalid({}, { amount: "a" });
    expect(focus).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    expect(() => focusFirstInvalid({ amount: "x" }, { amount: "a" })).not.toThrow();
  });
});
