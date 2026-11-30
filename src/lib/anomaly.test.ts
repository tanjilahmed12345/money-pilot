import { describe, expect, it } from "vitest";
import type { Category, Transaction } from "@/types";
import { detectAnomalies, getCategoryMonthlyTrends } from "./anomaly";

// "Now" is 15 Nov 2026 local time; prior months are 2026-10, 2026-09, 2026-08.
const NOW = new Date(2026, 10, 15, 12, 0, 0);

const categories = [
  { id: "food", name: "Food", color: "#f00", icon: "F" },
  { id: "fun", name: "Fun", color: "#0f0", icon: "G" },
  { id: "rent", name: "Rent", color: "#00f", icon: "R" },
] as Category[];

let n = 0;
function tx(date: string, category: string, amount: number, extra: Partial<Transaction> = {}): Transaction {
  return {
    id: `t${n++}`,
    title: "x",
    amount,
    type: "expense",
    category,
    date,
    notes: "",
    ...extra,
  };
}

/** Baseline history that makes the user's typical monthly total 10,000 (floor 500). */
const baseline = (): Transaction[] => [
  tx("2026-10-02", "rent", 8000),
  tx("2026-09-02", "rent", 8000),
  tx("2026-08-02", "rent", 8000),
  tx("2026-10-05", "food", 2000),
  tx("2026-09-05", "food", 2000),
  tx("2026-08-05", "food", 2000),
];

describe("detectAnomalies: basic detection", () => {
  it("flags a category more than 30% above its average of months with data", () => {
    const txs = [...baseline(), tx("2026-11-03", "food", 3000)];
    const result = detectAnomalies(txs, categories, NOW);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      categoryId: "food",
      categoryName: "Food",
      categoryIcon: "F",
      currentSpend: 3000,
      avgSpend: 2000,
    });
    expect(result[0].percentAbove).toBeCloseTo(50);
  });

  it("does not flag spending at or below 30% above average", () => {
    // exactly 30% above is not "more than" 30%
    expect(detectAnomalies([...baseline(), tx("2026-11-03", "food", 2600)], categories, NOW)).toEqual([]);
    expect(detectAnomalies([...baseline(), tx("2026-11-03", "food", 1000)], categories, NOW)).toEqual([]);
  });

  it("flags just over the threshold", () => {
    const r = detectAnomalies([...baseline(), tx("2026-11-03", "food", 2601)], categories, NOW);
    expect(r.map((a) => a.categoryId)).toEqual(["food"]);
  });

  it("sums multiple transactions in a month and sorts by percentAbove descending", () => {
    const txs = [
      ...baseline(),
      tx("2026-10-09", "fun", 1000),
      tx("2026-09-09", "fun", 1000),
      tx("2026-11-02", "food", 1500),
      tx("2026-11-04", "food", 1500), // 3000 vs 2000 = +50%
      tx("2026-11-05", "fun", 2000), // +100%
    ];
    const r = detectAnomalies(txs, categories, NOW);
    expect(r.map((a) => a.categoryId)).toEqual(["fun", "food"]);
    expect(r[1].currentSpend).toBe(3000);
  });

  it("falls back to the category id and default icon/colour when the category is unknown", () => {
    const txs = [
      tx("2026-10-02", "ghost", 1000),
      tx("2026-09-02", "ghost", 1000),
      tx("2026-11-02", "ghost", 5000),
    ];
    const r = detectAnomalies(txs, [], NOW);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ categoryName: "ghost", categoryIcon: "📦", categoryColor: "#6b7280" });
  });
});

