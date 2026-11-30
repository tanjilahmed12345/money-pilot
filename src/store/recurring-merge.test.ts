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
import {
  mergeAppliedRecurring,
  mergeAppliedTransactions,
  mergeDueDates,
  resetDeferredDue,
} from "@/store/recurring-merge";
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

describe("mergeAppliedRecurring onSkip and mergeDueDates (pure)", () => {
  it("reports each merge skipped for a pending row with the server date, and nothing else", () => {
    const local = [rec("r1"), rec("r2"), rec("r3", { nextDueDate: "2026-12-15" })];
    const skipped: [string, string][] = [];
    mergeAppliedRecurring(
      local,
      [
        rec("r1", { nextDueDate: "2026-12-15" }),
        rec("r2", { nextDueDate: "2026-12-15" }),
        rec("r3", { nextDueDate: "2026-12-15" }), // unchanged: not a skip
        rec("ghost", { nextDueDate: "2026-12-15" }), // unknown: not a skip
      ],
      () => true,
      (id, due) => skipped.push([id, due])
    );
    expect(skipped).toEqual([
      ["r1", "2026-12-15"],
      ["r2", "2026-12-15"],
    ]);
  });

  it("mergeDueDates sets only the named rows, and keeps the list when nothing changes", () => {
    const local = [rec("r1"), rec("r2")];
    const out = mergeDueDates(local, new Map([["r2", "2026-12-15"]]), never);
    expect(out[0]).toBe(local[0]);
    expect(out[1].nextDueDate).toBe("2026-12-15");
    expect(mergeDueDates(local, new Map([["r2", "2026-11-15"]]), never)).toBe(local);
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
    resetDeferredDue();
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

  it("a failed in-flight edit rolls back its own field; the skipped due date still merges afterwards", async () => {
    useStore.setState({ recurringTransactions: [rec("r1")] });
    const gate = hold();
    api.recurring.update.mockReturnValue(gate.p.then(() => Promise.reject(Object.assign(new Error("x"), { status: 500 }))));
    store().updateRecurring("r1", { amount: 20000 });
    store().applyRecurringResult({ transactions: [], recurring: [rec("r1", { nextDueDate: "2026-12-15" })] });
    gate.release();
    await flushMutations();
    expect(store().recurringTransactions[0]).toMatchObject({ amount: 15000, nextDueDate: "2026-12-15" });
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

describe("skipped nextDueDate merge is reconciled when the row settles (store + mutate engine)", () => {
  beforeEach(() => {
    for (const fn of [api.recurring.update, api.recurring.delete]) fn.mockReset().mockResolvedValue({});
    resetMutationState();
    resetDeferredDue();
    resetToastBus();
    vi.spyOn(console, "error").mockImplementation(() => {});
    useStore.setState({ transactions: [], recurringTransactions: [rec("r1"), rec("r2")] });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const hold = () => {
    let release!: () => void;
    let fail!: () => void;
    const p = new Promise((resolve, reject) => {
      release = () => resolve({});
      fail = () => reject(Object.assign(new Error("x"), { status: 500 }));
    });
    return { p, release, fail };
  };
  const reply = (id: string, due: string) => ({ transactions: [], recurring: [rec(id, { nextDueDate: due })] });
  const due = (id: string) => store().recurringTransactions.find((r) => r.id === id)?.nextDueDate;

  it("applies the remembered due date as soon as the pending edit succeeds, with no second reply", async () => {
    const g = hold();
    api.recurring.update.mockReturnValue(g.p);
    store().updateRecurring("r1", { title: "New rent" });
    store().applyRecurringResult(reply("r1", "2026-12-15"));
    expect(due("r1")).toBe("2026-11-15");
    g.release();
    await flushMutations();
    expect(store().recurringTransactions[0]).toMatchObject({ title: "New rent", nextDueDate: "2026-12-15" });
  });

  it("waits for every mutation queued on the row, not just the first", async () => {
    const g1 = hold();
    const g2 = hold();
    api.recurring.update.mockReturnValueOnce(g1.p).mockReturnValueOnce(g2.p);
    store().updateRecurring("r1", { title: "A" });
    store().applyRecurringResult(reply("r1", "2026-12-15"));
    store().updateRecurring("r1", { notes: "B" });
    g1.release();
    await g1.p;
    await Promise.resolve();
    expect(due("r1")).toBe("2026-11-15");
    g2.release();
    await flushMutations();
    expect(due("r1")).toBe("2026-12-15");
    expect(store().recurringTransactions[0]).toMatchObject({ title: "A", notes: "B" });
  });

  it("the user's edit of nextDueDate made after the skip wins", async () => {
    const g1 = hold();
    api.recurring.update.mockReturnValueOnce(g1.p).mockResolvedValue({});
    store().updateRecurring("r1", { title: "A" });
    store().applyRecurringResult(reply("r1", "2026-12-15"));
    store().updateRecurring("r1", { nextDueDate: "2027-03-01" });
    g1.release();
    await flushMutations();
    expect(due("r1")).toBe("2027-03-01");
  });

  it("the user's pending edit of nextDueDate at the time of the skip wins too", async () => {
    const g = hold();
    api.recurring.update.mockReturnValue(g.p);
    store().updateRecurring("r1", { nextDueDate: "2027-03-01" });
    store().applyRecurringResult(reply("r1", "2026-12-15"));
    g.release();
    await flushMutations();
    expect(due("r1")).toBe("2027-03-01");
  });

  it("an edit of another field does not stop the merge", async () => {
    const g = hold();
    api.recurring.update.mockReturnValue(g.p);
    store().updateRecurring("r1", { amount: 99 });
    store().applyRecurringResult(reply("r1", "2026-12-15"));
    store().updateRecurring("r1", { paused: true });
    g.release();
    await flushMutations();
    expect(store().recurringTransactions[0]).toMatchObject({ amount: 99, paused: true, nextDueDate: "2026-12-15" });
  });

  it("a newer server date for the same row replaces the remembered one", async () => {
    const g = hold();
    api.recurring.update.mockReturnValue(g.p);
    store().updateRecurring("r1", { title: "A" });
    store().applyRecurringResult(reply("r1", "2026-12-15"));
    store().applyRecurringResult(reply("r1", "2027-01-15"));
    g.release();
    await flushMutations();
    expect(due("r1")).toBe("2027-01-15");
  });

  it("only the busy row is deferred; the idle row merged immediately", async () => {
    const g = hold();
    api.recurring.update.mockReturnValue(g.p);
    store().updateRecurring("r1", { title: "A" });
    store().applyRecurringResult({
      transactions: [],
      recurring: [rec("r1", { nextDueDate: "2026-12-15" }), rec("r2", { nextDueDate: "2026-12-15" })],
    });
    expect(due("r1")).toBe("2026-11-15");
    expect(due("r2")).toBe("2026-12-15");
    g.release();
    await flushMutations();
    expect(due("r1")).toBe("2026-12-15");
  });

  it("a delete that succeeds leaves no row behind", async () => {
    const g = hold();
    api.recurring.delete.mockReturnValue(g.p);
    store().deleteRecurring("r1");
    store().applyRecurringResult(reply("r1", "2026-12-15"));
    g.release();
    await flushMutations();
    expect(store().recurringTransactions.map((r) => r.id)).toEqual(["r2"]);
  });

  it("a delete that fails restores the row untouched (the reply skipped it as unknown, so nothing is remembered)", async () => {
    const g = hold();
    api.recurring.delete.mockReturnValue(g.p);
    store().deleteRecurring("r1");
    store().applyRecurringResult(reply("r1", "2026-12-15"));
    g.fail();
    await flushMutations();
    expect(store().recurringTransactions.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(due("r1")).toBe("2026-11-15");
  });

  it("applies it once only: a later user edit of the date is not overwritten by a stale memory", async () => {
    const g = hold();
    api.recurring.update.mockReturnValueOnce(g.p).mockResolvedValue({});
    store().updateRecurring("r1", { title: "A" });
    store().applyRecurringResult(reply("r1", "2026-12-15"));
    g.release();
    await flushMutations();
    store().updateRecurring("r1", { nextDueDate: "2027-05-05" });
    await flushMutations();
    expect(due("r1")).toBe("2027-05-05");
  });

  it("nothing is remembered when the row is idle (plain merge)", async () => {
    store().applyRecurringResult(reply("r1", "2026-12-15"));
    expect(due("r1")).toBe("2026-12-15");
    store().updateRecurring("r1", { nextDueDate: "2027-05-05" });
    await flushMutations();
    expect(due("r1")).toBe("2027-05-05");
  });

  const hydrationData = (r1Due: string) => ({
    transactions: [],
    categories: [],
    budgets: [],
    recurringTransactions: [rec("r1", { nextDueDate: r1Due })],
    savingsGoals: [],
    assets: [],
    liabilities: [],
    netWorthSnapshots: [],
    merchantMap: {},
    settings: null,
    aiSummary: null,
    lendBorrowTransactions: [],
  });

  it("hydrateFromDb drops a remembered merge: the server's rows replace the local ones", async () => {
    const g = hold();
    api.recurring.update.mockReturnValue(g.p);
    store().updateRecurring("r1", { title: "A" });
    store().applyRecurringResult(reply("r1", "2026-12-15"));
    api.fetchAll.mockResolvedValue(hydrationData("2026-11-15"));
    await store().hydrateFromDb();
    expect(due("r1")).toBe("2026-11-15");
    g.release();
    await flushMutations();
    expect(due("r1")).toBe("2026-11-15"); // the stale 2026-12-15 was not applied
  });

  it("resetMutationState also drops remembered merges", async () => {
    const g = hold();
    api.recurring.update.mockReturnValue(g.p);
    store().updateRecurring("r1", { title: "A" });
    store().applyRecurringResult(reply("r1", "2026-12-15"));
    resetMutationState();
    g.release();
    await g.p;
    await new Promise((r) => setTimeout(r, 0));
    // A fresh skip for the same row works from a clean slate (no stale entry, no stale waiter).
    expect(due("r1")).toBe("2026-11-15");
    const g2 = hold();
    api.recurring.update.mockReturnValue(g2.p);
    store().updateRecurring("r1", { title: "B" });
    store().applyRecurringResult(reply("r1", "2027-01-15"));
    g2.release();
    await flushMutations();
    expect(due("r1")).toBe("2027-01-15");
  });
});
