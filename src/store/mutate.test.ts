/**
 * T20: optimistic mutations with rollback, retry toast and per-entity ordering.
 * Drives the REAL Zustand store (src/store/index.ts) and the REAL mutate engine against a
 * mocked `api` module whose calls are controlled promises.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const m = vi.hoisted(() => {
  const f = () => vi.fn();
  return {
    api: {
      fetchAll: f(),
      transactions: { create: f(), update: f(), delete: f(), clear: f(), import: f() },
      categories: { create: f(), update: f(), delete: f(), reset: f() },
      budgets: { set: f(), delete: f(), clear: f() },
      recurring: { create: f(), update: f(), delete: f() },
      savingsGoals: { create: f(), update: f(), delete: f(), adjust: f() },
      assets: { create: f(), update: f(), delete: f() },
      liabilities: { create: f(), update: f(), delete: f() },
      netWorthSnapshots: { take: f() },
      merchantMap: { set: f(), delete: f() },
      settings: { update: f() },
      aiSummary: { save: f(), clear: f() },
      lendBorrow: { create: f(), update: f(), delete: f() },
      resetAll: f(),
    },
  };
});

vi.mock("@/lib/api", () => ({ api: m.api }));

import { useStore } from "@/store";
import { flushMutations, resetMutationState } from "@/store/mutate";
import { ApiError } from "@/lib/api-error";
import { emitToast, resetToastBus, subscribeToasts, type ToastEvent } from "@/lib/toast-bus";
import { DEFAULT_CATEGORIES, DEFAULT_SETTINGS } from "@/lib/constants";
import type { Transaction, SavingsGoal, Budget } from "@/types";

const { api } = m;
const store = () => useStore.getState();

function allFns(obj: object): ReturnType<typeof vi.fn>[] {
  return Object.values(obj).flatMap((v) => (typeof v === "function" ? [v as ReturnType<typeof vi.fn>] : allFns(v)));
}

function defer<T = unknown>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Let queued microtasks run (the engine awaits before dispatching). */
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

const tx = (id: string, over: Partial<Transaction> = {}): Transaction => ({
  id,
  title: `T-${id}`,
  amount: 10,
  type: "expense",
  category: "cat-food",
  date: "2026-03-01",
  notes: "",
  ...over,
});
const goal = (id: string, savedAmount = 100): SavingsGoal => ({
  id,
  name: "Trip",
  targetAmount: 1000,
  savedAmount,
  color: "#3b82f6",
  icon: "x",
  deadline: "",
});

let toasts: ToastEvent[] = [];
let unsubscribe: () => void;

function resetStore() {
  useStore.setState({
    transactions: [],
    categories: DEFAULT_CATEGORIES,
    budgets: [],
    recurringTransactions: [],
    savingsGoals: [],
    assets: [],
    liabilities: [],
    netWorthSnapshots: [],
    merchantMap: {},
    aiSummary: null,
    lendBorrowTransactions: [],
    settings: DEFAULT_SETTINGS,
  });
}

beforeEach(() => {
  for (const fn of allFns(api)) fn.mockReset().mockResolvedValue({});
  resetMutationState();
  resetToastBus();
  toasts = [];
  unsubscribe = subscribeToasts((e) => toasts.push(e));
  vi.spyOn(console, "error").mockImplementation(() => {});
  resetStore();
});

afterEach(() => {
  unsubscribe();
  vi.restoreAllMocks();
});

const retry = (i = 0) => toasts[i].action!;

// ─── Rollback per mutation kind ────────────────────────────

