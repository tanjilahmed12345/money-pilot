/**
 * T30: delete with Undo, and the category move-and-delete. Real Zustand store, mutate engine and
 * delete-undo helper against a mocked `api`; the toast bus is observed through subscribeToasts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const f = () => vi.fn();
  return {
    api: {
      fetchAll: f(),
      transactions: { create: f(), update: f(), delete: f() },
      categories: { create: f(), update: f(), delete: f(), reassign: f() },
      budgets: { set: f(), delete: f() },
      recurring: { create: f(), delete: f() },
      savingsGoals: { create: f(), update: f(), delete: f() },
      assets: { create: f(), delete: f() },
      liabilities: { create: f(), delete: f() },
      lendBorrow: { create: f(), delete: f() },
    },
  };
});
vi.mock("@/lib/api", () => ({ api: m.api }));

import { useStore } from "@/store";
import { deleteConfirmed, deleteWithUndo } from "@/store/delete-undo";
import { flushMutations, resetMutationState } from "@/store/mutate";
import { ApiError } from "@/lib/api-error";
import { resetToastBus, subscribeToasts, type ToastEvent } from "@/lib/toast-bus";
import { DEFAULT_CATEGORIES, DEFAULT_SETTINGS } from "@/lib/constants";
import { pairedTransactionId } from "@/lib/lend-borrow-pair";
import { UNDO_TOAST_MS } from "@/lib/undo-delete";
import type { Asset, Budget, Category, LendBorrowTransaction, Liability, RecurringTransaction, SavingsGoal, Transaction } from "@/types";

const { api } = m;
const store = () => useStore.getState();

const ID = (n: number) => `3b241101-e2bb-4255-8caf-4136c566a9${String(n).padStart(2, "0")}`;

const tx = (n: number, over: Partial<Transaction> = {}): Transaction => ({
  id: ID(n), title: `Tx ${n}`, amount: 10 * n, type: "expense", category: "cat-food", date: "2026-03-10", notes: "n", ...over,
});
const budget = (n: number, over: Partial<Budget> = {}): Budget => ({ id: ID(n), category: "cat-food", amount: 500, month: "2026-03", ...over });
const goal = (n: number): SavingsGoal => ({
  id: ID(n), name: "Trip", targetAmount: 1000, savedAmount: 250, color: "#3b82f6", icon: "T", deadline: "2026-12-31", category: null,
});
const rec = (n: number): RecurringTransaction => ({
  id: ID(n), title: "Rent", amount: 900, type: "expense", category: "cat-food", notes: "", frequency: "monthly",
  startDate: "2026-01-01", nextDueDate: "2026-04-01", paused: false, tag: "bill",
});
const asset = (n: number): Asset => ({ id: ID(n), name: "Savings", amount: 5000, type: "bank", icon: "B" });
const liability = (n: number): Liability => ({ id: ID(n), name: "Loan", amount: 300, type: "loan", icon: "L" });
const lb = (n: number): LendBorrowTransaction => ({
  id: ID(n), person: "Rahim", amount: 500, type: "lent", method: "bKash", date: "2026-03-10", note: "",
});
const pair = (lendBorrowId: string, category = "cat-food"): Transaction => ({
  id: pairedTransactionId(lendBorrowId), title: "Lent to Rahim", amount: 500, type: "expense", category,
  date: "2026-03-10", notes: "bKash (Lend & Borrow)",
});

let toasts: ToastEvent[] = [];
let unsubscribe: () => void;

const undoToast = () => toasts.find((t) => t.action?.label === "Undo");
const clickUndo = () => {
  const t = undoToast();
  if (!t?.action) throw new Error("no Undo toast");
  t.action.onClick();
};

/** A promise settled from outside, to hold a request "in flight". */
function deferred<T = unknown>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  const fns = [
    api.fetchAll, api.transactions.create, api.transactions.update, api.transactions.delete,
    api.categories.create, api.categories.update, api.categories.delete, api.categories.reassign,
    api.budgets.set, api.budgets.delete, api.recurring.create, api.recurring.delete,
    api.savingsGoals.create, api.savingsGoals.update, api.savingsGoals.delete, api.assets.create, api.assets.delete,
    api.liabilities.create, api.liabilities.delete, api.lendBorrow.create, api.lendBorrow.delete,
  ];
  for (const fn of fns) fn.mockReset().mockResolvedValue({});
  resetMutationState();
  resetToastBus();
  toasts = [];
  unsubscribe = subscribeToasts((e) => toasts.push(e));
  vi.spyOn(console, "error").mockImplementation(() => {});
  useStore.setState({
    transactions: [], categories: DEFAULT_CATEGORIES, budgets: [], recurringTransactions: [], savingsGoals: [],
    assets: [], liabilities: [], lendBorrowTransactions: [], settings: DEFAULT_SETTINGS,
  });
});

