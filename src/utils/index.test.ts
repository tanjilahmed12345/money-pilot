import Papa from "papaparse";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Transaction } from "@/types";
import {
  cn,
  formatCurrency,
  getCategoryExpenses,
  getCurrentMonth,
  getDaysInMonth,
  getFirstDayOfMonth,
  getLastMonthTransactions,
  getMonthName,
  getMonthlyData,
  getPercentChange,
  getSavingsRate,
  getThisMonthTransactions,
  getTopCategories,
  getTotalExpense,
  getTotalIncome,
  transactionsToCSV,
} from "./index";

let counter = 0;
function tx(overrides: Partial<Transaction> = {}): Transaction {
  counter += 1;
  return {
    id: `t${counter}`,
    title: "Item",
    amount: 100,
    type: "expense",
    category: "food",
    date: "2025-03-10",
    notes: "",
    ...overrides,
  };
}

describe("formatCurrency", () => {
  it("prefixes the symbol and always shows two decimals", () => {
    expect(formatCurrency(5, "$")).toBe("$5.00");
    expect(formatCurrency(1234.5, "৳")).toBe("৳1,234.50");
    expect(formatCurrency(1234567.891, "€")).toBe("€1,234,567.89");
    expect(formatCurrency(1234567.891, "৳")).toBe("৳12,34,567.89");
  });

  it("puts the minus sign before the symbol for negatives", () => {
    expect(formatCurrency(-5, "৳")).toBe("-৳5.00");
  });
});

describe("month helpers", () => {
  it("getMonthName formats YYYY-MM as long month and year", () => {
    expect(getMonthName("2025-03")).toBe("March 2025");
    expect(getMonthName("2024-12")).toBe("December 2024");
  });

  it("getDaysInMonth handles leap years (month is 1-based)", () => {
    expect(getDaysInMonth(2024, 2)).toBe(29);
    expect(getDaysInMonth(2025, 2)).toBe(28);
    expect(getDaysInMonth(2025, 12)).toBe(31);
  });

  it("getFirstDayOfMonth returns the weekday (0 = Sunday)", () => {
    expect(getFirstDayOfMonth(2025, 3)).toBe(6); // Saturday
    expect(getFirstDayOfMonth(2025, 6)).toBe(0); // Sunday
  });
});

describe("current-time helpers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2025, 0, 15, 12, 0, 0)); // local 15 Jan 2025
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("getCurrentMonth returns zero-padded YYYY-MM", () => {
    expect(getCurrentMonth()).toBe("2025-01");
  });

  it("getThisMonthTransactions keeps only the current month", () => {
    const a = tx({ date: "2025-01-02" });
    const b = tx({ date: "2024-12-31" });
    const c = tx({ date: "2025-02-01" });
    expect(getThisMonthTransactions([a, b, c])).toEqual([a]);
  });

  it("getLastMonthTransactions rolls back across the year boundary", () => {
    const dec = tx({ date: "2024-12-31" });
    const jan = tx({ date: "2025-01-02" });
    expect(getLastMonthTransactions([dec, jan])).toEqual([dec]);
  });
});

describe("totals", () => {
  const list = [
    tx({ type: "income", amount: 1000 }),
    tx({ type: "income", amount: 500 }),
    tx({ type: "expense", amount: 200 }),
    tx({ type: "expense", amount: 50 }),
    tx({ type: "transfer", amount: 999 }),
  ];

  it("getTotalIncome sums income only", () => {
    expect(getTotalIncome(list)).toBe(1500);
  });

  it("getTotalExpense sums expense only (transfers excluded)", () => {
    expect(getTotalExpense(list)).toBe(250);
  });

  it("returns 0 for an empty list", () => {
    expect(getTotalIncome([])).toBe(0);
    expect(getTotalExpense([])).toBe(0);
  });
});

describe("aggregation", () => {
  it("getCategoryExpenses groups expenses by category", () => {
    const result = getCategoryExpenses([
      tx({ category: "food", amount: 10 }),
      tx({ category: "food", amount: 15 }),
      tx({ category: "rent", amount: 300 }),
      tx({ category: "salary", type: "income", amount: 5000 }),
    ]);
    expect(result).toEqual({ food: 25, rent: 300 });
  });

  it("getTopCategories sorts descending and respects the limit", () => {
    const list = [
      tx({ category: "a", amount: 10 }),
      tx({ category: "b", amount: 30 }),
      tx({ category: "c", amount: 20 }),
    ];
    expect(getTopCategories(list, 2)).toEqual([
      { categoryId: "b", amount: 30 },
      { categoryId: "c", amount: 20 },
    ]);
    expect(getTopCategories(list)).toHaveLength(3);
  });

  it("getMonthlyData buckets by month, skips transfers and sorts ascending", () => {
    const result = getMonthlyData([
      tx({ date: "2025-02-05", type: "expense", amount: 40 }),
      tx({ date: "2025-01-20", type: "income", amount: 1000 }),
      tx({ date: "2025-01-21", type: "expense", amount: 100 }),
      tx({ date: "2025-01-22", type: "transfer", amount: 777 }),
    ]);
    expect(result).toEqual([
      { month: "2025-01", income: 1000, expense: 100 },
      { month: "2025-02", income: 0, expense: 40 },
    ]);
  });
});