describe("rollback on failure", () => {
  it("add: the optimistic row is removed and the toast is emitted", async () => {
    useStore.setState({ transactions: [tx("keep")] });
    api.transactions.create.mockRejectedValueOnce(new ApiError(500));
    store().addTransaction({ ...tx("x"), title: "New" } as Omit<Transaction, "id">);
    expect(store().transactions).toHaveLength(2); // optimistic
    expect(store().transactions[0].title).toBe("New");
    await flushMutations();
    expect(store().transactions.map((t) => t.id)).toEqual(["keep"]);
    expect(toasts).toHaveLength(1);
    expect(toasts[0].message).toBe("Couldn't save — add transaction. Retry?");
    expect(toasts[0].type).toBe("error");
    expect(toasts[0].action?.label).toBe("Retry");
  });

  it("update: only the edited fields of that row are restored; other rows are untouched", async () => {
    useStore.setState({ transactions: [tx("a"), tx("b")] });
    api.transactions.update.mockRejectedValueOnce(new ApiError(500));
    store().updateTransaction("a", { title: "Edited", amount: 99 });
    expect(store().transactions[0]).toMatchObject({ title: "Edited", amount: 99 });
    await flushMutations();
    expect(store().transactions[0]).toMatchObject({ title: "T-a", amount: 10 });
    expect(store().transactions[1]).toEqual(tx("b"));
    expect(toasts[0].message).toBe("Couldn't save — update transaction. Retry?");
  });

  it("delete: the row comes back at its original position", async () => {
    useStore.setState({ transactions: [tx("a"), tx("b"), tx("c")] });
    api.transactions.delete.mockRejectedValueOnce(new Error("network down"));
    store().deleteTransaction("b");
    expect(store().transactions.map((t) => t.id)).toEqual(["a", "c"]);
    await flushMutations();
    expect(store().transactions.map((t) => t.id)).toEqual(["a", "b", "c"]);
    expect(toasts[0].message).toBe("Couldn't save — delete transaction. Retry?");
  });

  it("bulk clear: every row returns", async () => {
    useStore.setState({ transactions: [tx("a"), tx("b")] });
    api.transactions.clear.mockRejectedValueOnce(new ApiError(500));
    store().clearTransactions();
    expect(store().transactions).toEqual([]);
    await flushMutations();
    expect(store().transactions.map((t) => t.id)).toEqual(["a", "b"]);
    expect(toasts[0].message).toBe("Couldn't save — clear all transactions. Retry?");
  });

  it("bulk import: imported rows are removed, existing rows stay", async () => {
    useStore.setState({ transactions: [tx("old")] });
    api.transactions.import.mockRejectedValueOnce(new ApiError(500));
    store().importTransactions([tx("n1"), tx("n2")]);
    expect(store().transactions.map((t) => t.id)).toEqual(["n1", "n2", "old"]);
    await flushMutations();
    expect(store().transactions.map((t) => t.id)).toEqual(["old"]);
    expect(toasts[0].message).toBe("Couldn't save — import transactions. Retry?");
  });

  it("bulk resetCategories: the customised categories return", async () => {
    const custom = [{ id: "c1", name: "Mine", color: "#000000", icon: "x" }];
    useStore.setState({ categories: custom });
    api.categories.reset.mockRejectedValueOnce(new ApiError(500));
    store().resetCategories();
    expect(store().categories).toEqual(DEFAULT_CATEGORIES);
    await flushMutations();
    expect(store().categories).toEqual(custom);
  });

  it("bulk clearBudgets restores the budgets", async () => {
    const b: Budget = { id: "b1", category: "cat-food", amount: 5, month: "2026-03" };
    useStore.setState({ budgets: [b] });
    api.budgets.clear.mockRejectedValueOnce(new ApiError(500));
    store().clearBudgets();
    expect(store().budgets).toEqual([]);
    await flushMutations();
    expect(store().budgets).toEqual([b]);
  });

  it("resetAll restores every slice, settings, merchant map and AI summary", async () => {
    const summary = { text: "hi", generatedAt: "2026-03-01", transactionCount: 1 };
    useStore.setState({
      transactions: [tx("a")],
      savingsGoals: [goal("g")],
      merchantMap: { kfc: "cat-food" },
      aiSummary: summary,
      settings: { theme: "dark", currency: "$" },
    });
    api.resetAll.mockRejectedValueOnce(new ApiError(500));
    store().resetAll();
    expect(store().transactions).toEqual([]);
    expect(store().settings).toEqual(DEFAULT_SETTINGS);
    await flushMutations();
    expect(store().transactions).toEqual([tx("a")]);
    expect(store().savingsGoals).toEqual([goal("g")]);
    expect(store().merchantMap).toEqual({ kfc: "cat-food" });
    expect(store().aiSummary).toEqual(summary);
    expect(store().settings).toEqual({ theme: "dark", currency: "$" });
    expect(toasts[0].message).toBe("Couldn't save — reset all data. Retry?");
  });

  it("settings, merchant map and AI summary roll back their own value", async () => {
    useStore.setState({ settings: { theme: "dark", currency: "$" }, merchantMap: { kfc: "cat-food" } });
    api.settings.update.mockRejectedValueOnce(new ApiError(500));
    api.merchantMap.set.mockRejectedValueOnce(new ApiError(500));
    api.merchantMap.delete.mockRejectedValueOnce(new ApiError(500));
    api.aiSummary.save.mockRejectedValueOnce(new ApiError(500));
    store().setTheme("light");
    store().setMerchantCategory("Pizza", "cat-food");
    store().deleteMerchantMapping("kfc");
    store().setAiSummary({ text: "x", generatedAt: "2026-03-01", transactionCount: 1 });
    await flushMutations();
    expect(store().settings).toEqual({ theme: "dark", currency: "$" });
    expect(store().merchantMap).toEqual({ kfc: "cat-food" });
    expect(store().aiSummary).toBeNull();
    expect(toasts).toHaveLength(4);
  });

  it("net-worth snapshot: restores the previous snapshot for that month", async () => {
    const prev = { month: "2026-03", assets: 1, liabilities: 0, netWorth: 1 };
    useStore.setState({ netWorthSnapshots: [prev], assets: [{ id: "a", name: "A", amount: 50, type: "cash", icon: "x" }] });
    api.netWorthSnapshots.take.mockRejectedValueOnce(new ApiError(500));
    store().takeSnapshot("2026-03");
    expect(store().netWorthSnapshots[0].assets).toBe(50);
    await flushMutations();
    expect(store().netWorthSnapshots).toEqual([prev]);
  });

  it.each([
    ["addCategory", () => store().addCategory({ name: "N", color: "#000000", icon: "x" }), "categories"],
    ["addRecurring", () => store().addRecurring({ title: "R" } as never), "recurringTransactions"],
    ["addSavingsGoal", () => store().addSavingsGoal(goal("z")), "savingsGoals"],
    ["addAsset", () => store().addAsset({ name: "A", amount: 1, type: "cash", icon: "x" }), "assets"],
    ["addLiability", () => store().addLiability({ name: "L", amount: 1, type: "loan", icon: "x" }), "liabilities"],
    ["addLendBorrow", () => store().addLendBorrow({ person: "P" } as never), "lendBorrowTransactions"],
    ["setBudget", () => store().setBudget("cat-food", 5, "2026-03"), "budgets"],
  ] as const)("%s rolls its optimistic row back", async (_n, run, slice) => {
    const failing = [
      api.categories.create, api.recurring.create, api.savingsGoals.create, api.assets.create,
      api.liabilities.create, api.lendBorrow.create, api.budgets.set,
    ];
    for (const fn of failing) fn.mockRejectedValue(new ApiError(500));
    const before = store()[slice].length;
    run();
    expect(store()[slice].length).toBe(before + 1);
    await flushMutations();
    expect(store()[slice].length).toBe(before);
    expect(toasts).toHaveLength(1);
  });

  it("budget set on an existing row restores the amount", async () => {
    const b: Budget = { id: "b1", category: "cat-food", amount: 5, month: "2026-03" };
    useStore.setState({ budgets: [b] });
    api.budgets.set.mockRejectedValueOnce(new ApiError(500));
    store().setBudget("cat-food", 99, "2026-03");
    expect(store().budgets[0].amount).toBe(99);
    await flushMutations();
    expect(store().budgets).toEqual([b]);
  });

  it("a new budget is sent with its client id so a later delete finds the row", async () => {
    store().setBudget("cat-food", 5, "2026-03");
    await flushMutations();
    const id = store().budgets[0].id;
    expect(api.budgets.set).toHaveBeenCalledWith("cat-food", 5, "2026-03", id);
  });

  it("copyBudgets keeps rows the server confirmed and drops the rest, with one toast", async () => {
    const from: Budget[] = [
      { id: "p1", category: "cat-food", amount: 1, month: "2026-02" },
      { id: "p2", category: "cat-bills", amount: 2, month: "2026-02" },
    ];
    useStore.setState({ budgets: from });
    api.budgets.set.mockResolvedValueOnce({}).mockRejectedValueOnce(new ApiError(500));
    expect(store().copyBudgets("2026-02", "2026-03")).toBe(2);
    expect(store().budgets).toHaveLength(4);
    await flushMutations();
    expect(store().budgets.filter((b) => b.month === "2026-03").map((b) => b.category)).toEqual(["cat-food"]);
    expect(toasts).toHaveLength(1);
    expect(toasts[0].message).toBe("Couldn't save — copy budgets. Retry?");
    expect(store().copyBudgets("2026-01", "2026-03")).toBe(0);
  });
});