describe("detectAnomalies: history requirement", () => {
  it("returns nothing with no transactions", () => {
    expect(detectAnomalies([], categories, NOW)).toEqual([]);
  });

  it("returns nothing for a brand-new user with only current-month spending", () => {
    expect(detectAnomalies([tx("2026-11-02", "food", 9000)], categories, NOW)).toEqual([]);
  });

  it("needs at least 2 prior months with data for the category (1 is not enough)", () => {
    const txs = [tx("2026-10-02", "food", 1000), tx("2026-11-02", "food", 9000)];
    expect(detectAnomalies(txs, categories, NOW)).toEqual([]);
  });

  it("flags with exactly 2 prior months of data", () => {
    const txs = [
      tx("2026-10-02", "food", 1000),
      tx("2026-09-02", "food", 1000),
      tx("2026-11-02", "food", 9000),
    ];
    expect(detectAnomalies(txs, categories, NOW)).toHaveLength(1);
  });

  it("does not require the 2 months to be the most recent two", () => {
    const txs = [
      tx("2026-09-02", "food", 1000),
      tx("2026-08-02", "food", 1000),
      tx("2026-11-02", "food", 9000),
    ];
    expect(detectAnomalies(txs, categories, NOW)).toHaveLength(1);
  });

  it("averages only over months with data, not zero-padded", () => {
    // Data in Oct (1000) and Aug (3000), none in Sep: average over data months is 2000 (zero-padded would be 1333).
    const prior = [tx("2026-10-02", "food", 1000), tx("2026-08-02", "food", 3000)];
    // 2500 is 25% above 2000, so it is not flagged; a zero-padded average of 1333 would have flagged it.
    expect(detectAnomalies([...prior, tx("2026-11-02", "food", 2500)], categories, NOW)).toEqual([]);
    const r = detectAnomalies([...prior, tx("2026-11-02", "food", 4000)], categories, NOW);
    expect(r[0].avgSpend).toBe(2000);
  });

  it("ignores history older than the 3-month lookback", () => {
    const txs = [
      tx("2026-07-02", "food", 1000),
      tx("2026-06-02", "food", 1000),
      tx("2026-11-02", "food", 9000),
    ];
    expect(detectAnomalies(txs, categories, NOW)).toEqual([]);
  });

  it("does not use future months as history", () => {
    const txs = [
      tx("2026-12-02", "food", 1000),
      tx("2027-01-02", "food", 1000),
      tx("2026-11-02", "food", 9000),
    ];
    expect(detectAnomalies(txs, categories, NOW)).toEqual([]);
  });

  it("works across a year boundary", () => {
    const jan = new Date(2027, 0, 20);
    const txs = [
      tx("2026-12-02", "food", 1000),
      tx("2026-11-02", "food", 1000),
      tx("2027-01-02", "food", 5000),
    ];
    expect(detectAnomalies(txs, categories, jan)).toHaveLength(1);
  });

  it("ignores a category that only appears in the current month", () => {
    const txs = [...baseline(), tx("2026-11-03", "fun", 9000)];
    expect(detectAnomalies(txs, categories, NOW)).toEqual([]);
  });

  it("ignores categories with prior spending but none this month", () => {
    expect(detectAnomalies(baseline(), categories, NOW)).toEqual([]);
  });
});

describe("detectAnomalies: minimum floor", () => {
  it("does not alert on a tiny category even at a large percentage", () => {
    const txs = [
      ...baseline(), // typical monthly total about 10,000, so the floor is about 500
      tx("2026-10-09", "fun", 50),
      tx("2026-09-09", "fun", 50),
      tx("2026-11-09", "fun", 400), // +700% but only +350 absolute
    ];
    expect(detectAnomalies(txs, categories, NOW).map((a) => a.categoryId)).not.toContain("fun");
  });

  it("alerts once the increase reaches the floor", () => {
    // typical total = 10,000 + 50 (fun) = 10,050 -> floor 502.5; fun avg 50, current 600 -> +550
    const txs = [
      ...baseline(),
      tx("2026-10-09", "fun", 50),
      tx("2026-09-09", "fun", 50),
      tx("2026-11-09", "fun", 600),
    ];
    expect(detectAnomalies(txs, categories, NOW).map((a) => a.categoryId)).toContain("fun");
  });

  it("scales with the user's typical spend (small spender, small floor)", () => {
    const txs = [
      tx("2026-10-02", "food", 100),
      tx("2026-09-02", "food", 100),
      tx("2026-11-02", "food", 200), // +100%, +100 absolute, floor is 5
    ];
    expect(detectAnomalies(txs, categories, NOW)).toHaveLength(1);
  });

  it("is currency-agnostic: a tiny category at 1/100 scale is suppressed the same way", () => {
    const small = [
      tx("2026-10-09", "fun", 0.5),
      tx("2026-09-09", "fun", 0.5),
      tx("2026-11-09", "fun", 4),
      tx("2026-10-02", "rent", 80),
      tx("2026-09-02", "rent", 80),
    ];
    expect(detectAnomalies(small, categories, NOW).map((a) => a.categoryId)).toEqual([]);
  });

  it("is controlled by minIncreaseShare", () => {
    const txs = [
      tx("2026-10-02", "rent", 9000),
      tx("2026-09-02", "rent", 9000),
      tx("2026-11-02", "rent", 12000), // +33%, increase 3000, floor 450 by default
    ];
    expect(detectAnomalies(txs, categories, NOW)).toHaveLength(1);
    expect(detectAnomalies(txs, categories, NOW, { minIncreaseShare: 0.5 })).toEqual([]);
  });
});