describe("percent and rate helpers", () => {
  it("getPercentChange computes relative change", () => {
    expect(getPercentChange(150, 100)).toBe(50);
    expect(getPercentChange(50, 100)).toBe(-50);
  });

  it("getPercentChange handles a zero previous value", () => {
    expect(getPercentChange(10, 0)).toBe(100);
    expect(getPercentChange(0, 0)).toBeNull();
  });

  it("getSavingsRate returns 0 when there is no income", () => {
    expect(getSavingsRate(0, 100)).toBe(0);
    expect(getSavingsRate(-5, 100)).toBe(0);
  });

  it("getSavingsRate computes the percentage saved", () => {
    expect(getSavingsRate(1000, 750)).toBe(25);
    expect(getSavingsRate(1000, 1200)).toBe(-20);
  });
});

describe("transactionsToCSV", () => {
  it("emits a header and one quoted row per transaction", () => {
    const csv = transactionsToCSV([
      tx({ id: "x1", title: "Lunch", amount: 12.5, category: "food", date: "2025-03-10", notes: "" }),
    ]);
    expect(csv).toBe(
      'ID,Title,Amount,Type,Category,Date,Notes\n"x1","Lunch",12.5,"expense","food","2025-03-10",""'
    );
  });

  it("doubles quotes in notes", () => {
    const csv = transactionsToCSV([tx({ notes: 'said "hi"' })]);
    expect(csv.split("\n")[1]).toContain('"said ""hi"""');
  });

  it("escapes quotes in the title and every other text field", () => {
    const csv = transactionsToCSV([
      tx({ id: 'i"d', title: 'The "best" cafe', category: 'c"at' }),
    ]);
    expect(csv).toContain('"i""d","The ""best"" cafe",100,"expense","c""at"');
  });

  it("keeps commas and newlines inside quoted cells", () => {
    const csv = transactionsToCSV([tx({ title: "Rice, dal, oil", notes: "line1\nline2" })]);
    expect(csv).toContain('"Rice, dal, oil"');
    expect(csv).toContain('"line1\nline2"');
    const parsed = Papa.parse<string[]>(csv, { skipEmptyLines: true }).data;
    expect(parsed).toHaveLength(2);
    expect(parsed[1][1]).toBe("Rice, dal, oil");
    expect(parsed[1][6]).toBe("line1\nline2");
  });

  it.each([
    ['=HYPERLINK("http://evil.example","click")', `'=HYPERLINK(""http://evil.example"",""click"")`],
    ["+1", "'+1"],
    ["-2", "'-2"],
    ["@SUM(A1:A9)", "'@SUM(A1:A9)"],
    ["\tcmd", "'\tcmd"],
    ["\rcmd", "'\rcmd"],
  ])("prefixes a single quote on formula-like text %j", (title, cell) => {
    const csv = transactionsToCSV([tx({ title })]);
    expect(csv).toContain(`,"${cell}",100,`);
  });

  it("guards formula-like notes and categories too, but not safe text", () => {
    const csv = transactionsToCSV([tx({ title: "a=b", notes: "=1+1", category: "@x" })]);
    const row = csv.split("\n")[1];
    expect(row).toContain('"a=b"');
    expect(row).toContain(`"'=1+1"`);
    expect(row).toContain(`"'@x"`);
  });

  it("writes amounts as bare numbers, even when negative", () => {
    const csv = transactionsToCSV([
      tx({ title: "Refund", amount: -12.5 }),
      tx({ title: "Zero", amount: 0 }),
    ]);
    const rows = csv.split("\n");
    expect(rows[1]).toContain(',"Refund",-12.5,"expense"');
    expect(rows[2]).toContain(',"Zero",0,"expense"');
    expect(csv).not.toContain("'-12.5");
  });

  it("returns only the header for an empty list", () => {
    expect(transactionsToCSV([])).toBe("ID,Title,Amount,Type,Category,Date,Notes");
  });
});

describe("cn", () => {
  it("joins truthy class names and drops falsy ones", () => {
    expect(cn("a", false, undefined, null, "b", "")).toBe("a b");
  });
});
