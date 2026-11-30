import { describe, expect, it } from "vitest";
import { formatCurrency, formatCurrencyShort } from "./money";

describe("formatCurrency (precise, the default)", () => {
  it("always shows two decimals", () => {
    expect(formatCurrency(0, "৳")).toBe("৳0.00");
    expect(formatCurrency(5, "$")).toBe("$5.00");
    expect(formatCurrency(0.5, "€")).toBe("€0.50");
    expect(formatCurrency(0.01, "৳")).toBe("৳0.01");
  });

  it("groups ৳ the Bangladeshi way (en-IN)", () => {
    expect(formatCurrency(999, "৳")).toBe("৳999.00");
    expect(formatCurrency(1000, "৳")).toBe("৳1,000.00");
    expect(formatCurrency(100000, "৳")).toBe("৳1,00,000.00");
    expect(formatCurrency(12345678.5, "৳")).toBe("৳1,23,45,678.50");
    expect(formatCurrency(1e12, "৳")).toBe("৳10,00,00,00,00,000.00");
  });

  it("groups $ and € in thousands (en-US)", () => {
    expect(formatCurrency(12345678.5, "$")).toBe("$12,345,678.50");
    expect(formatCurrency(100000, "€")).toBe("€100,000.00");
    expect(formatCurrency(1e12, "$")).toBe("$1,000,000,000,000.00");
  });

  it("puts the minus sign before the symbol", () => {
    expect(formatCurrency(-5, "৳")).toBe("-৳5.00");
    expect(formatCurrency(-1234.5, "$")).toBe("-$1,234.50");
    expect(formatCurrency(-12345678.5, "৳")).toBe("-৳1,23,45,678.50");
    expect(formatCurrency(-0.25, "€")).toBe("-€0.25");
  });

  it("never renders a negative zero", () => {
    expect(formatCurrency(-0, "৳")).toBe("৳0.00");
    expect(formatCurrency(-0.004, "৳")).toBe("৳0.00");
    expect(formatCurrency(-0.004, "৳", { compact: true })).toBe("৳0");
  });

  it("rounds to cents", () => {
    expect(formatCurrency(2.499, "$")).toBe("$2.50");
    expect(formatCurrency(0.1 + 0.2, "$")).toBe("$0.30");
  });

  it("renders non-finite input as zero instead of NaN", () => {
    expect(formatCurrency(NaN, "৳")).toBe("৳0.00");
    expect(formatCurrency(Infinity, "$")).toBe("$0.00");
    expect(formatCurrency(-Infinity, "$", { compact: true })).toBe("$0");
  });
});

describe("formatCurrency compact", () => {
  it("hides .00 on whole amounts", () => {
    expect(formatCurrency(5, "৳", { compact: true })).toBe("৳5");
    expect(formatCurrency(0, "$", { compact: true })).toBe("$0");
    expect(formatCurrency(1234, "$", { compact: true })).toBe("$1,234");
    expect(formatCurrency(12345678, "৳", { compact: true })).toBe("৳1,23,45,678");
    expect(formatCurrency(-5, "৳", { compact: true })).toBe("-৳5");
  });

  it("keeps both decimals when there are cents", () => {
    expect(formatCurrency(5.5, "৳", { compact: true })).toBe("৳5.50");
    expect(formatCurrency(12345678.5, "৳", { compact: true })).toBe("৳1,23,45,678.50");
    expect(formatCurrency(-0.05, "€", { compact: true })).toBe("-€0.05");
  });

  it("treats a value that rounds to a whole amount as whole", () => {
    expect(formatCurrency(4.999, "$", { compact: true })).toBe("$5");
    expect(formatCurrency(4.996, "$")).toBe("$5.00");
  });

  it("is off unless asked for", () => {
    expect(formatCurrency(5, "$", {})).toBe("$5.00");
    expect(formatCurrency(5, "$", { compact: false })).toBe("$5.00");
  });
});

describe("formatCurrencyShort", () => {
  it("uses K, L and Cr for ৳", () => {
    expect(formatCurrencyShort(0, "৳")).toBe("৳0");
    expect(formatCurrencyShort(950, "৳")).toBe("৳950");
    expect(formatCurrencyShort(1000, "৳")).toBe("৳1K");
    expect(formatCurrencyShort(12500, "৳")).toBe("৳12.5K");
    expect(formatCurrencyShort(120000, "৳")).toBe("৳1.2L");
    expect(formatCurrencyShort(3400000, "৳")).toBe("৳34L");
    expect(formatCurrencyShort(34000000, "৳")).toBe("৳3.4Cr");
    expect(formatCurrencyShort(1e10, "৳")).toBe("৳1,000Cr");
  });

  it("uses K, M, B and T for $ and €", () => {
    expect(formatCurrencyShort(950, "$")).toBe("$950");
    expect(formatCurrencyShort(1200, "$")).toBe("$1.2K");
    expect(formatCurrencyShort(3400000, "€")).toBe("€3.4M");
    expect(formatCurrencyShort(2500000000, "$")).toBe("$2.5B");
    expect(formatCurrencyShort(1e12, "$")).toBe("$1T");
  });

  it("promotes to the next unit instead of printing 100K or 1000K", () => {
    expect(formatCurrencyShort(99999, "৳")).toBe("৳1L");
    expect(formatCurrencyShort(9999999, "৳")).toBe("৳1Cr");
    expect(formatCurrencyShort(999999, "$")).toBe("$1M");
  });

  it("puts the minus sign before the symbol", () => {
    expect(formatCurrencyShort(-120000, "৳")).toBe("-৳1.2L");
    expect(formatCurrencyShort(-1500, "$")).toBe("-$1.5K");
    expect(formatCurrencyShort(-0.2, "$")).toBe("$0");
  });

  it("promotes at the sub-1K rounding boundary", () => {
    expect(formatCurrencyShort(999.5, "৳")).toBe("৳1K");
    expect(formatCurrencyShort(999.5, "$")).toBe("$1K");
    expect(formatCurrencyShort(999.49, "৳")).toBe("৳999");
    expect(formatCurrencyShort(999.9, "€")).toBe("€1K");
    expect(formatCurrencyShort(-999.5, "৳")).toBe("-৳1K");
    expect(formatCurrencyShort(0.5, "৳")).toBe("৳1");
    expect(formatCurrencyShort(0.4, "৳")).toBe("৳0");
  });

  it("promotes the other unit boundaries too", () => {
    expect(formatCurrencyShort(999999999, "$")).toBe("$1B");
    expect(formatCurrencyShort(999999999999, "$")).toBe("$1T");
    expect(formatCurrencyShort(99999999, "৳")).toBe("৳10Cr");
  });

  it("groups the largest unit for very large values", () => {
    expect(formatCurrencyShort(1e12, "৳")).toBe("৳1,00,000Cr");
    expect(formatCurrencyShort(1.5e12, "৳")).toBe("৳1,50,000Cr");
    expect(formatCurrencyShort(-1e12, "৳")).toBe("-৳1,00,000Cr");
    expect(formatCurrencyShort(1e12, "$")).toBe("$1T");
    expect(formatCurrencyShort(1e15, "$")).toBe("$1,000T");
    expect(formatCurrencyShort(2.5e15, "€")).toBe("€2,500T");
  });

  it("handles non-finite input", () => {
    expect(formatCurrencyShort(NaN, "৳")).toBe("৳0");
  });
});