// ─── Retry ─────────────────────────────────────────────────

describe("retry", () => {
  it("re-runs the whole mutation: re-applies the optimistic row and calls the API again with the same id", async () => {
    api.transactions.create.mockRejectedValueOnce(new ApiError(503));
    store().addTransaction({ ...tx("x") } as Omit<Transaction, "id">);
    const id = store().transactions[0].id;
    await flushMutations();
    expect(store().transactions).toEqual([]);

    retry().onClick();
    expect(store().transactions.map((t) => t.id)).toEqual([id]); // re-applied at once
    await flushMutations();
    expect(api.transactions.create).toHaveBeenCalledTimes(2);
    expect(api.transactions.create.mock.calls[1][0].id).toBe(id);
    expect(store().transactions.map((t) => t.id)).toEqual([id]);
    expect(toasts).toHaveLength(1); // no new toast on success
  });

  it("a failing retry shows a fresh toast and rolls back again", async () => {
    api.transactions.update.mockRejectedValue(new ApiError(500));
    useStore.setState({ transactions: [tx("a")] });
    store().updateTransaction("a", { title: "E" });
    await flushMutations();
    retry(0).onClick();
    expect(store().transactions[0].title).toBe("E");
    await flushMutations();
    expect(store().transactions[0].title).toBe("T-a");
    expect(toasts).toHaveLength(2);
  });

  it("retry of delete and of a bulk op re-applies them", async () => {
    useStore.setState({ transactions: [tx("a"), tx("b")] });
    api.transactions.delete.mockRejectedValueOnce(new ApiError(500));
    api.transactions.clear.mockRejectedValueOnce(new ApiError(500));
    store().deleteTransaction("a");
    store().clearTransactions();
    await flushMutations();
    expect(store().transactions).toHaveLength(2);
    retry(0).onClick();
    expect(store().transactions.map((t) => t.id)).toEqual(["b"]);
    retry(1).onClick();
    expect(store().transactions).toEqual([]);
    await flushMutations();
    expect(api.transactions.delete).toHaveBeenCalledTimes(2);
    expect(api.transactions.clear).toHaveBeenCalledTimes(2);
    expect(store().transactions).toEqual([]);
  });

  it("a retried create that answers 409 counts as success (the first attempt landed)", async () => {
    api.transactions.create.mockRejectedValueOnce(new TypeError("fetch failed"));
    api.transactions.create.mockRejectedValueOnce(new ApiError(409));
    store().addTransaction({ ...tx("x") } as Omit<Transaction, "id">);
    await flushMutations();
    expect(toasts[0].action).toBeDefined();
    retry().onClick();
    await flushMutations();
    expect(store().transactions).toHaveLength(1);
    expect(toasts).toHaveLength(1);
  });
});

