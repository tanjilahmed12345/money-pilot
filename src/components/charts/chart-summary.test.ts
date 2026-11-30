import { describe, expect, it } from "vitest";
import { categoryTable, seriesTable, summarizeCategories, summarizeSeries } from "./chart-summary";

const fmt = (n: number) => `৳${n.toLocaleString("en-IN")}`;

describe("summarizeCategories", () => {
  it("lists the top 5 by amount with shares and rolls the rest up", () => {
    const items = [
      { name: "Transport", value: 4500 },
      { name: "Food", value: 12000 },
      { name: "Bills", value: 3000 },
      { name: "Fun", value: 2000 },
      { name: "Health", value: 1500 },
      { name: "Misc", value: 700 },
      { name: "Gifts", value: 300 },
    ];
    const text = summarizeCategories("Spending by category this month", items, fmt);
    expect(text.startsWith("Spending by category this month: Food ৳12,000 (")).toBe(true);
    expect(text).toContain("Transport ৳4,500");
    expect(text).toContain("Health ৳1,500");
    expect(text).not.toContain("Misc ৳700 (");
    expect(text).toContain("and 2 more categories totalling ৳1,000");
    expect(text.endsWith("Total ৳24,000.")).toBe(true);
  });

  it("says so when there is no data and singularises 'category'", () => {
    expect(summarizeCategories("Spending", [], fmt)).toBe("Spending: no data.");
    const six = Array.from({ length: 6 }, (_, i) => ({ name: `C${i}`, value: 10 - i }));
    expect(summarizeCategories("S", six, fmt)).toContain("and 1 more category totalling");
  });

  it("does not divide by zero when every amount is 0", () => {
    const text = summarizeCategories("S", [{ name: "A", value: 0 }], fmt);
    expect(text).toBe("S: A ৳0. Total ৳0.");
  });

  it("ignores non-finite values and does not mutate the input order", () => {
    const items = [
      { name: "A", value: 1 },
      { name: "B", value: Number.NaN },
      { name: "C", value: 5 },
    ];
    const text = summarizeCategories("S", items, fmt);
    expect(text).not.toContain("B ");
    expect(items.map((i) => i.name)).toEqual(["A", "B", "C"]);
  });
});

describe("summarizeSeries", () => {
  const series = [
    { key: "income", label: "Income" },
    { key: "expense", label: "Expense" },
  ];
  const points = [
    { label: "Jan 26", values: { income: 50000, expense: 30000 } },
    { label: "Feb 26", values: { income: 52000, expense: 41000 } },
    { label: "Mar 26", values: { income: 48000, expense: 20000 } },
  ];

  it("reports the range, latest values and peaks", () => {
    const text = summarizeSeries("Income and expenses", points, series, fmt);
    expect(text).toContain("3 periods, Jan 26 to Mar 26");
    expect(text).toContain("Latest, Mar 26: Income ৳48,000, Expense ৳20,000");
    expect(text).toContain("Income ৳52,000 in Feb 26");
    expect(text).toContain("Expense ৳41,000 in Feb 26");
  });

  it("limits to the largest series and says so", () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ key: `k${i}`, label: `S${i}` }));
    const pts = [{ label: "A", values: Object.fromEntries(many.map((m, i) => [m.key, i + 1])) }];
    const text = summarizeSeries("T", pts, many, fmt);
    expect(text).toContain("S6 ৳7");
    expect(text).not.toContain("S0 ");
    expect(text).toContain("Showing the top 5 of 7 series.");
  });

  it("handles empty input and a single period", () => {
    expect(summarizeSeries("T", [], series, fmt)).toBe("T: no data.");
    expect(summarizeSeries("T", points.slice(0, 1), series, fmt)).toContain("1 period (Jan 26)");
  });

  it("treats a missing value as 0", () => {
    const text = summarizeSeries("T", [{ label: "A", values: { income: 5 } }], series, fmt);
    expect(text).toContain("Expense ৳0");
  });
});

describe("tables", () => {
  it("builds a category table sorted by amount with shares", () => {
    const t = categoryTable("Cap", [{ name: "A", value: 25 }, { name: "B", value: 75 }], fmt);
    expect(t.headers).toEqual(["Category", "Amount", "Share"]);
    expect(t.rows).toEqual([["B", "৳75", "75.0%"], ["A", "৳25", "25.0%"]]);
  });

  it("gives 0% shares for an all-zero total", () => {
    expect(categoryTable("c", [{ name: "A", value: 0 }], fmt).rows).toEqual([["A", "৳0", "0%"]]);
  });

  it("builds a series table with one column per series", () => {
    const t = seriesTable(
      "Cap",
      [{ label: "Jan", values: { a: 1, b: 2 } }, { label: "Feb", values: { a: 3 } }],
      [{ key: "a", label: "A" }, { key: "b", label: "B" }],
      fmt
    );
    expect(t.headers).toEqual(["Month", "A", "B"]);
    expect(t.rows).toEqual([["Jan", "৳1", "৳2"], ["Feb", "৳3", "৳0"]]);
  });
});