afterEach(() => {
  unsubscribe();
  vi.restoreAllMocks();
});

describe("deleteWithUndo", () => {
  it("deletes at once and raises 'Deleted <name>' with an Undo action that lasts about 6 seconds", async () => {
    useStore.setState({ transactions: [tx(1, { title: "Lunch" }), tx(2)] });
    expect(deleteWithUndo("transaction", ID(1))).toBe("deleted");
    expect(store().transactions.map((t) => t.id)).toEqual([ID(2)]);
    const t = undoToast();
    expect(t?.message).toBe("Deleted Lunch");
    expect(t?.type).toBe("success");
    expect(t?.duration).toBe(UNDO_TOAST_MS);
    expect(UNDO_TOAST_MS).toBe(6000);
    await flushMutations();
    expect(api.transactions.delete).toHaveBeenCalledWith(ID(1));
  });

  it("returns 'missing' and does nothing for an unknown id", async () => {
    expect(deleteWithUndo("transaction", ID(9))).toBe("missing");
    await flushMutations();
    expect(api.transactions.delete).not.toHaveBeenCalled();
    expect(toasts).toHaveLength(0);
  });

  it("returns 'unsafe' without deleting when the row could not be re-created (id is not a UUID)", async () => {
    useStore.setState({ transactions: [tx(1, { id: "legacy-1" })] });
    expect(deleteWithUndo("transaction", "legacy-1")).toBe("unsafe");
    expect(store().transactions).toHaveLength(1);
    await flushMutations();
    expect(api.transactions.delete).not.toHaveBeenCalled();
    expect(toasts).toHaveLength(0);
    // After the user confirms in the dialog, the plain delete runs (no Undo toast).
    deleteConfirmed("transaction", "legacy-1");
    expect(store().transactions).toHaveLength(0);
    await flushMutations();
    expect(api.transactions.delete).toHaveBeenCalledWith("legacy-1");
    expect(undoToast()).toBeUndefined();
  });

  it("restores the row at its old position with the same id and fields, and sends one create", async () => {
    const rows = [tx(1), tx(2), tx(3)];
    useStore.setState({ transactions: rows });
    deleteWithUndo("transaction", ID(2));
    await flushMutations();
    clickUndo();
    expect(store().transactions.map((t) => t.id)).toEqual([ID(1), ID(2), ID(3)]);
    expect(store().transactions[1]).toEqual(rows[1]);
    await flushMutations();
    expect(api.transactions.create).toHaveBeenCalledTimes(1);
    expect(api.transactions.create).toHaveBeenCalledWith(rows[1]);
  });

  it("orders the create AFTER a delete that is still in flight (delete -> create on the server)", async () => {
    const order: string[] = [];
    const del = deferred();
    api.transactions.delete.mockImplementation(async () => {
      order.push("delete:start");
      await del.promise;
      order.push("delete:end");
    });
    api.transactions.create.mockImplementation(async () => {
      order.push("create");
      return {};
    });
    useStore.setState({ transactions: [tx(1)] });

    deleteWithUndo("transaction", ID(1));
    clickUndo(); // the delete request has not answered yet
    expect(store().transactions.map((t) => t.id)).toEqual([ID(1)]); // optimistic row is back at once

    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual(["delete:start"]); // create is held back
    del.resolve(undefined);
    await flushMutations();
    expect(order).toEqual(["delete:start", "delete:end", "create"]);
    expect(store().transactions.map((t) => t.id)).toEqual([ID(1)]);
    expect(toasts.filter((t) => t.type === "error")).toHaveLength(0);
  });

  it("treats a 409 on the undo create as success (the row is already on the server)", async () => {
    api.transactions.create.mockRejectedValue(new ApiError(409));
    useStore.setState({ transactions: [tx(1)] });
    deleteWithUndo("transaction", ID(1));
    clickUndo();
    await flushMutations();
    expect(store().transactions.map((t) => t.id)).toEqual([ID(1)]);
    expect(toasts.filter((t) => t.type === "error")).toHaveLength(0);
  });

  it("if Undo is clicked while the delete is in flight and the delete then fails, the row stays once and NO error toast appears", async () => {
    const del = deferred();
    api.transactions.delete.mockReturnValue(del.promise);
    api.transactions.create.mockRejectedValue(new ApiError(409));
    useStore.setState({ transactions: [tx(1)] });
    deleteWithUndo("transaction", ID(1));
    clickUndo();
    del.reject(new ApiError(500));
    await flushMutations();
    expect(store().transactions.map((t) => t.id)).toEqual([ID(1)]);
    // The row is already restored: neither "delete ... Retry?" nor a create error is shown.
    expect(toasts.filter((t) => t.type === "error")).toEqual([]);
    expect(api.transactions.delete).toHaveBeenCalledTimes(1);
  });

  it("the suppression is per delete: a later delete of the same row that fails still reports", async () => {
    const del = deferred();
    api.transactions.delete.mockReturnValueOnce(del.promise);
    useStore.setState({ transactions: [tx(1)] });
    deleteWithUndo("transaction", ID(1));
    clickUndo();
    del.reject(new ApiError(500));
    await flushMutations();
    expect(toasts.filter((t) => t.type === "error")).toEqual([]);

    api.transactions.delete.mockRejectedValueOnce(new ApiError(500));
    deleteWithUndo("transaction", ID(1));
    await flushMutations();
    expect(toasts.filter((t) => t.type === "error").map((t) => t.message)).toEqual([
      "Couldn't save — delete transaction. Retry?",
    ]);
    expect(store().transactions.map((t) => t.id)).toEqual([ID(1)]);
  });

  it("a delete that fails with no Undo still shows 'Couldn't save — delete ... Retry?' and Retry deletes again", async () => {
    api.transactions.delete.mockRejectedValueOnce(new ApiError(500));
    useStore.setState({ transactions: [tx(1)] });
    deleteWithUndo("transaction", ID(1));
    await flushMutations();
    const err = toasts.find((t) => t.type === "error");
    expect(err?.message).toBe("Couldn't save — delete transaction. Retry?");
    expect(store().transactions.map((t) => t.id)).toEqual([ID(1)]);
    err?.action?.onClick();
    await flushMutations();
    expect(api.transactions.delete).toHaveBeenCalledTimes(2);
    expect(store().transactions).toHaveLength(0);
  });

  it("delete fails, Undo is pressed, then the old failure toast's Retry is clicked: no second delete, 'Newer changes were kept.'", async () => {
    api.transactions.delete.mockRejectedValueOnce(new ApiError(500));
    api.transactions.create.mockRejectedValue(new ApiError(409)); // the row is still on the server
    useStore.setState({ transactions: [tx(1)] });
    deleteWithUndo("transaction", ID(1));
    await flushMutations();
    const failure = toasts.find((t) => t.type === "error");
    expect(failure?.message).toBe("Couldn't save — delete transaction. Retry?");
    expect(failure?.action?.label).toBe("Retry");

    clickUndo();
    await flushMutations();
    expect(store().transactions.map((t) => t.id)).toEqual([ID(1)]);

    failure?.action?.onClick();
    await flushMutations();
    expect(api.transactions.delete).toHaveBeenCalledTimes(1); // no second delete
    expect(store().transactions.map((t) => t.id)).toEqual([ID(1)]); // the restored row stays
    expect(toasts.filter((t) => t.type === "info").map((t) => t.message)).toEqual(["Newer changes were kept."]);

    // Clicking Retry again does not re-send either.
    failure?.action?.onClick();
    await flushMutations();
    expect(api.transactions.delete).toHaveBeenCalledTimes(1);
  });

  it("lend/borrow: Undo while the delete is in flight and failing raises no error toast", async () => {
    const entry = lb(1);
    const del = deferred();
    api.lendBorrow.delete.mockReturnValue(del.promise);
    api.lendBorrow.create.mockRejectedValue(new ApiError(409));
    useStore.setState({ lendBorrowTransactions: [entry], transactions: [pair(entry.id)] });
    deleteWithUndo("lendBorrow", entry.id);
    clickUndo();
    del.reject(new ApiError(500));
    await flushMutations();
    expect(store().lendBorrowTransactions).toHaveLength(1);
    expect(toasts.filter((t) => t.type === "error")).toEqual([]);
  });

  it("a failed undo removes the optimistic row and reports 'restore'", async () => {
    api.transactions.create.mockRejectedValue(new ApiError(500));
    useStore.setState({ transactions: [tx(1)] });
    deleteWithUndo("transaction", ID(1));
    await flushMutations();
    clickUndo();
    await flushMutations();
    expect(store().transactions).toHaveLength(0);
    const err = toasts.find((t) => t.type === "error");
    expect(err?.message).toBe("Couldn't save — restore transaction. Retry?");
    expect(err?.action?.label).toBe("Retry");
  });

  it("two rapid deletes each get their own Undo and restoring one leaves the other deleted", async () => {
    useStore.setState({ transactions: [tx(1), tx(2)] });
    deleteWithUndo("transaction", ID(1));
    deleteWithUndo("transaction", ID(2));
    const undos = toasts.filter((t) => t.action?.label === "Undo");
    expect(undos).toHaveLength(2);
    undos[1].action?.onClick();
    await flushMutations();
    expect(store().transactions.map((t) => t.id)).toEqual([ID(2)]);
  });
});