// ─── Status-specific outcomes ──────────────────────────────

describe("error statuses", () => {
  it("409 on create: rolls back with an explanatory message and no Retry", async () => {
    api.transactions.create.mockRejectedValueOnce(new ApiError(409));
    store().addTransaction({ ...tx("x") } as Omit<Transaction, "id">);
    await flushMutations();
    expect(store().transactions).toEqual([]);
    expect(toasts[0].message).toBe("Couldn't save — add transaction. It already exists.");
    expect(toasts[0].action).toBeUndefined();
  });

  it("404 on update: rolls back, says the row is gone, no Retry", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockRejectedValueOnce(new ApiError(404));
    store().updateTransaction("a", { title: "E" });
    await flushMutations();
    expect(store().transactions[0].title).toBe("T-a");
    expect(toasts[0].message).toBe(
      "Couldn't save — update transaction. It no longer exists. Refresh to see the latest data."
    );
    expect(toasts[0].action).toBeUndefined();
  });

  it("404 on delete counts as success (already deleted): no rollback, no toast", async () => {
    useStore.setState({ transactions: [tx("a"), tx("b")] });
    api.transactions.delete.mockRejectedValueOnce(new ApiError(404));
    store().deleteTransaction("a");
    await flushMutations();
    expect(store().transactions.map((t) => t.id)).toEqual(["b"]);
    expect(toasts).toEqual([]);
  });

  it("other delete failures still roll back (409/500), only 404 is success", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.delete.mockRejectedValueOnce(new ApiError(500));
    store().deleteTransaction("a");
    await flushMutations();
    expect(store().transactions.map((t) => t.id)).toEqual(["a"]);
    expect(toasts).toHaveLength(1);
  });

  it("404 on a delete does not stop the queue behind it", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.delete.mockRejectedValueOnce(new ApiError(404));
    store().deleteTransaction("a");
    store().deleteTransaction("a");
    await flushMutations();
    expect(api.transactions.delete).toHaveBeenCalledTimes(2);
    expect(toasts).toEqual([]);
  });

  it("404 on a delete of other kinds of row is also success, except budgets", async () => {
    const budget = { id: "b", category: "cat-food", amount: 1, month: "2026-03" };
    useStore.setState({ savingsGoals: [goal("g")], budgets: [budget] });
    api.savingsGoals.delete.mockRejectedValueOnce(new ApiError(404));
    api.budgets.delete.mockRejectedValueOnce(new ApiError(404));
    store().deleteSavingsGoal("g");
    store().deleteBudget("b");
    await flushMutations();
    expect(store().savingsGoals).toEqual([]);
    // A budget 404 may mean the server holds the row under another id: roll back and say so.
    expect(store().budgets).toEqual([budget]);
    expect(toasts).toHaveLength(1);
    expect(toasts[0].message).toContain("It no longer exists");
  });

  it.each([
    [400, "The server rejected the data."],
    [401, "Your session has expired. Sign in again."],
  ])("%i rolls back with its own message and no Retry", async (status, text) => {
    api.transactions.create.mockRejectedValueOnce(new ApiError(status));
    store().addTransaction({ ...tx("x") } as Omit<Transaction, "id">);
    await flushMutations();
    expect(store().transactions).toEqual([]);
    expect(toasts[0].message).toBe(`Couldn't save — add transaction. ${text}`);
    expect(toasts[0].action).toBeUndefined();
  });

  it.each([[429], [500], [502], [undefined]])("%s (rate limit / server / network) offers Retry", async (status) => {
    api.transactions.create.mockRejectedValueOnce(status ? new ApiError(status) : new TypeError("fetch failed"));
    store().addTransaction({ ...tx("x") } as Omit<Transaction, "id">);
    await flushMutations();
    expect(toasts[0].message).toBe("Couldn't save — add transaction. Retry?");
    expect(toasts[0].action?.label).toBe("Retry");
  });

  it("a success emits no toast", async () => {
    store().addTransaction({ ...tx("x") } as Omit<Transaction, "id">);
    await flushMutations();
    expect(toasts).toEqual([]);
    expect(store().transactions).toHaveLength(1);
  });

  it("logs only the action and status, never the payload", async () => {
    api.transactions.create.mockRejectedValueOnce(new ApiError(500, "secret detail"));
    store().addTransaction({ ...tx("x"), title: "PRIVATE-TITLE" } as Omit<Transaction, "id">);
    await flushMutations();
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).not.toContain("PRIVATE-TITLE");
    expect(logged).not.toContain("secret detail");
  });
});

