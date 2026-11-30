import { describe, expect, it } from "vitest";
import {
  MAX_AMOUNT,
  firstInvalidFieldId,
  parseAmount,
  sanitizeAmountInput,
  validateAmount,
} from "./amount-input";

describe("sanitizeAmountInput", () => {
  it("accepts digits with at most one decimal point, including drafts", () => {
    for (const ok of ["", "0", "12", "12.", ".5", "12.50", "0.001"]) {
      expect(sanitizeAmountInput(ok)).toBe(ok);
    }
  });

  it("rejects letters, signs, exponents and a second separator", () => {
    for (const bad of ["abc", "-5", "+5", "1e5", "1.2.3", "1,2,3", "12a", "1..2"]) {
      expect(sanitizeAmountInput(bad)).toBeNull();
    }
  });

  it("turns a lone decimal comma into a dot", () => {
    expect(sanitizeAmountInput("12,50")).toBe("12.50");
    expect(sanitizeAmountInput("12,")).toBe("12.");
    expect(sanitizeAmountInput("0,5")).toBe("0.5");
  });

  it("strips grouping commas in Western and Indian style", () => {
    expect(sanitizeAmountInput("1,234")).toBe("1234");
    expect(sanitizeAmountInput("1,234,567.50")).toBe("1234567.50");
    expect(sanitizeAmountInput("12,34,567")).toBe("1234567");
    expect(sanitizeAmountInput("1,23,45,678.5")).toBe("12345678.5");
  });

  it("drops currency symbols and spaces from pasted text", () => {
    expect(sanitizeAmountInput("৳1,234.50")).toBe("1234.50");
    expect(sanitizeAmountInput("$ 99")).toBe("99");
    expect(sanitizeAmountInput("€5")).toBe("5");
  });
});

describe("validateAmount", () => {
  it("parses a valid amount to a number", () => {
    expect(validateAmount("250")).toEqual({ ok: true, value: 250 });
    expect(validateAmount("250.5")).toEqual({ ok: true, value: 250.5 });
    expect(validateAmount("0.01")).toEqual({ ok: true, value: 0.01 });
    expect(validateAmount(".5")).toEqual({ ok: true, value: 0.5 });
    expect(validateAmount("12.")).toEqual({ ok: true, value: 12 });
    expect(validateAmount("  75  ")).toEqual({ ok: true, value: 75 });
    expect(validateAmount("12,50")).toEqual({ ok: true, value: 12.5 });
    expect(validateAmount("৳1,23,456.78")).toEqual({ ok: true, value: 123456.78 });
  });

  it("accepts exactly the upper limit", () => {
    expect(validateAmount(String(MAX_AMOUNT))).toEqual({ ok: true, value: 1e12 });
    expect(validateAmount("999999999999.99")).toEqual({ ok: true, value: 999999999999.99 });
  });

  it("rejects empty input", () => {
    expect(validateAmount("")).toEqual({ ok: false, error: "Enter an amount" });
    expect(validateAmount("   ")).toEqual({ ok: false, error: "Enter an amount" });
  });

  it("rejects zero and values that are not numbers", () => {
    expect(validateAmount("0")).toEqual({ ok: false, error: "Amount must be greater than zero" });
    expect(validateAmount("0.00")).toEqual({ ok: false, error: "Amount must be greater than zero" });
    for (const bad of [".", "abc", "-5", "1e5", "NaN", "Infinity", "1.2.3"]) {
      expect(validateAmount(bad).ok).toBe(false);
    }
  });

  it("rejects more than two decimals", () => {
    expect(validateAmount("1.234")).toEqual({ ok: false, error: "Use at most 2 decimal places" });
    expect(validateAmount("0.001")).toEqual({ ok: false, error: "Use at most 2 decimal places" });
  });

  it("rejects amounts above 1e12", () => {
    expect(validateAmount("1000000000001")).toEqual({ ok: false, error: "Amount is too large" });
    expect(validateAmount("1000000000000.01")).toEqual({ ok: false, error: "Amount is too large" });
    // Far beyond what Number holds exactly: must not slip through as Infinity.
    expect(validateAmount("9".repeat(400)).ok).toBe(false);
  });
});

describe("parseAmount", () => {
  it("returns the number or null", () => {
    expect(parseAmount("99.99")).toBe(99.99);
    expect(parseAmount("")).toBeNull();
    expect(parseAmount("0")).toBeNull();
    expect(parseAmount("1.234")).toBeNull();
    expect(parseAmount("x")).toBeNull();
  });
});

describe("firstInvalidFieldId", () => {
  const ids = { title: "t", amount: "a", category: "c" };

  it("returns the first errored field in form order, not error-key order", () => {
    expect(firstInvalidFieldId({ category: "x", amount: "y" }, ids)).toBe("a");
    expect(firstInvalidFieldId({ category: "x" }, ids)).toBe("c");
  });

  it("returns null when nothing is invalid", () => {
    expect(firstInvalidFieldId({}, ids)).toBeNull();
    expect(firstInvalidFieldId({ title: undefined, amount: "" }, ids)).toBeNull();
  });
});
