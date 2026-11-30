/**
 * T20 round 2 (review fixes): savings edit never sends savedAmount, budget id adoption,
 * non-idempotent Retry rules, Retry skipped over newer work, hook robustness, import dedupe,
 * tombstone state, toast timing/roles. Real store + real mutate engine, mocked api.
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
import { flushMutations, mutate, resetMutationState, tombstones } from "@/store/mutate";
import { ApiError } from "@/lib/api-error";
import { resetToastBus, subscribeToasts, type ToastEvent } from "@/lib/toast-bus";
import { DEFAULT_CATEGORIES, DEFAULT_SETTINGS } from "@/lib/constants";
import type { Budget, SavingsGoal, Transaction } from "@/types";

const { api } = m;
const store = () => useStore.getState();
const allFns = (obj: object): ReturnType<typeof vi.fn>[] =>
  Object.values(obj).flatMap((v) => (typeof v === "function" ? [v as ReturnType<typeof vi.fn>] : allFns(v)));
function defer<T = unknown>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}
const tick = () => new Promise<void>((r) => setTimeout(r, 0));
const tx = (id: string, over: Partial<Transaction> = {}): Transaction => ({
  id, title: `T-${id}`, amount: 10, type: "expense", category: "cat-food", date: "2026-03-01", notes: "", ...over,
});
const goal = (id: string, savedAmount = 100): SavingsGoal => ({
  id, name: "Trip", targetAmount: 1000, savedAmount, color: "#3b82f6", icon: "x", deadline: "",
});

let toasts: ToastEvent[] = [];
let unsub: () => void;
beforeEach(() => {
  for (const fn of allFns(api)) fn.mockReset().mockResolvedValue({});
  resetMutationState();
  resetToastBus();
  toasts = [];
  unsub = subscribeToasts((e) => toasts.push(e));
  vi.spyOn(console, "error").mockImplementation(() => {});
  useStore.setState({
    transactions: [], categories: DEFAULT_CATEGORIES, budgets: [], recurringTransactions: [], savingsGoals: [],
    assets: [], liabilities: [], netWorthSnapshots: [], merchantMap: {}, aiSummary: null,
    lendBorrowTransactions: [], settings: DEFAULT_SETTINGS,
  });
});
afterEach(() => {
  unsub();
  vi.restoreAllMocks();
});

// ─── M1 ────────────────────────────────────────────────────

describe("M1: goal edits never send savedAmount", () => {
  it("strips savedAmount from the payload and does not apply it locally", async () => {
    useStore.setState({ savingsGoals: [goal("g", 100)] });
    store().updateSavingsGoal("g", { name: "Renamed", savedAmount: 5 });
    expect(store().savingsGoals[0]).toMatchObject({ name: "Renamed", savedAmount: 100 });
    await flushMutations();
    expect(api.savingsGoals.update).toHaveBeenCalledTimes(1);
    expect(api.savingsGoals.update).toHaveBeenCalledWith("g", { name: "Renamed" });
  });

  it("an edit carrying only savedAmount sends nothing", async () => {
    useStore.setState({ savingsGoals: [goal("g", 100)] });
    store().updateSavingsGoal("g", { savedAmount: 0 });
    await flushMutations();
    expect(api.savingsGoals.update).not.toHaveBeenCalled();
    expect(store().savingsGoals[0].savedAmount).toBe(100);
  });

  it("a deposit from another tab survives an edit: balance only moves through adjust", async () => {
    useStore.setState({ savingsGoals: [goal("g", 100)] });
    api.savingsGoals.adjust.mockResolvedValueOnce({ ...goal("g", 400) }); // other tab deposited 250 earlier
    store().addToSavings("g", 50);
    await flushMutations();
    expect(store().savingsGoals[0].savedAmount).toBe(400);
    store().updateSavingsGoal("g", { name: "Trip 2", savedAmount: 100 });
    await flushMutations();
    expect(store().savingsGoals[0].savedAmount).toBe(400);
    expect(JSON.stringify(api.savingsGoals.update.mock.calls)).not.toContain("savedAmount");
  });

  it("create still sends the initial savedAmount", async () => {
    store().addSavingsGoal({ ...goal("x", 0) } as Omit<SavingsGoal, "id">);
    await flushMutations();
    expect(api.savingsGoals.create.mock.calls[0][0].savedAmount).toBe(0);
  });

  it("the goals page edit payload does not include savedAmount (source check)", () => {
    const src = readFileSync(join(process.cwd(), "src/app/goals/page.tsx"), "utf8");
    const data = src.slice(src.indexOf("const data = {"), src.indexOf("if (editItem)"));
    expect(data).not.toMatch(/savedAmount/);
  });
});

// ─── M2 ────────────────────────────────────────────────────

describe("M2: budgets adopt the server's id", () => {
  it("swaps the local id for the server id when nothing else is queued, so a later delete hits the real row", async () => {
    api.budgets.set.mockResolvedValueOnce({ id: "server-id", category: "cat-food", amount: 5, month: "2026-03" });
    store().setBudget("cat-food", 5, "2026-03");
    const localId = store().budgets[0].id;
    expect(localId).not.toBe("server-id");
    await flushMutations();
    expect(store().budgets.map((b) => b.id)).toEqual(["server-id"]);
    store().deleteBudget("server-id");
    await flushMutations();
    expect(api.budgets.delete).toHaveBeenCalledWith("server-id");
    expect(store().budgets).toEqual([]);
  });

  it("keeps the local id but aliases it when later calls are queued on it", async () => {
    const create = defer();
    api.budgets.set.mockReturnValueOnce(create.promise);
    store().setBudget("cat-food", 5, "2026-03");
    const localId = store().budgets[0].id;
    store().deleteBudget(localId); // queued behind the create, still using the local id
    create.resolve({ id: "server-id" });
    await flushMutations();
    expect(api.budgets.delete).toHaveBeenCalledWith("server-id"); // resolved through the alias
    expect(store().budgets).toEqual([]);
  });

  it("a queued re-set of the same budget upserts with the server id", async () => {
    const create = defer();
    api.budgets.set.mockReturnValueOnce(create.promise);
    store().setBudget("cat-food", 5, "2026-03");
    store().setBudget("cat-food", 9, "2026-03");
    create.resolve({ id: "server-id" });
    await flushMutations();
    expect(api.budgets.set).toHaveBeenLastCalledWith("cat-food", 9, "2026-03", "server-id");
  });

  it("the id stays when the server echoes the same id, or sends none", async () => {
    store().setBudget("cat-food", 5, "2026-03");
    const id = store().budgets[0].id;
    api.budgets.set.mockResolvedValueOnce({ id });
    store().setBudget("overall", 5, "2026-03");
    await flushMutations();
    expect(store().budgets.map((b) => b.id)).toContain(id);
    expect(store().budgets).toHaveLength(2);
  });

  it("drops the local duplicate if a row with the server's id is already in state", async () => {
    useStore.setState({ budgets: [{ id: "server-id", category: "cat-food", amount: 1, month: "2026-03" }] });
    api.budgets.set.mockResolvedValueOnce({ id: "server-id" });
    // a different month so setBudget takes the create path
    store().setBudget("cat-food", 5, "2026-04");
    await flushMutations();
    expect(store().budgets.map((b) => b.id)).toEqual(["server-id"]);
  });

  it("copyBudgets adopts server ids too", async () => {
    useStore.setState({ budgets: [{ id: "p1", category: "cat-food", amount: 1, month: "2026-02" }] });
    api.budgets.set.mockResolvedValueOnce({ id: "server-copy" });
    store().copyBudgets("2026-02", "2026-03");
    await flushMutations();
    expect(store().budgets.filter((b) => b.month === "2026-03").map((b) => b.id)).toEqual(["server-copy"]);
  });

  it("a budget delete 404 is NOT success: rolled back with a message", async () => {
    const b: Budget = { id: "b1", category: "cat-food", amount: 5, month: "2026-03" };
    useStore.setState({ budgets: [b] });
    api.budgets.delete.mockRejectedValueOnce(new ApiError(404));
    store().deleteBudget("b1");
    await flushMutations();
    expect(store().budgets).toEqual([b]);
    expect(toasts[0].message).toContain("It no longer exists");
  });

  it("resetMutationState clears aliases", async () => {
    api.budgets.set.mockResolvedValueOnce({ id: "server-id" });
    const create = defer();
    api.budgets.set.mockReset().mockReturnValueOnce(create.promise);
    store().setBudget("cat-food", 5, "2026-03");
    const localId = store().budgets[0].id;
    store().deleteBudget(localId);
    create.resolve({ id: "server-id" });
    await flushMutations();
    resetMutationState();
    useStore.setState({ budgets: [{ id: localId, category: "x", amount: 1, month: "2026-03" }] });
    store().deleteBudget(localId);
    await flushMutations();
    expect(api.budgets.delete).toHaveBeenLastCalledWith(localId);
  });
});

// ─── M4 ────────────────────────────────────────────────────

describe("M4: Retry rules", () => {
  const goalState = () => useStore.setState({ savingsGoals: [goal("g", 100)] });

  it.each([
    ["a network error", () => new TypeError("Failed to fetch")],
    ["a timeout abort", () => new DOMException("The operation timed out.", "TimeoutError")],
  ])("adjust after %s: rolled back, no Retry, says it may have gone through", async (_n, err) => {
    goalState();
    api.savingsGoals.adjust.mockRejectedValueOnce(err());
    store().addToSavings("g", 50);
    await flushMutations();
    expect(store().savingsGoals[0].savedAmount).toBe(100);
    expect(toasts[0].action).toBeUndefined();
    expect(toasts[0].message).toBe(
      "Couldn't save — add funds to savings goal. It may or may not have gone through; refresh to check before trying again."
    );
  });

  it.each([429, 500, 502, 503, 504])("adjust after %i offers Retry (it definitely did not apply)", async (status) => {
    goalState();
    api.savingsGoals.adjust.mockRejectedValueOnce(new ApiError(status));
    store().withdrawFromSavings("g", 10);
    await flushMutations();
    expect(toasts[0].action?.label).toBe("Retry");
    expect(toasts[0].message).toBe("Couldn't save — withdraw from savings goal. Retry?");
  });

  it.each([400, 404, 409])("adjust after %i offers no Retry", async (status) => {
    goalState();
    api.savingsGoals.adjust.mockRejectedValueOnce(new ApiError(status));
    store().addToSavings("g", 10);
    await flushMutations();
    expect(toasts[0].action).toBeUndefined();
  });

  it("idempotent writes keep Retry after a network error", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    store().updateTransaction("a", { title: "E" });
    await flushMutations();
    expect(toasts[0].action?.label).toBe("Retry");
  });

  it("retry toasts persist until dismissed (duration 0); others last 8 s", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockRejectedValueOnce(new ApiError(500)).mockRejectedValueOnce(new ApiError(400));
    store().updateTransaction("a", { title: "E" });
    store().updateTransaction("a", { amount: 1 });
    await flushMutations();
    expect(toasts[0].duration).toBe(0);
    expect(toasts[1].duration).toBe(8000);
  });

  it("Retry of an edit is skipped, with a notice, when a newer change touched the row", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockRejectedValueOnce(new ApiError(500));
    store().updateTransaction("a", { title: "older" });
    await flushMutations();
    store().updateTransaction("a", { amount: 99 }); // newer change on the same row
    await flushMutations();
    toasts[0].action!.onClick();
    await flushMutations();
    expect(api.transactions.update).toHaveBeenCalledTimes(2); // the older one was not re-sent
    expect(store().transactions[0]).toMatchObject({ title: "T-a", amount: 99 });
    expect(toasts.at(-1)).toMatchObject({ message: "Newer changes were kept.", type: "info" });
  });

  it("Retry of an edit still works when nothing newer happened", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockRejectedValueOnce(new ApiError(500));
    store().updateTransaction("a", { title: "E" });
    await flushMutations();
    toasts[0].action!.onClick();
    await flushMutations();
    expect(store().transactions[0].title).toBe("E");
    expect(api.transactions.update).toHaveBeenCalledTimes(2);
  });

  it("the Retry action is single-use at the engine level", async () => {
    api.transactions.create.mockRejectedValueOnce(new ApiError(500));
    store().addTransaction({ ...tx("x") } as Omit<Transaction, "id">);
    await flushMutations();
    toasts[0].action!.onClick();
    toasts[0].action!.onClick();
    await flushMutations();
    expect(api.transactions.create).toHaveBeenCalledTimes(2);
  });
});

// ─── L1 ────────────────────────────────────────────────────

describe("L1: a throwing hook cannot poison a key chain", () => {
  const run = async (hooks: Record<string, () => void>, ok: boolean) => {
    const order: string[] = [];
    const first = mutate(() => ({
      action: "first",
      keys: ["transactions:k"],
      apply: () => {},
      remote: ok ? async () => ({}) : async () => Promise.reject(new ApiError(500)),
      ...hooks,
    }));
    const second = mutate(() => ({
      action: "second",
      keys: ["transactions:k"],
      apply: () => {},
      remote: async () => void order.push("second ran"),
    }));
    await Promise.all([first, second]);
    await flushMutations();
    return order;
  };

  it("onSuccess throws", async () => {
    expect(await run({ onSuccess: () => { throw new Error("boom"); } }, true)).toEqual(["second ran"]);
  });
  it("rollback throws", async () => {
    expect(await run({ rollback: () => { throw new Error("boom"); } }, false)).toEqual(["second ran"]);
    expect(toasts).toHaveLength(1); // the failure is still reported
  });
  it("cleanup throws", async () => {
    expect(await run({ cleanup: () => { throw new Error("boom"); } }, true)).toEqual(["second ran"]);
  });
  it("a throwing hook does not leak data into the log", async () => {
    await run({ onSuccess: () => { throw new Error("PRIVATE"); } }, true);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("PRIVATE");
  });
  it("inflight accounting recovers: flush resolves and later mutations run", async () => {
    await run({ onSuccess: () => { throw new Error("boom"); } }, true);
    store().addTransaction({ ...tx("x") } as Omit<Transaction, "id">);
    await flushMutations();
    expect(api.transactions.create).toHaveBeenCalledTimes(1);
  });
});

// ─── L4 ────────────────────────────────────────────────────

describe("L4: import skips ids already present", () => {
  it("does not duplicate an existing row", async () => {
    useStore.setState({ transactions: [tx("a", { title: "mine" })] });
    store().importTransactions([tx("a", { title: "dup" }), tx("b")]);
    expect(store().transactions.map((t) => t.id)).toEqual(["b", "a"]);
    expect(store().transactions.find((t) => t.id === "a")?.title).toBe("mine");
    await flushMutations();
    expect(api.transactions.import).toHaveBeenCalledTimes(1);
  });

  it("a failed import removes only the rows it added, never the pre-existing duplicate", async () => {
    useStore.setState({ transactions: [tx("a", { title: "mine" })] });
    api.transactions.import.mockRejectedValueOnce(new ApiError(500));
    store().importTransactions([tx("a", { title: "dup" }), tx("b")]);
    await flushMutations();
    expect(store().transactions.map((t) => t.id)).toEqual(["a"]);
    expect(store().transactions[0].title).toBe("mine");
  });
});

// ─── QA finding 1 / item 10 ────────────────────────────────

describe("tombstones", () => {
  it("an edit queued behind a delete that FAILS is in the restored row (UI == server)", async () => {
    useStore.setState({ transactions: [tx("a"), tx("b")] });
    api.transactions.delete.mockRejectedValueOnce(new ApiError(500));
    store().deleteTransaction("a");
    store().updateTransaction("a", { title: "E", amount: 7 });
    await flushMutations();
    expect(store().transactions.map((t) => t.id)).toEqual(["a", "b"]);
    expect(store().transactions[0]).toMatchObject({ title: "E", amount: 7 });
  });

  it("if both the delete and the queued edit fail, the original row comes back", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.delete.mockRejectedValueOnce(new ApiError(500));
    api.transactions.update.mockRejectedValueOnce(new ApiError(500));
    store().deleteTransaction("a");
    store().updateTransaction("a", { title: "E" });
    await flushMutations();
    expect(store().transactions[0].title).toBe("T-a");
  });

  it("if the delete succeeds the row stays gone", async () => {
    useStore.setState({ transactions: [tx("a")] });
    store().deleteTransaction("a");
    store().updateTransaction("a", { title: "E" });
    await flushMutations();
    expect(store().transactions).toEqual([]);
  });

  it("tombstone state lives in mutate.ts and resetMutationState clears it", () => {
    tombstones.set("transactions:z", { row: { id: "z" } });
    resetMutationState();
    expect(tombstones.size).toBe(0);
  });

  it("tombstones are released once the queue is idle", async () => {
    useStore.setState({ transactions: [tx("a")] });
    store().deleteTransaction("a");
    expect(tombstones.size).toBe(1);
    await flushMutations();
    expect(tombstones.size).toBe(0);
  });
});

// ─── L5 / M4 UI (source checks: no DOM in this suite) ──────

describe("Toast component", () => {
  const src = readFileSync(join(process.cwd(), "src/components/ui/Toast.tsx"), "utf8");
  it("uses role=alert for errors and role=status/aria-live=polite for the rest", () => {
    expect(src).toMatch(/role="alert"/);
    expect(src).toMatch(/role="status"/);
    expect(src).toMatch(/aria-live="polite"/);
  });
  it("hides the decorative glyphs from assistive tech", () => {
    expect(src).toMatch(/aria-hidden="true"[\s\S]*TOAST_ICONS/);
  });
  it("pauses on hover and focus, and caps visible toasts at 3", () => {
    expect(src).toMatch(/onMouseEnter/);
    expect(src).toMatch(/onFocus/);
    expect(src).toMatch(/MAX_VISIBLE = 3/);
    expect(src).toMatch(/toasts\.slice\(0, MAX_VISIBLE\)/);
  });
  it("action buttons are single-use and disabled during the exit animation", () => {
    expect(src).toMatch(/disabled=\{used \|\| exiting\}/);
    expect(src).toMatch(/usedRef\.current/);
  });
});

void tick;