describe("detectAnomalies: exclusions", () => {
  it("ignores transfers and income entirely", () => {
    const txs = [
      tx("2026-10-02", "food", 1000, { type: "transfer" }),
      tx("2026-09-02", "food", 1000, { type: "transfer" }),
      tx("2026-11-02", "food", 9000, { type: "transfer" }),
      tx("2026-10-03", "food", 1000, { type: "income" }),
      tx("2026-09-03", "food", 1000, { type: "income" }),
      tx("2026-11-03", "food", 9000, { type: "income" }),
    ];
    expect(detectAnomalies(txs, categories, NOW)).toEqual([]);
  });

  it("ignores lend/borrow generated transactions in the current month", () => {
    const txs = [
      ...baseline(),
      tx("2026-11-02", "food", 9000, { notes: "Cash (Lend & Borrow)" }),
    ];
    expect(detectAnomalies(txs, categories, NOW)).toEqual([]);
  });

  it("ignores lend/borrow transactions in history (they neither count as data nor inflate the average)", () => {
    const txs = [
      tx("2026-10-02", "food", 1000),
      tx("2026-09-02", "food", 50000, { notes: "bKash · loan (Lend & Borrow)" }),
      tx("2026-11-02", "food", 5000),
    ];
    // only 1 real prior month, so no alert
    expect(detectAnomalies(txs, categories, NOW)).toEqual([]);
    const r = detectAnomalies([...txs, tx("2026-08-02", "food", 1000)], categories, NOW);
    expect(r[0].avgSpend).toBe(1000);
  });

  it("still counts a regular transaction whose notes merely mention lend or borrow", () => {
    const txs = [
      tx("2026-10-02", "food", 1000, { notes: "lend a hand" }),
      tx("2026-09-02", "food", 1000, { notes: "Lend & Borrow club dinner" }),
      tx("2026-11-02", "food", 5000, { notes: "borrow" }),
    ];
    expect(detectAnomalies(txs, categories, NOW)).toHaveLength(1);
  });

  it("ignores zero, negative and non-finite amounts", () => {
    const txs = [
      tx("2026-10-02", "food", 0),
      tx("2026-09-02", "food", -500),
      tx("2026-08-02", "food", NaN),
      tx("2026-11-02", "food", 5000),
    ];
    expect(detectAnomalies(txs, categories, NOW)).toEqual([]);
  });
});

describe("detectAnomalies: options and stability", () => {
  it("honours custom options", () => {
    const txs = [tx("2026-10-02", "food", 1000), tx("2026-11-02", "food", 2000)];
    expect(detectAnomalies(txs, categories, NOW)).toEqual([]);
    expect(detectAnomalies(txs, categories, NOW, { minPriorMonths: 1 })).toHaveLength(1);
    expect(detectAnomalies(txs, categories, NOW, { minPriorMonths: 1, thresholdPercent: 150 })).toEqual([]);
  });

  it("does not mutate its inputs", () => {
    const txs = [...baseline(), tx("2026-11-03", "food", 3000)];
    const copy = JSON.parse(JSON.stringify(txs));
    detectAnomalies(txs, categories, NOW);
    expect(txs).toEqual(copy);
  });

  it("uses the local month (late evening on the last day of a month)", () => {
    const lateOct31 = new Date(2026, 9, 31, 23, 30, 0);
    const txs = [
      tx("2026-09-02", "food", 1000),
      tx("2026-08-02", "food", 1000),
      tx("2026-10-20", "food", 5000),
    ];
    expect(detectAnomalies(txs, categories, lateOct31)).toHaveLength(1);
  });
});

describe("getCategoryMonthlyTrends (unchanged behaviour)", () => {
  it("returns a zero-filled series for the requested months", () => {
    const { months, series } = getCategoryMonthlyTrends(baseline(), categories, 3);
    expect(months).toHaveLength(3);
    expect(series.length).toBeGreaterThan(0);
    expect(series[0].data).toHaveLength(3);
  });
});
