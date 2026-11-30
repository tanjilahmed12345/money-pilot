/**
 * T31: demo data load / remove through the REAL store and mutate engine against a mocked `api`
 * (same harness as mutate.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
      demoData: { remove: f() },
      resetAll: f(),
    },
  };
});

vi.mock("@/lib/api", () => ({ api: m.api }));

import { useStore } from "@/store";
import { flushMutations, resetMutationState } from "@/store/mutate";
import { ApiError } from "@/lib/api-error";
import { resetToastBus, subscribeToasts, type ToastEvent } from "@/lib/toast-bus";
import { DEFAULT_CATEGORIES, DEFAULT_SETTINGS } from "@/lib/constants";
import { DEMO_GOAL_SUFFIX, DEMO_NOTES, LEGACY_DEMO_NOTES, generateDemoData } from "@/lib/demo-data";
import type { Budget, SavingsGoal, Transaction } from "@/types";

const { api } = m;
const store = () => useStore.getState();

function allFns(obj: object): ReturnType<typeof vi.fn>[] {
  return Object.values(obj).flatMap((v) => (typeof v === "function" ? [v as ReturnType<typeof vi.fn>] : allFns(v)));
}

const own = (id: string, over: Partial<Transaction> = {}): Transaction => ({
  id,
  title: `Own-${id}`,
  amount: 10,
  type: "expense",
  category: "cat-food",
  date: "2026-03-01",
  notes: "",
  ...over,
});
const demoTx = (id: string, notes = DEMO_NOTES): Transaction => own(id, { title: `Demo-${id}`, notes });
const goal = (id: string, name: string): SavingsGoal => ({
  id,
  name,
  targetAmount: 1000,
  savedAmount: 100,
  color: "#3b82f6",
  icon: "x",
  deadline: "",
});
const budget = (id: string, category: string): Budget => ({ id, category, amount: 100, month: "2026-12" });

let toasts: ToastEvent[] = [];
let unsubscribe: () => void;

beforeEach(() => {
  for (const fn of allFns(api)) fn.mockReset().mockResolvedValue({});
  resetMutationState();
  resetToastBus();
  toasts = [];
  unsubscribe = subscribeToasts((e) => toasts.push(e));
  vi.spyOn(console, "error").mockImplementation(() => {});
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
});

afterEach(() => {
  unsubscribe();
  vi.restoreAllMocks();
});

describe("loadDemoData", () => {
  it("adds transactions with ONE import request, the goal and two budgets", async () => {
    const res = store().loadDemoData();
    expect(res).not.toBeNull();
    await flushMutations();
    expect(api.transactions.import).toHaveBeenCalledTimes(1);
    expect(api.transactions.import.mock.calls[0][0]).toHaveLength(res!.transactions);
    expect(api.transactions.create).not.toHaveBeenCalled();
    expect(store().transactions).toHaveLength(res!.transactions);
    expect(store().transactions.every((t) => t.notes === DEMO_NOTES)).toBe(true);
    expect(api.savingsGoals.create).toHaveBeenCalledTimes(1);
    expect(store().savingsGoals).toHaveLength(1);
    expect(api.budgets.set).toHaveBeenCalledTimes(2);
    expect(res!.budgetIds).toHaveLength(2);
    expect(store().budgets.map((b) => b.id).sort()).toEqual([...res!.budgetIds].sort());
    expect(toasts).toHaveLength(0);
  });

  it("refuses when the user already has data and changes nothing", async () => {
    useStore.setState({ transactions: [own("mine")] });
    expect(store().loadDemoData()).toBeNull();
    await flushMutations();
    expect(store().transactions.map((t) => t.id)).toEqual(["mine"]);
    expect(store().savingsGoals).toEqual([]);
    expect(store().budgets).toEqual([]);
    expect(api.transactions.import).not.toHaveBeenCalled();
    expect(api.savingsGoals.create).not.toHaveBeenCalled();
    expect(api.budgets.set).not.toHaveBeenCalled();
  });

  it("a double call is a no-op: no duplicate rows, one request each", async () => {
    const first = store().loadDemoData();
    const second = store().loadDemoData();
    expect(first).not.toBeNull();
    expect(second).toBeNull();
    await flushMutations();
    expect(api.transactions.import).toHaveBeenCalledTimes(1);
    expect(api.savingsGoals.create).toHaveBeenCalledTimes(1);
    expect(api.budgets.set).toHaveBeenCalledTimes(2);
    expect(store().savingsGoals).toHaveLength(1);
    expect(store().budgets).toHaveLength(2);
  });

  it("does not create a second demo goal after a failed import is retried", async () => {
    api.transactions.import.mockRejectedValueOnce(new ApiError(400));
    expect(store().loadDemoData()).not.toBeNull();
    await flushMutations();
    expect(store().transactions).toEqual([]); // the import rolled back
    expect(store().savingsGoals).toHaveLength(1); // the goal stayed
    expect(store().loadDemoData()).not.toBeNull(); // user tries again
    await flushMutations();
    expect(store().transactions.length).toBeGreaterThan(0);
    expect(store().savingsGoals.filter((g) => g.name.endsWith(DEMO_GOAL_SUFFIX))).toHaveLength(1);
    expect(api.savingsGoals.create).toHaveBeenCalledTimes(1);
  });

  it("never overwrites a budget the user already has for that month", async () => {
    const { budgets: planned } = generateDemoData({ categories: DEFAULT_CATEGORIES });
    const month = planned[0].month;
    useStore.setState({ budgets: [{ id: "mine", category: "overall", amount: 1, month }] });
    const res = store().loadDemoData();
    await flushMutations();
    expect(store().budgets.find((b) => b.id === "mine")?.amount).toBe(1);
    expect(res!.budgetIds).not.toContain("mine");
    expect(api.budgets.set).toHaveBeenCalledTimes(1);
  });
});

describe("removeDemoData", () => {
  const seed = () =>
    useStore.setState({
      transactions: [own("t-own-1"), demoTx("d1"), own("t-own-2", { notes: "Demo data for my talk" }), demoTx("d2", LEGACY_DEMO_NOTES)],
      savingsGoals: [goal("g-own", "New laptop"), goal("g-demo", `Trip${DEMO_GOAL_SUFFIX}`)],
      budgets: [budget("b-own", "overall"), budget("b-demo", "cat-food")],
    });

  it("removes only demo rows in ONE request and keeps the user's own rows", async () => {
    seed();
    const onSuccess = vi.fn();
    const removed = store().removeDemoData(["b-demo"], onSuccess);
    expect(removed).toMatchObject({ transactionIds: ["d1", "d2"], goalIds: ["g-demo"], budgetIds: ["b-demo"] });
    // optimistic
    expect(store().transactions.map((t) => t.id)).toEqual(["t-own-1", "t-own-2"]);
    expect(store().savingsGoals.map((g) => g.id)).toEqual(["g-own"]);
    expect(store().budgets.map((b) => b.id)).toEqual(["b-own"]);
    expect(onSuccess).not.toHaveBeenCalled(); // not before the server answered
    await flushMutations();
    expect(api.demoData.remove).toHaveBeenCalledTimes(1);
    expect(api.demoData.remove).toHaveBeenCalledWith({ budgetIds: ["b-demo"], goalIds: ["g-demo"] });
    expect(api.transactions.delete).not.toHaveBeenCalled();
    expect(api.savingsGoals.delete).not.toHaveBeenCalled();
    expect(api.budgets.delete).not.toHaveBeenCalled();
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(toasts).toHaveLength(0);
    expect(store().transactions.map((t) => t.id)).toEqual(["t-own-1", "t-own-2"]);
  });

  it("only the remembered budget ids are removed, never an unremembered budget", async () => {
    seed();
    store().removeDemoData([]);
    await flushMutations();
    expect(store().budgets.map((b) => b.id)).toEqual(["b-own", "b-demo"]);
    expect(api.demoData.remove).toHaveBeenCalledWith({ budgetIds: [], goalIds: ["g-demo"] });
  });

  it("a double call is a no-op", async () => {
    seed();
    expect(store().removeDemoData(["b-demo"])).not.toBeNull();
    expect(store().removeDemoData(["b-demo"])).toBeNull();
    await flushMutations();
    expect(api.demoData.remove).toHaveBeenCalledTimes(1);
  });

  it("does nothing, and sends nothing, when there is no demo data", async () => {
    useStore.setState({ transactions: [own("a")], savingsGoals: [goal("g", "Car")], budgets: [budget("b", "overall")] });
    expect(store().removeDemoData(["b-not-demo-but-remembered"])).toBeNull();
    await flushMutations();
    expect(api.demoData.remove).not.toHaveBeenCalled();
    expect(store().transactions).toHaveLength(1);
    expect(store().budgets).toHaveLength(1);
  });

  it("a failure rolls back everything with exactly one toast, and onSuccess never runs", async () => {
    seed();
    const before = {
      transactions: store().transactions.map((t) => t.id).sort(),
      goals: store().savingsGoals.map((g) => g.id).sort(),
      budgets: store().budgets.map((b) => b.id).sort(),
    };
    api.demoData.remove.mockRejectedValueOnce(new ApiError(500));
    const onSuccess = vi.fn();
    store().removeDemoData(["b-demo"], onSuccess);
    expect(store().transactions.map((t) => t.id)).toEqual(["t-own-1", "t-own-2"]);
    await flushMutations();
    expect(store().transactions.map((t) => t.id).sort()).toEqual(before.transactions);
    expect(store().savingsGoals.map((g) => g.id).sort()).toEqual(before.goals);
    expect(store().budgets.map((b) => b.id).sort()).toEqual(before.budgets);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(toasts).toHaveLength(1);
    expect(toasts[0].message).toBe("Couldn't save — remove demo data. Retry?");
    expect(toasts[0].action?.label).toBe("Retry");
  });

  it("a rolled-back removal keeps rows added meanwhile, and Retry removes again", async () => {
    seed();
    api.demoData.remove.mockRejectedValueOnce(new ApiError(503));
    const onSuccess = vi.fn();
    store().removeDemoData(["b-demo"], onSuccess);
    store().addTransaction({ ...own("x"), title: "Added meanwhile" } as Omit<Transaction, "id">);
    await flushMutations();
    expect(store().transactions.some((t) => t.title === "Added meanwhile")).toBe(true);
    expect(store().transactions.filter((t) => t.notes === DEMO_NOTES || t.notes === LEGACY_DEMO_NOTES)).toHaveLength(2);

    toasts[0].action!.onClick();
    await flushMutations();
    expect(api.demoData.remove).toHaveBeenCalledTimes(2);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(store().transactions.some((t) => t.notes === DEMO_NOTES)).toBe(false);
    expect(store().transactions.some((t) => t.title === "Added meanwhile")).toBe(true);
    expect(store().transactions.some((t) => t.id === "t-own-1")).toBe(true);
  });

  it("a 4xx also rolls back (nothing was deleted on the server)", async () => {
    seed();
    api.demoData.remove.mockRejectedValueOnce(new ApiError(400));
    store().removeDemoData(["b-demo"]);
    await flushMutations();
    expect(store().transactions).toHaveLength(4);
    expect(toasts).toHaveLength(1);
  });
});
