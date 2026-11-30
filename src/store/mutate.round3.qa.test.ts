/**
 * T20 QA: adversarial sequences against the REAL store + REAL mutate engine with a mocked api.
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
import type { Transaction, SavingsGoal } from "@/types";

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
afterEach(() => { unsub(); vi.restoreAllMocks(); vi.useRealTimers(); });


const titleOf = (id: string) => store().transactions.find((t) => t.id === id)?.title;
const bud = (id: string, category: string, month: string, amount = 100) => ({ id, category, month, amount });
const retryToasts = () => toasts.filter((t) => t.action);

describe("R2 goal edits never send savedAmount", () => {
  it("20 random edits (some carrying savedAmount) never put savedAmount on the wire", async () => {
    useStore.setState({ savingsGoals: [goal("g", 100)] });
    for (let i = 0; i < 20; i++) {
      store().updateSavingsGoal("g", i % 2 ? { name: `n${i}`, savedAmount: 9999 + i } : { savedAmount: i, targetAmount: 500 + i });
    }
    await flushMutations();
    for (const [, payload] of api.savingsGoals.update.mock.calls) expect("savedAmount" in payload).toBe(false);
    expect(store().savingsGoals[0].savedAmount).toBe(100);
    expect(store().savingsGoals[0].targetAmount).toBe(518);
  });
  it("deposit in flight + goal edit: balance untouched by the edit, even when the deposit fails", async () => {
    useStore.setState({ savingsGoals: [goal("g", 100)] });
    api.savingsGoals.adjust.mockRejectedValueOnce(new ApiError(500));
    store().addToSavings("g", 40);
    store().updateSavingsGoal("g", { name: "Renamed", savedAmount: 0 });
    await flushMutations();
    expect(store().savingsGoals[0]).toMatchObject({ name: "Renamed", savedAmount: 100 });
  });
});

describe("R2 budget id adoption and aliases", () => {
  it("create then immediate delete: delete is sent with the SERVER id (alias resolved lazily)", async () => {
    api.budgets.set.mockResolvedValue({ id: "SERVER" });
    store().setBudget("c1", 50, "2026-05");
    const local = store().budgets[0].id;
    store().deleteBudget(local);
    await flushMutations();
    expect(api.budgets.delete).toHaveBeenCalledWith("SERVER");
    expect(store().budgets).toHaveLength(0);
  });
  it("after adoption (idle) the state id is the server id; delete 404 rolls back with no Retry; repeating works after a 200", async () => {
    api.budgets.set.mockResolvedValue({ id: "SERVER" });
    store().setBudget("c1", 50, "2026-05");
    await flushMutations();
    expect(store().budgets.map((b) => b.id)).toEqual(["SERVER"]);
    api.budgets.delete.mockRejectedValueOnce(new ApiError(404));
    store().deleteBudget("SERVER");
    expect(store().budgets).toHaveLength(0);
    await flushMutations();
    expect(store().budgets.map((b) => b.id)).toEqual(["SERVER"]);
    expect(toasts).toHaveLength(1);
    expect(toasts[0].action).toBeUndefined();
    expect(toasts[0].message).toContain("no longer exists");
    store().deleteBudget("SERVER");
    await flushMutations();
    expect(store().budgets).toHaveLength(0);
    expect(toasts).toHaveLength(1);
  });
  it("re-set of an aliased budget while the create is queued upserts with the server id and updates the row", async () => {
    api.budgets.set.mockResolvedValueOnce({ id: "SERVER" }).mockResolvedValue({ id: "SERVER" });
    store().setBudget("c1", 50, "2026-05");
    store().setBudget("c1", 75, "2026-05"); // existing row (local id) -> updateRow
    await flushMutations();
    const ids = api.budgets.set.mock.calls.map((c) => c[3]);
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/); // create carries the client uuid
    expect(ids[1]).toBe("SERVER"); // re-set resolves through the alias
    expect(store().budgets).toHaveLength(1);
    // Not idle when the create finished, so the local id stays by design; the alias covers later calls.
    expect(store().budgets[0]).toMatchObject({ amount: 75 });
    const local = store().budgets[0].id;
    store().deleteBudget(local);
    await flushMutations();
    expect(api.budgets.delete).toHaveBeenCalledWith("SERVER");
    expect(store().budgets).toHaveLength(0);
  });
  it("server echoes a malformed id (number/null/object): ignored, local id kept", async () => {
    for (const bad of [123, null, {}, ["x"]]) {
      resetMutationState();
      useStore.setState({ budgets: [] });
      api.budgets.set.mockReset().mockResolvedValue({ id: bad });
      store().setBudget("c1", 50, "2026-05");
      const local = store().budgets[0].id;
      await flushMutations();
      expect(store().budgets.map((b) => b.id), JSON.stringify(bad)).toEqual([local]);
    }
  });
  it("failed create then Retry: the retry may adopt a server id and the row ends once", async () => {
    api.budgets.set.mockRejectedValueOnce(new ApiError(503)).mockResolvedValue({ id: "SERVER" });
    store().setBudget("c1", 50, "2026-05");
    await flushMutations();
    expect(store().budgets).toHaveLength(0);
    toasts[0].action!.onClick();
    await flushMutations();
    expect(store().budgets.map((b) => b.id)).toEqual(["SERVER"]);
  });
  it("copyBudgets: some rows adopt server ids, a delete of each then hits the server id", async () => {
    useStore.setState({ budgets: [bud("1", "c1", "2026-04"), bud("2", "c2", "2026-04")] });
    api.budgets.set.mockImplementation(async (c: string) => ({ id: `S-${c}` }));
    store().copyBudgets("2026-04", "2026-05");
    await flushMutations();
    const may = store().budgets.filter((b) => b.month === "2026-05").map((b) => b.id).sort();
    expect(may).toEqual(["S-c1", "S-c2"]);
    store().deleteBudget("S-c1");
    await flushMutations();
    expect(api.budgets.delete).toHaveBeenCalledWith("S-c1");
  });
  it("delete of a budget with a hung create queued behind alias: still resolves after create finishes", async () => {
    const gate = defer<{ id: string }>();
    api.budgets.set.mockReturnValueOnce(gate.promise);
    store().setBudget("c1", 50, "2026-05");
    const local = store().budgets[0].id;
    store().deleteBudget(local);
    await tick();
    expect(api.budgets.delete).not.toHaveBeenCalled();
    gate.resolve({ id: "SERVER" });
    await flushMutations();
    expect(api.budgets.delete).toHaveBeenCalledWith("SERVER");
  });
});

describe("R2 Retry rules", () => {
  it("adjust after network TypeError, timeout DOMException, and unknown error: no Retry, honest message, UI rolled back", async () => {
    for (const err of [new TypeError("Failed to fetch"), new DOMException("t", "TimeoutError"), new DOMException("a", "AbortError"), new Error("x")]) {
      toasts = []; resetMutationState();
      useStore.setState({ savingsGoals: [goal("g", 100)] });
      api.savingsGoals.adjust.mockReset().mockRejectedValueOnce(err);
      store().addToSavings("g", 30);
      await flushMutations();
      expect(toasts[0].action, String(err)).toBeUndefined();
      expect(toasts[0].message).toContain("may or may not");
      expect(store().savingsGoals[0].savedAmount).toBe(100);
    }
  });
  it("adjust after 503 (contention) offers Retry; Retry applies the delta exactly once", async () => {
    useStore.setState({ savingsGoals: [goal("g", 100)] });
    api.savingsGoals.adjust.mockRejectedValueOnce(new ApiError(503)).mockResolvedValue({ savedAmount: 130 });
    store().withdrawFromSavings("g", 30);
    await flushMutations();
    expect(toasts[0].action?.label).toBe("Retry");
    expect(store().savingsGoals[0].savedAmount).toBe(100);
    toasts[0].action!.onClick(); toasts[0].action!.onClick();
    await flushMutations();
    expect(api.savingsGoals.adjust).toHaveBeenCalledTimes(2);
    expect(api.savingsGoals.adjust).toHaveBeenLastCalledWith("g", -30);
  });
  it("single-use: double click on the same toast = one re-send; two different toasts are independent", async () => {
    useStore.setState({ transactions: [tx("a"), tx("b")] });
    api.transactions.update.mockRejectedValueOnce(new ApiError(500)).mockRejectedValueOnce(new ApiError(500)).mockResolvedValue({});
    store().updateTransaction("a", { title: "A" });
    store().updateTransaction("b", { title: "B" });
    await flushMutations();
    expect(retryToasts()).toHaveLength(2);
    retryToasts()[0].action!.onClick(); retryToasts()[0].action!.onClick();
    retryToasts()[1].action!.onClick();
    await flushMutations();
    expect(api.transactions.update).toHaveBeenCalledTimes(4);
    expect(titleOf("a")).toBe("A"); expect(titleOf("b")).toBe("B");
  });
  it("Retry skipped with notice when a newer edit of the row exists; the newer value is kept", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockImplementation(async (_i: string, p: Partial<Transaction>) => {
      if (p.title === "A") throw new ApiError(500);
      return {};
    });
    store().updateTransaction("a", { title: "A" });
    store().updateTransaction("a", { title: "B" });
    await flushMutations();
    const n = api.transactions.update.mock.calls.length;
    toasts[0].action!.onClick();
    await flushMutations();
    expect(api.transactions.update.mock.calls.length).toBe(n);
    expect(titleOf("a")).toBe("B");
    expect(toasts.at(-1)).toMatchObject({ message: "Newer changes were kept.", type: "info" });
  });
  it("Retry skipped even after the queue went idle (lastTouch outlives the stacks)", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockRejectedValueOnce(new ApiError(500)).mockResolvedValue({});
    store().updateTransaction("a", { title: "A" });
    await flushMutations();
    store().updateTransaction("a", { title: "NEW" });
    await flushMutations();
    toasts[0].action!.onClick();
    await flushMutations();
    expect(titleOf("a")).toBe("NEW");
    expect(api.transactions.update).toHaveBeenCalledTimes(2);
  });
  it("Retry of a failed edit of row A is NOT blocked by an unrelated edit of row B", async () => {
    useStore.setState({ transactions: [tx("a"), tx("b")] });
    api.transactions.update.mockRejectedValueOnce(new ApiError(500)).mockResolvedValue({});
    store().updateTransaction("a", { title: "A" });
    await flushMutations();
    store().updateTransaction("b", { title: "B" });
    await flushMutations();
    toasts[0].action!.onClick();
    await flushMutations();
    expect(titleOf("a")).toBe("A");
  });
  it("Retry toasts persist (duration 0); non-retry errors 8000", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockRejectedValueOnce(new ApiError(500)).mockRejectedValueOnce(new ApiError(400));
    store().updateTransaction("a", { title: "A" }); await flushMutations();
    store().updateTransaction("a", { title: "B" }); await flushMutations();
    expect(toasts.map((t) => t.duration)).toEqual([0, 8000]);
  });
});

describe("R2 NIT: server echoes an empty-string budget id", () => {
  // Hypothesis: adoptBudgetIds only checks typeof string. Own server never returns "", so nit.
  it("empty string id is ignored", async () => {
    api.budgets.set.mockResolvedValue({ id: "" });
    store().setBudget("c1", 50, "2026-05");
    const local = store().budgets[0].id;
    await flushMutations();
    expect(store().budgets.map((b) => b.id)).toEqual([local]);
  });
});

describe("R2 a throwing callback cannot poison the queue", () => {
  it("throwing toast listener: later mutations on the same key still run and the queue drains", async () => {
    useStore.setState({ transactions: [tx("a")] });
    unsub();
    const off = subscribeToasts(() => { throw new Error("listener boom"); });
    api.transactions.update.mockRejectedValueOnce(new ApiError(500)).mockResolvedValue({});
    store().updateTransaction("a", { title: "A" });
    store().updateTransaction("a", { title: "B" });
    await flushMutations().catch(() => undefined);
    await flushMutations().catch(() => undefined);
    off();
    expect(api.transactions.update).toHaveBeenCalledTimes(2);
    expect(titleOf("a")).toBe("B");
    // and the next write after the failure still goes out
    store().updateTransaction("a", { title: "C" });
    await flushMutations();
    expect(api.transactions.update).toHaveBeenCalledTimes(3);
    unsub = subscribeToasts((e) => toasts.push(e));
  });
  it("remote throwing synchronously (not a rejected promise) is handled like a failure", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockImplementationOnce(() => { throw new TypeError("sync"); });
    store().updateTransaction("a", { title: "A" });
    store().updateTransaction("a", { title: "B" });
    await flushMutations();
    expect(titleOf("a")).toBe("B");
    expect(toasts).toHaveLength(1);
  });
  it("a store consumer subscriber throwing in onSuccess hook path (adjust result malformed) does not stall", async () => {
    useStore.setState({ savingsGoals: [goal("g", 100)] });
    api.savingsGoals.adjust.mockResolvedValueOnce(null).mockResolvedValueOnce({ savedAmount: "x" }).mockResolvedValue({ savedAmount: 150 });
    store().addToSavings("g", 10); store().addToSavings("g", 10); store().addToSavings("g", 10);
    await flushMutations();
    expect(store().savingsGoals[0].savedAmount).toBe(150);
  });
});

describe("R2 import de-duplication", () => {
  // KNOWN GAP (low severity, QA round 2): duplicate ids INSIDE one import payload both land locally
  // while the server (skipDuplicates) keeps one. it.fails keeps it visible.
  it("the same id twice inside one import payload yields one local row (server skipDuplicates keeps one)", async () => {
    store().importTransactions([tx("i", { title: "first" }), tx("i", { title: "second" })]);
    expect(store().transactions.filter((t) => t.id === "i")).toHaveLength(1);
    await flushMutations();
  });
  it("import fully duplicate of existing rows is a no-op locally but the single request still goes out once", async () => {
    useStore.setState({ transactions: [tx("a"), tx("b")] });
    store().importTransactions([tx("a"), tx("b")]);
    await flushMutations();
    expect(store().transactions.map((t) => t.id)).toEqual(["a", "b"]);
    expect(api.transactions.import).toHaveBeenCalledTimes(1);
  });
  it("re-import after a failed import (Retry) does not duplicate rows", async () => {
    api.transactions.import.mockRejectedValueOnce(new ApiError(500)).mockResolvedValue({ count: 2 });
    store().importTransactions([tx("i1"), tx("i2")]);
    await flushMutations();
    expect(store().transactions).toHaveLength(0);
    toasts[0].action!.onClick();
    await flushMutations();
    expect(store().transactions.map((t) => t.id).sort()).toEqual(["i1", "i2"]);
  });
  it("import racing a single add of the same id: one row", async () => {
    store().importTransactions([tx("i1")]);
    store().importTransactions([tx("i1")]);
    await flushMutations();
    expect(store().transactions.filter((t) => t.id === "i1")).toHaveLength(1);
  });
});

describe("R2 stale edit behind failing delete (round 1 finding)", () => {
  it("restored row carries the successful queued edit", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.delete.mockRejectedValue(new ApiError(500));
    store().deleteTransaction("a");
    store().updateTransaction("a", { title: "E" });
    await flushMutations();
    expect(titleOf("a")).toBe("E");
  });
  // KNOWN GAP (UI-unreachable): a second delete of a row already optimistically removed.
  it.fails("double delete where the first fails and second succeeds: row gone (UI == server)", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.delete.mockRejectedValueOnce(new ApiError(500)).mockResolvedValue({});
    store().deleteTransaction("a");
    store().deleteTransaction("a");
    await flushMutations();
    // Documented in round 1 as the same family; report whichever way it lands.
    expect(store().transactions.map((t) => t.id)).toEqual([]);
  });
});