// ─── Ordering ──────────────────────────────────────────────

describe("per-id serialisation", () => {
  it("remote calls for the same id run strictly in order", async () => {
    useStore.setState({ transactions: [tx("a")] });
    const first = defer();
    api.transactions.update.mockReturnValueOnce(first.promise);
    store().updateTransaction("a", { title: "one" });
    store().updateTransaction("a", { title: "two" });
    store().deleteTransaction("a");
    await tick();
    expect(api.transactions.update).toHaveBeenCalledTimes(1);
    expect(api.transactions.delete).not.toHaveBeenCalled();
    first.resolve({});
    await flushMutations();
    expect(api.transactions.update.mock.calls.map((c) => c[1])).toEqual([{ title: "one" }, { title: "two" }]);
    expect(api.transactions.delete).toHaveBeenCalledTimes(1);
    const order = [
      api.transactions.update.mock.invocationCallOrder[0],
      api.transactions.update.mock.invocationCallOrder[1],
      api.transactions.delete.mock.invocationCallOrder[0],
    ];
    expect(order).toEqual([...order].sort((x, y) => x - y));
  });

  it("an edit queued right after a create waits for the create", async () => {
    const create = defer();
    api.transactions.create.mockReturnValueOnce(create.promise);
    store().addTransaction({ ...tx("x") } as Omit<Transaction, "id">);
    const id = store().transactions[0].id;
    store().updateTransaction(id, { title: "E" });
    await tick();
    expect(api.transactions.update).not.toHaveBeenCalled();
    create.resolve({});
    await flushMutations();
    expect(api.transactions.update).toHaveBeenCalledWith(id, { title: "E" });
  });

  it("different ids are not serialised against each other", async () => {
    useStore.setState({ transactions: [tx("a"), tx("b")] });
    const a = defer();
    api.transactions.update.mockReturnValueOnce(a.promise);
    store().updateTransaction("a", { title: "A" });
    store().updateTransaction("b", { title: "B" });
    await tick();
    expect(api.transactions.update).toHaveBeenCalledTimes(2);
    a.resolve({});
    await flushMutations();
  });

  it("a bulk op waits for pending row calls in its slice, and later row calls wait for it", async () => {
    useStore.setState({ transactions: [tx("a"), tx("b")] });
    const a = defer();
    const clear = defer();
    api.transactions.update.mockReturnValueOnce(a.promise);
    api.transactions.clear.mockReturnValueOnce(clear.promise);
    store().updateTransaction("a", { title: "A" });
    store().clearTransactions();
    store().addTransaction({ ...tx("n") } as Omit<Transaction, "id">);
    await tick();
    expect(api.transactions.clear).not.toHaveBeenCalled();
    expect(api.transactions.create).not.toHaveBeenCalled();
    a.resolve({});
    await tick();
    expect(api.transactions.clear).toHaveBeenCalledTimes(1);
    expect(api.transactions.create).not.toHaveBeenCalled();
    clear.resolve({});
    await flushMutations();
    expect(api.transactions.create).toHaveBeenCalledTimes(1);
  });

  it("a failed call does not block the queue behind it", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockRejectedValueOnce(new ApiError(500));
    store().updateTransaction("a", { title: "one" });
    store().updateTransaction("a", { amount: 7 });
    await flushMutations();
    expect(api.transactions.update).toHaveBeenCalledTimes(2);
  });
});

