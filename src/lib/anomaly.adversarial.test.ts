import { describe, expect, it } from "vitest";
import type { Category, Transaction } from "@/types";
import { detectAnomalies } from "./anomaly";

// QA (T24) adversarial scenarios. Run under several TZ values.
const cats = [
  { id: "food", name: "Food", color: "#f00", icon: "F" },
  { id: "rent", name: "Rent", color: "#00f", icon: "R" },
  { id: "tiny", name: "Tiny", color: "#0f0", icon: "T" },
  { id: "cat-others", name: "Others", color: "#999", icon: "O" },
] as Category[];

let n = 0;
const tx = (date: string, category: string, amount: number, extra: Partial<Transaction> = {}): Transaction => ({
  id: `q${n++}`, title: "x", amount, type: "expense", category, date, notes: "", ...extra,
});

const NOV = new Date(2026, 10, 15, 12, 0, 0);
const JAN = new Date(2027, 0, 1, 0, 30, 0); // first half-hour of January, local

describe("QA T24 anomaly adversarial", () => {
  it("brand-new user with 1 month of prior data and a big current month: no alerts", () => {
    const t = [tx("2026-10-05", "food", 1000), tx("2026-11-05", "food", 50000)];
    expect(detectAnomalies(t, cats, NOV)).toEqual([]);
  });

  it("brand-new user, only current month: no alerts", () => {
    expect(detectAnomalies([tx("2026-11-05", "food", 50000)], cats, NOV)).toEqual([]);
  });

  it("2 sporadic months (Aug + Oct, gap Sep) is judged on the 2 active months", () => {
    const t = [
      tx("2026-08-05", "food", 1000), tx("2026-10-05", "food", 1000),
      tx("2026-08-06", "rent", 9000), tx("2026-10-06", "rent", 9000),
      tx("2026-11-05", "food", 3000),
    ];
    const r = detectAnomalies(t, cats, NOV);
    expect(r.map((a) => a.categoryId)).toEqual(["food"]);
    expect(r[0].avgSpend).toBe(1000); // not padded to 2000/3
  });

  it("sporadic category: 2 months of 1 data point in 3 -> 1 month only means no alert", () => {
    const t = [tx("2026-09-05", "food", 1000), tx("2026-10-06", "rent", 9000), tx("2026-11-05", "food", 9000)];
    expect(detectAnomalies(t, cats, NOV)).toEqual([]);
  });

  it("huge one-off lend transaction is excluded in the current month", () => {
    const t = [
      tx("2026-09-05", "cat-others", 1000), tx("2026-10-05", "cat-others", 1000),
      tx("2026-11-05", "cat-others", 500000, { notes: "Cash · loan to X (Lend & Borrow)" }),
    ];
    expect(detectAnomalies(t, cats, NOV)).toEqual([]);
  });

  it("huge one-off lend in history does not inflate the floor or the average (a real 2x spike still alerts)", () => {
    const t = [
      tx("2026-09-05", "food", 1000), tx("2026-10-05", "food", 1000),
      tx("2026-10-07", "cat-others", 900000, { notes: "Cash (Lend & Borrow)" }),
      tx("2026-11-05", "food", 2000),
    ];
    const r = detectAnomalies(t, cats, NOV);
    expect(r.map((a) => a.categoryId)).toEqual(["food"]);
  });

  it("a lend/borrow tx cannot make a category appear to have prior months", () => {
    const t = [
      tx("2026-09-05", "cat-others", 1000, { notes: "(Lend & Borrow)" }),
      tx("2026-10-05", "cat-others", 1000, { notes: "(Lend & Borrow)" }),
      tx("2026-11-05", "cat-others", 9000),
    ];
    expect(detectAnomalies(t, cats, NOV)).toEqual([]);
  });

  it("transfers excluded in current and history", () => {
    const t = [
      tx("2026-09-05", "food", 1000, { type: "transfer" as Transaction["type"] }),
      tx("2026-10-05", "food", 1000, { type: "transfer" as Transaction["type"] }),
      tx("2026-11-05", "food", 90000, { type: "transfer" as Transaction["type"] }),
    ];
    expect(detectAnomalies(t, cats, NOV)).toEqual([]);
    const t2 = [
      tx("2026-09-05", "food", 1000), tx("2026-10-05", "food", 1000),
      tx("2026-11-05", "food", 90000, { type: "transfer" as Transaction["type"] }),
    ];
    expect(detectAnomalies(t2, cats, NOV)).toEqual([]);
  });

  it("income excluded", () => {
    const t = [
      tx("2026-09-05", "food", 1000), tx("2026-10-05", "food", 1000),
      tx("2026-11-05", "food", 90000, { type: "income" }),
    ];
    expect(detectAnomalies(t, cats, NOV)).toEqual([]);
  });

  it("tiny category 10x increase below the 5% floor is suppressed; legit big category 2x alerts", () => {
    const t = [
      tx("2026-09-05", "rent", 10000), tx("2026-10-05", "rent", 10000),
      tx("2026-09-06", "tiny", 10), tx("2026-10-06", "tiny", 10),
      tx("2026-11-05", "tiny", 100),
    ];
    expect(detectAnomalies(t, cats, NOV)).toEqual([]);
    const t2 = [...t, tx("2026-11-06", "rent", 20000)];
    const r = detectAnomalies(t2, cats, NOV);
    expect(r.map((a) => a.categoryId)).toEqual(["rent"]);
    expect(r[0].percentAbove).toBeCloseTo(100, 5);
  });

  it("legit 2x spike alerted", () => {
    const t = [tx("2026-09-05", "food", 5000), tx("2026-10-05", "food", 5000), tx("2026-11-05", "food", 10000)];
    const r = detectAnomalies(t, cats, NOV);
    expect(r).toHaveLength(1);
    expect(r[0].percentAbove).toBeCloseTo(100, 5);
  });

  it("January year boundary (local 00:30 on 1 Jan): Dec and Nov are prior months, Oct too", () => {
    const t = [
      tx("2026-11-05", "food", 5000), tx("2026-12-05", "food", 5000), tx("2027-01-01", "food", 10000),
    ];
    const r = detectAnomalies(t, cats, JAN);
    expect(r).toHaveLength(1);
    expect(r[0].avgSpend).toBe(5000);
  });

  it("January: history from Oct/Nov/Dec 2026 is in window; Sep 2026 is out", () => {
    const t = [
      tx("2026-09-05", "food", 5000), tx("2026-10-05", "food", 5000), tx("2027-01-10", "food", 10000),
    ];
    // only Oct is within the lookback (Oct, Nov, Dec) -> 1 month -> no alert
    expect(detectAnomalies(t, cats, JAN)).toEqual([]);
  });

  it("late Dec 31 local: a December 'now' ignores Jan 2027 transactions as history", () => {
    const dec31 = new Date(2026, 11, 31, 23, 59, 0);
    const t = [
      tx("2026-10-05", "food", 5000), tx("2026-11-05", "food", 5000), tx("2026-12-31", "food", 10000),
      tx("2027-01-01", "food", 99999),
    ];
    const r = detectAnomalies(t, cats, dec31);
    expect(r).toHaveLength(1);
    expect(r[0].currentSpend).toBe(10000);
  });
});