describe("undo per model re-creates identical fields via the create endpoint", () => {
  it("budget: same id, category, amount, month", async () => {
    const b = budget(1, { category: "overall", amount: 1234.5 });
    useStore.setState({ budgets: [b] });
    expect(deleteWithUndo("budget", b.id)).toBe("deleted");
    expect(undoToast()?.message).toBe("Deleted Overall budget");
    await flushMutations();
    clickUndo();
    await flushMutations();
    expect(api.budgets.set).toHaveBeenCalledWith("overall", 1234.5, "2026-03", b.id);
    expect(store().budgets).toEqual([b]);
  });

  it("budget: names the category in the toast", () => {
    useStore.setState({ budgets: [budget(1)] });
    deleteWithUndo("budget", ID(1));
    expect(undoToast()?.message).toBe("Deleted Food budget");
  });

  it("goal keeps savedAmount, deadline and link", async () => {
    const g = goal(1);
    useStore.setState({ savingsGoals: [g] });
    deleteWithUndo("goal", g.id);
    await flushMutations();
    clickUndo();
    await flushMutations();
    expect(api.savingsGoals.create).toHaveBeenCalledWith(g);
    expect(store().savingsGoals).toEqual([g]);
  });

  it("recurring keeps frequency, dates, paused and tag", async () => {
    const r = rec(1);
    useStore.setState({ recurringTransactions: [r] });
    deleteWithUndo("recurring", r.id);
    await flushMutations();
    clickUndo();
    await flushMutations();
    expect(api.recurring.create).toHaveBeenCalledWith(r);
    expect(store().recurringTransactions).toEqual([r]);
  });

  it("asset and liability", async () => {
    const a = asset(1);
    const l = liability(2);
    useStore.setState({ assets: [a], liabilities: [l] });
    deleteWithUndo("asset", a.id);
    deleteWithUndo("liability", l.id);
    await flushMutations();
    for (const t of toasts.filter((x) => x.action?.label === "Undo")) t.action?.onClick();
    await flushMutations();
    expect(api.assets.create).toHaveBeenCalledWith(a);
    expect(api.liabilities.create).toHaveBeenCalledWith(l);
    expect(store().assets).toEqual([a]);
    expect(store().liabilities).toEqual([l]);
  });

  it("category (unused) keeps its id, name, colour and icon", async () => {
    const c: Category = { id: "cat-custom", name: "Pets", color: "#ff0000", icon: "P" };
    useStore.setState({ categories: [...DEFAULT_CATEGORIES, c] });
    deleteWithUndo("category", c.id);
    await flushMutations();
    clickUndo();
    await flushMutations();
    expect(api.categories.create).toHaveBeenCalledWith(c);
    expect(store().categories.at(-1)).toEqual(c);
  });

  it("lend/borrow: restores BOTH rows through one create that carries the paired category", async () => {
    const entry = lb(1);
    useStore.setState({
      lendBorrowTransactions: [entry],
      transactions: [pair(entry.id, "cat-food"), tx(5)],
    });
    expect(deleteWithUndo("lendBorrow", entry.id)).toBe("deleted");
    expect(store().lendBorrowTransactions).toHaveLength(0);
    expect(store().transactions.map((t) => t.id)).toEqual([ID(5)]);
    expect(undoToast()?.message).toBe("Deleted loan to Rahim");
    await flushMutations();
    expect(api.lendBorrow.delete).toHaveBeenCalledWith(entry.id);

    clickUndo();
    expect(store().lendBorrowTransactions).toEqual([entry]);
    expect(store().transactions.map((t) => t.id)).toContain(pairedTransactionId(entry.id));
    await flushMutations();
    expect(api.lendBorrow.create).toHaveBeenCalledTimes(1);
    expect(api.lendBorrow.create).toHaveBeenCalledWith({ ...entry, category: "cat-food" });
    const restored = store().transactions.find((t) => t.id === pairedTransactionId(entry.id));
    expect(restored).toMatchObject({ category: "cat-food", title: "Lent to Rahim", amount: 500, type: "expense" });
  });

  it("lend/borrow: undo while the delete is in flight still goes delete -> create", async () => {
    const entry = lb(1);
    const order: string[] = [];
    const del = deferred();
    api.lendBorrow.delete.mockImplementation(async () => {
      order.push("delete");
      await del.promise;
    });
    api.lendBorrow.create.mockImplementation(async () => {
      order.push("create");
      return {};
    });
    useStore.setState({ lendBorrowTransactions: [entry], transactions: [pair(entry.id)] });
    deleteWithUndo("lendBorrow", entry.id);
    clickUndo();
    await Promise.resolve();
    expect(order).toEqual(["delete"]);
    del.resolve(undefined);
    await flushMutations();
    expect(order).toEqual(["delete", "create"]);
    expect(store().lendBorrowTransactions).toHaveLength(1);
  });

  it("lend/borrow with a legacy (random id) pair: undo re-creates the pair under the deterministic id", async () => {
    const entry = lb(1);
    const legacy: Transaction = { ...pair(entry.id), id: ID(77), category: "cat-others" };
    useStore.setState({ lendBorrowTransactions: [entry], transactions: [legacy] });
    deleteWithUndo("lendBorrow", entry.id);
    expect(store().transactions).toHaveLength(0);
    clickUndo();
    await flushMutations();
    expect(api.lendBorrow.create).toHaveBeenCalledWith({ ...entry, category: "cat-others" });
    expect(store().transactions.map((t) => t.id)).toEqual([pairedTransactionId(entry.id)]);
  });
});