// ─── No clobbering ─────────────────────────────────────────

describe("rollback never clobbers a newer change", () => {
  it("older edit fails, newer edit of the same field succeeds: the newer value stays", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockRejectedValueOnce(new ApiError(500));
    store().updateTransaction("a", { title: "older" });
    store().updateTransaction("a", { title: "newer" });
    await flushMutations();
    expect(store().transactions[0].title).toBe("newer");
    expect(toasts).toHaveLength(1);
  });

  it("older edit fails, newer edit touches another field: the failed field is restored, the new one kept", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockRejectedValueOnce(new ApiError(500));
    store().updateTransaction("a", { title: "older" });
    store().updateTransaction("a", { amount: 77 });
    await flushMutations();
    expect(store().transactions[0]).toMatchObject({ title: "T-a", amount: 77 });
  });

  it("both edits of a field fail: it returns to the last server-confirmed value, not the first failed one", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockRejectedValue(new ApiError(500));
    store().updateTransaction("a", { title: "older" });
    store().updateTransaction("a", { title: "newer" });
    await flushMutations();
    expect(store().transactions[0].title).toBe("T-a");
    expect(toasts).toHaveLength(2);
  });

  it("newer edit fails after an older one succeeded: only back to the older value", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockResolvedValueOnce({}).mockRejectedValueOnce(new ApiError(500));
    store().updateTransaction("a", { title: "older" });
    store().updateTransaction("a", { title: "newer" });
    await flushMutations();
    expect(store().transactions[0].title).toBe("older");
  });

  it("a failed bulk clear does not remove a row added after it", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.clear.mockRejectedValueOnce(new ApiError(500));
    store().clearTransactions();
    store().addTransaction({ ...tx("n"), title: "after" } as Omit<Transaction, "id">);
    await flushMutations();
    expect(store().transactions.map((t) => t.title).sort()).toEqual(["T-a", "after"]);
  });

  it("a failed bulk reset keeps an edit made after it", async () => {
    const custom = [
      { id: "cat-food", name: "Mine", color: "#000000", icon: "x" },
      { id: "c2", name: "Other", color: "#000000", icon: "x" },
    ];
    useStore.setState({ categories: custom });
    api.categories.reset.mockRejectedValueOnce(new ApiError(500));
    store().resetCategories();
    store().updateCategory("cat-food", { name: "Renamed" });
    await flushMutations();
    // The reset failed on the server, so the edit applied to the user's own row.
    expect(store().categories.map((c) => c.name)).toEqual(["Renamed", "Other"]);
  });

  it("a failed delete restores the row even if an earlier edit of it failed in between", async () => {
    useStore.setState({ transactions: [tx("a")] });
    const edit = defer();
    api.transactions.update.mockReturnValueOnce(edit.promise);
    api.transactions.delete.mockRejectedValueOnce(new ApiError(500));
    store().updateTransaction("a", { title: "doomed" });
    store().deleteTransaction("a");
    edit.reject(new ApiError(500));
    await flushMutations();
    expect(store().transactions).toHaveLength(1);
    expect(store().transactions[0].title).toBe("T-a");
  });

  it("merchant-map keys are independent", async () => {
    api.merchantMap.set.mockRejectedValueOnce(new ApiError(500));
    store().setMerchantCategory("kfc", "cat-food");
    store().setMerchantCategory("pizza", "cat-food");
    await flushMutations();
    expect(store().merchantMap).toEqual({ pizza: "cat-food" });
  });
});

