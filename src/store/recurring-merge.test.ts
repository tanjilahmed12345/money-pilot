/**
 * T26: applyRecurringResult must not clobber local state. Pure merge rules first, then the real
 * store and mutate engine (mocked `api`) with a mutation held in flight.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const f = () => vi.fn();
  return {
    api: {
      fetchAll: f(),
      transactions: { create: f(), update: f(), delete: f(), clear: f(), import: f() },
      recurring: { create: f(), update: f(), delete: f(), apply: f() },
    },
  };
});
vi.mock("@/lib/api", () => ({ api: m.api }));

import { useStore } from "@/store";
import { flushMutations, hasPendingMutation, resetMutationState } from "@/store/mutate";
import { mergeAppliedRecurring, mergeAppliedTransactions } from "@/store/recurring-merge";
import { resetToastBus } from "@/lib/toast-bus";
import type { RecurringTransaction, Transaction } from "@/types";

const { api } = m;
const store = () => useStore.getState();
const never = () => false;

const rec = (id: string, over: Partial<RecurringTransaction> = {}): RecurringTransaction => ({
  id,
  title: "Rent",
  amount: 15000,
  type: "expense",
  category: "cat-bills",
  notes: "",
  frequency: "monthly",
  startDate: "2026-01-15",
  nextDueDate: "2026-11-15",
  paused: false,
  ...over,
});
const tx = (id: string, over: Partial<Transaction> = {}): Transaction => ({
  id,
  title: "Rent",
  amount: 15000,
  type: "expense",
  category: "cat-bills",
  date: "2026-11-15",
  notes: "Auto-recurring transaction",
  ...over,
});

describe("mergeAppliedRecurring (pure)", () => {
  it("takes only nextDueDate from the server row for an existing item", () => {
    const local = [rec("r1", { title: "My rent", amount: 16000, notes: "edited", paused: true })];
    const server = [rec("r1", { title: "Rent", amount: 15000, notes: "", paused: false, nextDueDate: "2026-12-15" })];
    expect(mergeAppliedRecurring(local, server, never)).toEqual([
      rec("r1", { title: "My rent", amount: 16000, notes: "edited", paused: true, nextDueDate: "2026-12-15" }),
    ]);
  });

  it("leaves the row alone when a mutation is pending on it", () => {
    const local = [rec("r1", { nextDueDate: "2026-11-15" })];
    const asked: string[] = [];
    const out = mergeAppliedRecurring(local, [rec("r1", { nextDueDate: "2026-12-15" })], (k) => {
      asked.push(k);
      return true;
    });
    expect(out).toBe(local);
    expect(asked).toEqual(["recurringTransactions:r1"]);
  });

  it("only the pending row is skipped; idle rows are merged", () => {
    const local = [rec("r1"), rec("r2")];
    const out = mergeAppliedRecurring(
      local,
      [rec("r1", { nextDueDate: "2026-12-15" }), rec("r2", { nextDueDate: "2026-12-15" })],
      (k) => k === "recurringTransactions:r1"
    );
    expect(out[0].nextDueDate).toBe("2026-11-15");
    expect(out[1].nextDueDate).toBe("2026-12-15");
  });

  it("never adds an item the store does not have (it may have just been deleted)", () => {
    const local = [rec("r1")];
    expect(mergeAppliedRecurring(local, [rec("ghost", { nextDueDate: "2026-12-15" })], never)).toBe(local);
  });

  it("ignores a server row without a nextDueDate and returns the same list when nothing changes", () => {
    const local = [rec("r1")];
    expect(mergeAppliedRecurring(local, [rec("r1", { nextDueDate: undefined })], never)).toBe(local);
    expect(mergeAppliedRecurring(local, [rec("r1")], never)).toBe(local);
    expect(mergeAppliedRecurring(local, [], never)).toBe(local);
  });
});

describe("mergeAppliedTransactions (pure)", () => {
  it("never overwrites an existing local transaction", () => {
    const local = [tx("t1", { title: "Edited", amount: 99 })];
    const out = mergeAppliedTransactions(local, [tx("t1")], never);
    expect(out).toBe(local);
    expect(out[0]).toMatchObject({ title: "Edited", amount: 99 });
  });

  it("adds unknown rows at the front, newest first, and keeps the existing ones", () => {
    const local = [tx("t0", { date: "2026-10-01" })];
    const out = mergeAppliedTransactions(
      local,
      [tx("a", { date: "2026-09-15" }), tx("b", { date: "2026-10-15" }), tx("t0")],
      never
    );
    expect(out.map((t) => t.id)).toEqual(["b", "a", "t0"]);
    expect(out[2]).toBe(local[0]);
  });

  it("skips an unknown row that has a mutation pending (does not resurrect an in-flight delete)", () => {
    const out = mergeAppliedTransactions([], [tx("a"), tx("b")], (k) => k === "transactions:a");
    expect(out.map((t) => t.id)).toEqual(["b"]);
  });
});

describe("applyRecurringResult (store + mutate engine)", () => {
  beforeEach(() => {
    for (const fn of [api.transactions.update, api.transactions.delete, api.recurring.update, api.recurring.delete]) {
      fn.mockReset().mockResolvedValue({});
    }
    resetMutationState();
    resetToastBus();
    vi.spyOn(console, "error").mockImplementation(() => {});
    useStore.setState({ transactions: [], recurringTransactions: [] });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A remote call the test settles by hand. */
  const hold = () => {
    let release!: () => void;
    const p = new Promise((resolve) => {
      release = () => resolve({});
    });
    return { p, release };
  };

  it("merges nextDueDate when the row is idle", () => {
    useStore.setState({ recurringTransactions: [rec("r1")] });
    store().applyRecurringResult({ transactions: [tx("t1")], recurring: [rec("r1", { nextDueDate: "2026-12-15" })] });
    expect(store().recurringTransactions[0].nextDueDate).toBe("2026-12-15");
    expect(store().transactions.map((t) => t.id)).toEqual(["t1"]);
  });

  it("does not clobber an in-flight edit; the edit survives and the due date merges once idle", async () => {
    useStore.setState({ recurringTransactions: [rec("r1")] });
    const gate = hold();
    api.recurring.update.mockReturnValue(gate.p);

    store().updateRecurring("r1", { amount: 20000, title: "New rent" });
    expect(hasPendingMutation("recurringTransactions:r1")).toBe(true);

    const reply = {
      transactions: [tx("t1")],
      recurring: [rec("r1", { nextDueDate: "2026-12-15" })], // server copy still has amount 15000
    };
    store().applyRecurringResult(reply);
    expect(store().recurringTransactions[0]).toMatchObject({ amount: 20000, title: "New rent", nextDueDate: "2026-11-15" });
    expect(store().transactions.map((t) => t.id)).toEqual(["t1"]); // new transaction still added

    gate.release();
    await flushMutations();
    expect(hasPendingMutation("recurringTransactions:r1")).toBe(false);
    store().applyRecurringResult(reply);
    expect(store().recurringTransactions[0]).toMatchObject({ amount: 20000, title: "New rent", nextDueDate: "2026-12-15" });
  });

  it("a failed in-flight edit still rolls back to the right value after a skipped merge", async () => {
    useStore.setState({ recurringTransactions: [rec("r1")] });
    const gate = hold();
    api.recurring.update.mockReturnValue(gate.p.then(() => Promise.reject(Object.assign(new Error("x"), { status: 500 }))));
    store().updateRecurring("r1", { amount: 20000 });
    store().applyRecurringResult({ transactions: [], recurring: [rec("r1", { nextDueDate: "2026-12-15" })] });
    gate.release();
    await flushMutations();
    expect(store().recurringTransactions[0]).toMatchObject({ amount: 15000, nextDueDate: "2026-11-15" });
  });

  it("does not bring back a recurring item whose delete is in flight", async () => {
    useStore.setState({ recurringTransactions: [rec("r1")] });
    const gate = hold();
    api.recurring.delete.mockReturnValue(gate.p);
    store().deleteRecurring("r1");
    store().applyRecurringResult({ transactions: [], recurring: [rec("r1", { nextDueDate: "2026-12-15" })] });
    expect(store().recurringTransactions).toEqual([]);
    gate.release();
    await flushMutations();
    expect(store().recurringTransactions).toEqual([]);
  });

  it("never overwrites an existing local transaction, including one being edited", async () => {
    useStore.setState({ transactions: [tx("t1")] });
    const gate = hold();
    api.transactions.update.mockReturnValue(gate.p);
    store().updateTransaction("t1", { title: "Edited", amount: 1 });
    store().applyRecurringResult({ transactions: [tx("t1")], recurring: [] });
    expect(store().transactions[0]).toMatchObject({ title: "Edited", amount: 1 });
    gate.release();
    await flushMutations();
    store().applyRecurringResult({ transactions: [tx("t1")], recurring: [] });
    expect(store().transactions[0]).toMatchObject({ title: "Edited", amount: 1 });
  });

  it("does not resurrect a transaction whose delete is in flight", async () => {
    useStore.setState({ transactions: [tx("t1")] });
    const gate = hold();
    api.transactions.delete.mockReturnValue(gate.p);
    store().deleteTransaction("t1");
    store().applyRecurringResult({ transactions: [tx("t1")], recurring: [] });
    expect(store().transactions).toEqual([]);
    gate.release();
    await flushMutations();
  });
});