describe("reassignCategoryAndDelete", () => {
  const custom: Category = { id: "cat-pets", name: "Pets", color: "#ff0000", icon: "P" };
  const others = DEFAULT_CATEGORIES.find((c) => c.name.toLowerCase() === "others")!;

  beforeEach(() => {
    useStore.setState({
      categories: [...DEFAULT_CATEGORIES, custom],
      transactions: [tx(1, { category: custom.id }), tx(2, { category: "cat-food" })],
      recurringTransactions: [{ ...rec(3), category: custom.id }],
      savingsGoals: [
        { ...goal(7), category: custom.id },
        { ...goal(8), category: "cat-food" },
        { ...goal(9), category: null },
      ],
      budgets: [
        budget(4, { category: custom.id, month: "2026-03" }),
        budget(5, { category: custom.id, month: "2026-04" }),
        budget(6, { category: others.id, month: "2026-04", amount: 77 }),
      ],
    });
  });

  it("moves rows, merges colliding budgets (the target's wins), deletes the category with ONE request", async () => {
    expect(store().reassignCategoryAndDelete(custom.id, others.id)).toBe(true);
    const s = store();
    expect(s.categories.some((c) => c.id === custom.id)).toBe(false);
    expect(s.transactions.map((t) => t.category)).toEqual([others.id, "cat-food"]);
    expect(s.recurringTransactions[0].category).toBe(others.id);
    // Only the goal linked to the deleted category moves; linked-elsewhere and unlinked goals stay.
    expect(s.savingsGoals.map((g) => g.category)).toEqual([others.id, "cat-food", null]);
    // 2026-03 moved; 2026-04 dropped because Others already budgets that month.
    expect(s.budgets.map((b) => [b.id, b.category])).toEqual([
      [ID(4), others.id],
      [ID(6), others.id],
    ]);
    await flushMutations();
    expect(api.categories.reassign).toHaveBeenCalledTimes(1);
    expect(api.categories.reassign).toHaveBeenCalledWith(custom.id, others.id);
    // No per-row writes.
    expect(api.transactions.update).not.toHaveBeenCalled();
    expect(api.categories.delete).not.toHaveBeenCalled();
  });

  it("moves a lend/borrow-paired transaction like any other transaction", async () => {
    const entry = lb(20);
    useStore.setState({
      lendBorrowTransactions: [entry],
      transactions: [pair(entry.id, custom.id), ...store().transactions],
    });
    store().reassignCategoryAndDelete(custom.id, others.id);
    expect(store().transactions.find((t) => t.id === pairedTransactionId(entry.id))?.category).toBe(others.id);
    await flushMutations();
    expect(api.categories.reassign).toHaveBeenCalledTimes(1);
  });

  it("a failed move does not overwrite a goal edited after it", async () => {
    const del = deferred();
    api.categories.reassign.mockReturnValue(del.promise);
    store().reassignCategoryAndDelete(custom.id, others.id);
    expect(store().savingsGoals[0].category).toBe(others.id);
    store().updateSavingsGoal(ID(7), { name: "Holiday" });
    del.reject(new ApiError(500));
    await flushMutations();
    // The goal was touched after the move, so the rollback leaves it alone (no resurrection of the old link).
    expect(store().savingsGoals[0].name).toBe("Holiday");
    expect(store().categories.some((c) => c.id === custom.id)).toBe(true);
  });

  it("rolls everything back and shows one error toast when the server refuses", async () => {
    const before = {
      categories: store().categories,
      transactions: store().transactions,
      recurring: store().recurringTransactions,
      goals: store().savingsGoals,
      budgets: store().budgets,
    };
    api.categories.reassign.mockRejectedValue(new ApiError(500));
    store().reassignCategoryAndDelete(custom.id, others.id);
    await flushMutations();
    const s = store();
    expect(s.categories).toEqual(before.categories);
    expect(s.transactions).toEqual(before.transactions);
    expect(s.recurringTransactions).toEqual(before.recurring);
    expect(s.savingsGoals).toEqual(before.goals);
    expect(s.budgets).toEqual(before.budgets);
    expect(toasts.filter((t) => t.type === "error")).toHaveLength(1);
  });

  it("does nothing for the same category or a missing one", async () => {
    expect(store().reassignCategoryAndDelete(custom.id, custom.id)).toBe(false);
    expect(store().reassignCategoryAndDelete(custom.id, "cat-gone")).toBe(false);
    expect(store().reassignCategoryAndDelete("cat-gone", others.id)).toBe(false);
    await flushMutations();
    expect(api.categories.reassign).not.toHaveBeenCalled();
    expect(store().categories.some((c) => c.id === custom.id)).toBe(true);
  });
});