describe("failed create cancels its dependents", () => {
  it("later edit/delete of a row the server never saw are skipped with a single toast", async () => {
    api.transactions.create.mockRejectedValueOnce(new ApiError(500));
    store().addTransaction({ ...tx("x") } as Omit<Transaction, "id">);
    const id = store().transactions[0].id;
    store().updateTransaction(id, { title: "E" });
    store().deleteTransaction(id);
    await flushMutations();
    expect(api.transactions.update).not.toHaveBeenCalled();
    expect(api.transactions.delete).not.toHaveBeenCalled();
    expect(store().transactions).toEqual([]);
    expect(toasts).toHaveLength(1);
  });
});

// ─── Savings deltas ────────────────────────────────────────

describe("savings use deltas", () => {
  it("addToSavings sends +delta through adjust, never an absolute savedAmount", async () => {
    useStore.setState({ savingsGoals: [goal("g", 100)] });
    store().addToSavings("g", 50);
    expect(store().savingsGoals[0].savedAmount).toBe(150);
    await flushMutations();
    expect(api.savingsGoals.adjust).toHaveBeenCalledWith("g", 50);
    expect(api.savingsGoals.update).not.toHaveBeenCalled();
  });

  it("withdrawFromSavings sends the requested negative delta and clamps locally at 0", async () => {
    useStore.setState({ savingsGoals: [goal("g", 30)] });
    store().withdrawFromSavings("g", 100);
    expect(store().savingsGoals[0].savedAmount).toBe(0);
    await flushMutations();
    expect(api.savingsGoals.adjust).toHaveBeenCalledWith("g", -100);
    expect(api.savingsGoals.update).not.toHaveBeenCalled();
  });

  it("ignores unknown goals and non-finite amounts", async () => {
    useStore.setState({ savingsGoals: [goal("g", 30)] });
    store().addToSavings("nope", 5);
    store().addToSavings("g", Number.NaN);
    await flushMutations();
    expect(api.savingsGoals.adjust).not.toHaveBeenCalled();
    expect(store().savingsGoals[0].savedAmount).toBe(30);
  });

  it("a failed deposit applies the inverse delta, keeping a newer successful deposit", async () => {
    useStore.setState({ savingsGoals: [goal("g", 100)] });
    api.savingsGoals.adjust.mockRejectedValueOnce(new ApiError(500));
    api.savingsGoals.adjust.mockResolvedValueOnce({}); // body without savedAmount: no reconcile
    store().addToSavings("g", 50);
    store().addToSavings("g", 25);
    expect(store().savingsGoals[0].savedAmount).toBe(175);
    await flushMutations();
    expect(store().savingsGoals[0].savedAmount).toBe(125);
    expect(toasts[0].message).toBe("Couldn't save — add funds to savings goal. Retry?");
  });

  it("a failed withdrawal that was clamped restores only what was really removed", async () => {
    useStore.setState({ savingsGoals: [goal("g", 30)] });
    api.savingsGoals.adjust.mockRejectedValueOnce(new ApiError(500));
    store().withdrawFromSavings("g", 100);
    await flushMutations();
    expect(store().savingsGoals[0].savedAmount).toBe(30);
    expect(toasts[0].message).toBe("Couldn't save — withdraw from savings goal. Retry?");
  });

  it("retry re-applies the delta", async () => {
    useStore.setState({ savingsGoals: [goal("g", 100)] });
    api.savingsGoals.adjust.mockRejectedValueOnce(new ApiError(500));
    store().addToSavings("g", 50);
    await flushMutations();
    expect(store().savingsGoals[0].savedAmount).toBe(100);
    retry().onClick();
    expect(store().savingsGoals[0].savedAmount).toBe(150);
    await flushMutations();
    expect(api.savingsGoals.adjust).toHaveBeenCalledTimes(2);
  });

  it("adopts the server balance when nothing newer is pending (two-tab case)", async () => {
    useStore.setState({ savingsGoals: [goal("g", 100)] });
    api.savingsGoals.adjust.mockResolvedValueOnce({ ...goal("g", 400) }); // other tab added 250
    store().addToSavings("g", 50);
    await flushMutations();
    expect(store().savingsGoals[0].savedAmount).toBe(400);
  });

  it("does not adopt a server balance while a newer delta is still in flight", async () => {
    useStore.setState({ savingsGoals: [goal("g", 100)] });
    const second = defer();
    api.savingsGoals.adjust.mockResolvedValueOnce({ ...goal("g", 150) });
    api.savingsGoals.adjust.mockReturnValueOnce(second.promise);
    store().addToSavings("g", 50);
    store().addToSavings("g", 25);
    await tick();
    expect(store().savingsGoals[0].savedAmount).toBe(175); // not reset to 150
    second.resolve({ ...goal("g", 175) });
    await flushMutations();
    expect(store().savingsGoals[0].savedAmount).toBe(175);
  });
});

