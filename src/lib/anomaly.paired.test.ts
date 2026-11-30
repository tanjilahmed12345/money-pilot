import { describe, expect, it } from "vitest";
import type { Category, Transaction } from "@/types";
import { detectAnomalies } from "./anomaly";
import { pairedIdSet, pairedTransactionId } from "./lend-borrow-pair";

const NOW = new Date(2026, 10, 15, 12, 0, 0);
const categories = [
  { id: "food", name: "Food", color: "#f00", icon: "F" },
  { id: "rent", name: "Rent", color: "#00f", icon: "R" },
] as Category[];

const tx = (id: string, date: string, category: string, amount: number, notes = ""): Transaction => ({
  id, title: "x", amount, type: "expense", category, date, notes,
});

const baseline = [
  tx("r1", "2026-10-02", "rent", 8000), tx("r2", "2026-09-02", "rent", 8000), tx("r3", "2026-08-02", "rent", 8000),
  tx("f1", "2026-10-05", "food", 2000), tx("f2", "2026-09-05", "food", 2000), tx("f3", "2026-08-05", "food", 2000),
];

describe("detectAnomalies: lend/borrow pairs", () => {
  // A lent amount stored in the same category as the baseline would look like a spike.
  const lent = tx(pairedTransactionId("lb1"), "2026-11-03", "food", 3000, "bKash (Lend & Borrow)");

  it("excludes a pair by the notes marker (unchanged behaviour)", () => {
    expect(detectAnomalies([...baseline, lent], categories, NOW)).toEqual([]);
  });

  it("excludes a pair whose notes lost the marker when the paired ids are passed", () => {
    const edited = { ...lent, notes: "my own note" };
    expect(detectAnomalies([...baseline, edited], categories, NOW)).toHaveLength(1); // marker gone, no ids: counted
    expect(
      detectAnomalies([...baseline, edited], categories, NOW, { pairedIds: pairedIdSet([{ id: "lb1" }]) })
    ).toEqual([]);
  });

  it("still counts a regular spike when paired ids are passed", () => {
    const spike = tx("real", "2026-11-03", "food", 3000);
    expect(detectAnomalies([...baseline, spike], categories, NOW, { pairedIds: pairedIdSet([{ id: "lb1" }]) })).toHaveLength(1);
  });
});