// ─── Net-worth snapshot merge (T26) ────────────────────────

describe("mergeServerSnapshot", () => {
  const snap = (month: string, assets = 1) => ({ month, assets, liabilities: 0, netWorth: assets });

  it("adds a missing month in order and never calls the API", () => {
    useStore.setState({ netWorthSnapshots: [snap("2026-01"), snap("2026-03")] });
    store().mergeServerSnapshot(snap("2026-02"));
    expect(store().netWorthSnapshots.map((s) => s.month)).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(api.netWorthSnapshots.take).not.toHaveBeenCalled();
  });

  it("never overwrites a local month, and keeps the same array when nothing changes", () => {
    const list = [snap("2026-03", 50)];
    useStore.setState({ netWorthSnapshots: list });
    store().mergeServerSnapshot(snap("2026-03", 999));
    expect(store().netWorthSnapshots).toBe(list);
    expect(store().netWorthSnapshots[0].assets).toBe(50);
  });

  it("keeps only the four snapshot fields", () => {
    useStore.setState({ netWorthSnapshots: [] });
    store().mergeServerSnapshot({ ...snap("2026-03"), userId: "u", id: "x" } as never);
    expect(Object.keys(store().netWorthSnapshots[0]).sort()).toEqual(["assets", "liabilities", "month", "netWorth"]);
  });
});

// ─── Toast plumbing ────────────────────────────────────────

describe("toast bus", () => {
  it("buffers events emitted before a subscriber exists and flushes them on subscribe", () => {
    unsubscribe();
    resetToastBus();
    emitToast({ message: "early" });
    const seen: string[] = [];
    unsubscribe = subscribeToasts((e) => seen.push(e.message));
    expect(seen).toEqual(["early"]);
    emitToast({ message: "late" });
    expect(seen).toEqual(["early", "late"]);
  });

  it("a write that fails before the provider mounts still reaches the first subscriber", async () => {
    unsubscribe();
    resetToastBus();
    api.transactions.create.mockRejectedValueOnce(new ApiError(500));
    store().addTransaction({ ...tx("x") } as Omit<Transaction, "id">);
    await flushMutations();
    const seen: ToastEvent[] = [];
    unsubscribe = subscribeToasts((e) => seen.push(e));
    expect(seen).toHaveLength(1);
    expect(seen[0].message).toContain("Couldn't save");
  });

  it("unsubscribed listeners stop receiving", () => {
    const seen: string[] = [];
    const off = subscribeToasts((e) => seen.push(e.message));
    off();
    emitToast({ message: "x" });
    expect(seen).toEqual([]);
  });

  it("the Toast live region is role=status, aria-live=polite (source check; no DOM in this suite)", () => {
    const src = readFileSync(join(process.cwd(), "src/components/ui/Toast.tsx"), "utf8");
    expect(src).toMatch(/role="status"/);
    expect(src).toMatch(/aria-live="polite"/);
  });
});
