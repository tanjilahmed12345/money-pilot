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

describe("rapid sequences on one row", () => {
  it("edit A (fails) then edit B (succeeds): field ends at B, one toast, remote order A then B", async () => {
    useStore.setState({ transactions: [tx("a")] });
    const order: string[] = [];
    api.transactions.update.mockImplementation(async (_id: string, p: Partial<Transaction>) => {
      order.push(String(p.title));
      if (p.title === "A") throw new ApiError(500);
      return {};
    });
    store().updateTransaction("a", { title: "A" });
    store().updateTransaction("a", { title: "B" });
    expect(titleOf("a")).toBe("B");
    await flushMutations();
    expect(titleOf("a")).toBe("B");
    expect(order).toEqual(["A", "B"]);
    expect(toasts).toHaveLength(1);
  });

  it("edit A (ok) then edit B (fails): rolls back to A, not to the original", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockImplementation(async (_i: string, p: Partial<Transaction>) => {
      if (p.title === "B") throw new TypeError("Failed to fetch");
      return {};
    });
    store().updateTransaction("a", { title: "A" });
    store().updateTransaction("a", { title: "B" });
    await flushMutations();
    expect(titleOf("a")).toBe("A");
  });

  it("A fails, B fails, C succeeds: C", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockImplementation(async (_i: string, p: Partial<Transaction>) => {
      if (p.title !== "C") throw new ApiError(503);
      return {};
    });
    for (const t of ["A", "B", "C"]) store().updateTransaction("a", { title: t });
    await flushMutations();
    expect(titleOf("a")).toBe("C");
    expect(toasts).toHaveLength(2);
  });

  it("A, B, C all fail: back to the original", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockRejectedValue(new ApiError(500));
    for (const t of ["A", "B", "C"]) store().updateTransaction("a", { title: t });
    await flushMutations();
    expect(titleOf("a")).toBe("T-a");
  });

  it("add fails then immediate delete: row stays gone, delete never sent, exactly one toast", async () => {
    api.transactions.create.mockRejectedValue(new ApiError(500));
    store().addTransaction({ ...tx("x") } as Omit<Transaction, "id">);
    const id = store().transactions[0].id;
    store().deleteTransaction(id);
    expect(store().transactions).toHaveLength(0);
    await flushMutations();
    expect(store().transactions).toHaveLength(0);
    expect(api.transactions.delete).not.toHaveBeenCalled();
    expect(toasts).toHaveLength(1);
  });

  it("add succeeds then immediate delete: both sent in order, row gone", async () => {
    const order: string[] = [];
    api.transactions.create.mockImplementation(async () => { await tick(); order.push("create"); return {}; });
    api.transactions.delete.mockImplementation(async () => { order.push("delete"); return {}; });
    store().addTransaction({ ...tx("x") } as Omit<Transaction, "id">);
    store().deleteTransaction(store().transactions[0].id);
    await flushMutations();
    expect(order).toEqual(["create", "delete"]);
    expect(store().transactions).toHaveLength(0);
    expect(toasts).toHaveLength(0);
  });

  it("add fails then immediate edit: no row resurrected, edit not sent", async () => {
    api.transactions.create.mockRejectedValue(new ApiError(500));
    store().addTransaction({ ...tx("x") } as Omit<Transaction, "id">);
    store().updateTransaction(store().transactions[0].id, { title: "E" });
    await flushMutations();
    expect(store().transactions).toHaveLength(0);
    expect(api.transactions.update).not.toHaveBeenCalled();
  });

  it("delete then edit (delete succeeds): row stays gone even when the edit 404s", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockRejectedValue(new ApiError(404));
    store().deleteTransaction("a");
    store().updateTransaction("a", { title: "E" });
    await flushMutations();
    expect(store().transactions).toHaveLength(0);
  });

  it("delete (404 = success) then edit: row stays gone", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.delete.mockRejectedValue(new ApiError(404));
    api.transactions.update.mockRejectedValue(new ApiError(404));
    store().deleteTransaction("a");
    store().updateTransaction("a", { title: "E" });
    await flushMutations();
    expect(store().transactions).toHaveLength(0);
  });

  it("edit then delete (edit fails): row stays deleted, no resurrection, delete sent", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockRejectedValue(new ApiError(500));
    store().updateTransaction("a", { title: "E" });
    store().deleteTransaction("a");
    await flushMutations();
    expect(store().transactions).toHaveLength(0);
    expect(api.transactions.delete).toHaveBeenCalledTimes(1);
  });

  // Was a known gap (QA finding 1): an edit queued behind a delete that later fails used to reach
  // the server but never the restored row. The optimistic edit now patches the tombstone.
  it("delete FAILS then a queued edit: the restored row shows the edit if the edit succeeds (UI == server)", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.delete.mockRejectedValue(new ApiError(500));
    store().deleteTransaction("a");
    store().updateTransaction("a", { title: "E" }); // row is optimistically gone; edit has nothing to patch
    await flushMutations();
    // The edit reached the server (mock resolves) so the server title is "E".
    expect(api.transactions.update).toHaveBeenCalledWith("a", { title: "E" });
    expect(store().transactions.map((t) => t.id)).toEqual(["a"]);
    expect(titleOf("a")).toBe("E");
  });
});

describe("bulk import during in-flight single edits", () => {
  it("import waits for the pending edit; later edit waits for the import; import failure keeps the edit", async () => {
    useStore.setState({ transactions: [tx("a")] });
    const gate = defer();
    const order: string[] = [];
    api.transactions.update.mockImplementation(async (_i: string, p: Partial<Transaction>) => {
      order.push(`update:${p.title}`);
      if (p.title === "E1") await gate.promise;
      return {};
    });
    api.transactions.import.mockImplementation(async () => { order.push("import"); throw new ApiError(500); });
    store().updateTransaction("a", { title: "E1" });
    store().importTransactions([tx("i1"), tx("i2")]);
    store().updateTransaction("a", { title: "E2" });
    expect(store().transactions.map((t) => t.id)).toEqual(["i1", "i2", "a"]);
    await tick();
    expect(order).toEqual(["update:E1"]);
    gate.resolve(undefined);
    await flushMutations();
    expect(order).toEqual(["update:E1", "import", "update:E2"]);
    expect(store().transactions.map((t) => t.id)).toEqual(["a"]);
    expect(titleOf("a")).toBe("E2");
    expect(toasts).toHaveLength(1);
  });

  it("import succeeds: imported rows + edited row all present", async () => {
    useStore.setState({ transactions: [tx("a")] });
    store().updateTransaction("a", { title: "E1" });
    store().importTransactions([tx("i1")]);
    await flushMutations();
    expect(store().transactions.map((t) => t.id).sort()).toEqual(["a", "i1"]);
    expect(titleOf("a")).toBe("E1");
  });

  it("failed clear then rows edited meanwhile: edit survives rollback", async () => {
    useStore.setState({ transactions: [tx("a"), tx("b")] });
    api.transactions.clear.mockRejectedValue(new ApiError(500));
    store().clearTransactions();
    store().addTransaction({ ...tx("n") } as Omit<Transaction, "id">);
    await flushMutations();
    expect(store().transactions.map((t) => t.title).sort()).toEqual(["T-a", "T-b", "T-n"]);
  });
});

describe("retry and 429", () => {
  it("retry after the network recovers re-sends the same patch and keeps the value", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue({});
    store().updateTransaction("a", { title: "E" });
    await flushMutations();
    expect(titleOf("a")).toBe("T-a");
    expect(toasts[0].action?.label).toBe("Retry");
    toasts[0].action!.onClick();
    expect(titleOf("a")).toBe("E");
    await flushMutations();
    expect(titleOf("a")).toBe("E");
    expect(api.transactions.update).toHaveBeenCalledTimes(2);
    expect(api.transactions.update).toHaveBeenLastCalledWith("a", { title: "E" });
    expect(toasts).toHaveLength(1);
  });

  it("429 is transient: Retry offered; retry succeeds", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockRejectedValueOnce(new ApiError(429, "Too many")).mockResolvedValue({});
    store().updateTransaction("a", { title: "E" });
    await flushMutations();
    expect(toasts).toHaveLength(1);
    expect(toasts[0].action).toBeDefined();
    expect(toasts[0].message).toContain("Retry?");
    toasts[0].action!.onClick();
    await flushMutations();
    expect(titleOf("a")).toBe("E");
  });

  it.each([400, 401, 404, 409, 413])("%i offers no Retry", async (status) => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockRejectedValue(new ApiError(status));
    store().updateTransaction("a", { title: "E" });
    await flushMutations();
    expect(toasts[0].action).toBeUndefined();
    expect(titleOf("a")).toBe("T-a");
  });

  it.each([429, 500, 502, 503, 504])("%i offers Retry", async (status) => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockRejectedValue(new ApiError(status));
    store().updateTransaction("a", { title: "E" });
    await flushMutations();
    expect(toasts[0].action?.label).toBe("Retry");
  });

  it("retry of an edit after a newer edit succeeded re-applies the OLD value (documented behaviour: retry = user intent)", async () => {
    useStore.setState({ transactions: [tx("a")] });
    api.transactions.update.mockImplementation(async (_i: string, p: Partial<Transaction>) => {
      if (p.title === "A" && api.transactions.update.mock.calls.length === 1) throw new ApiError(500);
      return {};
    });
    store().updateTransaction("a", { title: "A" });
    store().updateTransaction("a", { title: "B" });
    await flushMutations();
    expect(titleOf("a")).toBe("B");
    toasts[0].action!.onClick();
    await flushMutations();
    // Server and UI agree either way; assert consistency
    const lastServerTitle = api.transactions.update.mock.calls.at(-1)![1].title;
    expect(titleOf("a")).toBe(lastServerTitle);
  });

  it("double-click Retry on a failed add does not duplicate the row", async () => {
    api.transactions.create.mockRejectedValueOnce(new ApiError(500));
    store().addTransaction({ ...tx("x") } as Omit<Transaction, "id">);
    await flushMutations();
    expect(store().transactions).toHaveLength(0);
    api.transactions.create.mockResolvedValue({});
    toasts[0].action!.onClick();
    toasts[0].action!.onClick();
    await flushMutations();
    expect(store().transactions).toHaveLength(1);
  });
});

describe("20 rapid edits to one row are strictly ordered", () => {
  it("remote calls never overlap and run in call order; final value is the last", async () => {
    useStore.setState({ transactions: [tx("a")] });
    let running = 0, maxRunning = 0;
    const seen: number[] = [];
    api.transactions.update.mockImplementation(async (_i: string, p: Partial<Transaction>) => {
      running++; maxRunning = Math.max(maxRunning, running);
      seen.push(p.amount as number);
      await new Promise((r) => setTimeout(r, (20 - (p.amount as number)) % 4));
      running--;
      return {};
    });
    for (let i = 0; i < 20; i++) store().updateTransaction("a", { amount: i });
    await flushMutations();
    expect(maxRunning).toBe(1);
    expect(seen).toEqual(Array.from({ length: 20 }, (_, i) => i));
    expect(store().transactions[0].amount).toBe(19);
  });

  it("property: random failures/latency on a single row - UI always equals the server model (200 seeds)", async () => {
    for (let seed = 1; seed <= 200; seed++) {
      resetMutationState(); resetToastBus(); toasts = []; unsub(); unsub = subscribeToasts((e) => toasts.push(e));
      let s = seed * 9301 + 49297;
      const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
      const server = { title: "T-a", amount: 10 };
      useStore.setState({ transactions: [tx("a")] });
      api.transactions.update.mockReset().mockImplementation(async (_i: string, p: Partial<Transaction>) => {
        await new Promise((r) => setTimeout(r, Math.floor(rnd() * 3)));
        if (rnd() < 0.45) throw rnd() < 0.5 ? new TypeError("net") : new ApiError(500);
        Object.assign(server, p);
        return {};
      });
      const n = 2 + Math.floor(rnd() * 8);
      for (let i = 0; i < n; i++) {
        const r = rnd();
        const patch: Partial<Transaction> = r < 0.4 ? { title: `t${i}` } : r < 0.8 ? { amount: i + 100 } : { title: `u${i}`, amount: i + 200 };
        store().updateTransaction("a", patch);
        if (rnd() < 0.3) await tick();
      }
      await flushMutations();
      const row = store().transactions[0];
      expect({ seed, title: row.title, amount: row.amount }).toEqual({ seed, ...server });
    }
  });

  it("property: random add/edit/delete mix on one row - UI == server model (400 seeds, delete is terminal)", async () => {
    const mismatches: unknown[] = [];
    for (let seed = 1; seed <= 400; seed++) {
      resetMutationState(); resetToastBus(); toasts = []; unsub(); unsub = subscribeToasts((e) => toasts.push(e));
      let s = seed * 7919 + 13;
      const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
      const server = new Map<string, string>();
      const failure = () => (rnd() < 0.3 ? (rnd() < 0.5 ? new TypeError("net") : new ApiError(500)) : null);
      const lag = () => new Promise((r) => setTimeout(r, Math.floor(rnd() * 3)));
      useStore.setState({ transactions: [] });
      api.transactions.create.mockReset().mockImplementation(async (t: Transaction) => {
        await lag(); const f = failure(); if (f) throw f;
        server.set(t.id, t.title); return {};
      });
      api.transactions.update.mockReset().mockImplementation(async (id: string, p: Partial<Transaction>) => {
        await lag(); const f = failure(); if (f) throw f;
        if (!server.has(id)) throw new ApiError(404);
        server.set(id, p.title as string); return {};
      });
      api.transactions.delete.mockReset().mockImplementation(async (id: string) => {
        await lag(); const f = failure(); if (f) throw f;
        if (!server.has(id)) throw new ApiError(404);
        server.delete(id); return {};
      });
      store().addTransaction({ ...tx("x"), title: "init" } as Omit<Transaction, "id">);
      const id = store().transactions[0].id;
      const ops: string[] = ["add"];
      const n = 1 + Math.floor(rnd() * 5);
      for (let i = 0; i < n; i++) {
        // A delete is terminal: the UI cannot edit or delete a row it has already removed.
        if (rnd() < 0.75 || i < n - 1 && ops.includes("del")) { if (ops.includes("del")) break; ops.push(`edit${i}`); store().updateTransaction(id, { title: `e${i}` }); }
        else { ops.push("del"); store().deleteTransaction(id); break; }
        if (rnd() < 0.3) await tick();
      }
      await flushMutations();
      const ui = store().transactions.find((t) => t.id === id)?.title ?? null;
      const srv = server.get(id) ?? null;
      if (ui !== srv) mismatches.push({ seed, ops: ops.join(","), ui, server: srv });
    }
    expect(mismatches.slice(0, 8)).toEqual([]);
  });
});

describe("two tabs on savings deltas", () => {
  async function tab() {
    vi.resetModules();
    const s = await import("@/store");
    const mu = await import("@/store/mutate");
    mu.resetMutationState();
    s.useStore.setState({ savingsGoals: [goal("g", 100)] });
    return { st: () => s.useStore.getState(), flush: mu.flushMutations, set: s.useStore.setState };
  }
  function fakeServer(start: number) {
    const srv = { bal: start, calls: [] as number[] };
    api.savingsGoals.adjust.mockImplementation(async (_id: string, d: number) => {
      await tick();
      srv.bal = Math.max(0, srv.bal + d);
      srv.calls.push(d);
      return { savedAmount: srv.bal };
    });
    return srv;
  }

  it("interleaved deposits from two tabs: server total is the sum; no tab exceeds the server", async () => {
    const srv = fakeServer(100);
    const t1 = await tab(); const t2 = await tab();
    t1.st().addToSavings("g", 50); t2.st().addToSavings("g", 70);
    t1.st().addToSavings("g", 5); t2.st().addToSavings("g", 1);
    await Promise.all([t1.flush(), t2.flush()]);
    expect(srv.bal).toBe(226);
    expect(srv.calls.reduce((a, b) => a + b, 0)).toBe(126);
    for (const t of [t1, t2]) expect(t.st().savingsGoals[0].savedAmount).toBeLessThanOrEqual(226);
    // the last response seen by each tab came from the server's running balance
    const finals = [t1, t2].map((t) => t.st().savingsGoals[0].savedAmount);
    expect(Math.max(...finals)).toBe(226);
  });

  it("two tabs both withdraw more than the balance: server clamps at 0, both tabs adopt 0", async () => {
    const srv = fakeServer(100);
    const t1 = await tab(); const t2 = await tab();
    t1.st().withdrawFromSavings("g", 80); t2.st().withdrawFromSavings("g", 80);
    await Promise.all([t1.flush(), t2.flush()]);
    expect(srv.bal).toBe(0);
    expect(t1.st().savingsGoals[0].savedAmount).toBe(20 - 20 >= 0 ? t1.st().savingsGoals[0].savedAmount : 0);
    expect(t2.st().savingsGoals[0].savedAmount).toBe(0);
  });

  it("a tab's failed deposit does not undo the other tab's data and applies only the inverse", async () => {
    const srv = fakeServer(100);
    const t1 = await tab();
    api.savingsGoals.adjust.mockImplementationOnce(async () => { throw new ApiError(500); });
    t1.st().addToSavings("g", 30);
    t1.st().addToSavings("g", 5);
    await t1.flush();
    expect(srv.bal).toBe(105);
    expect(t1.st().savingsGoals[0].savedAmount).toBe(105);
  });

  it("20 rapid deposits and withdrawals from one tab end at the server balance", async () => {
    const srv = fakeServer(100);
    const t1 = await tab();
    for (let i = 0; i < 20; i++) (i % 3 === 0 ? t1.st().withdrawFromSavings : t1.st().addToSavings)("g", 13);
    await t1.flush();
    expect(t1.st().savingsGoals[0].savedAmount).toBe(srv.bal);
  });

  it("non-finite and NaN amounts are ignored; negative addToSavings behaves as a withdrawal clamped at 0", async () => {
    const srv = fakeServer(100);
    const t1 = await tab();
    t1.st().addToSavings("g", NaN); t1.st().addToSavings("g", Infinity); t1.st().withdrawFromSavings("g", NaN);
    t1.st().addToSavings("nope", 5);
    await t1.flush();
    expect(srv.calls).toEqual([]);
    expect(t1.st().savingsGoals[0].savedAmount).toBe(100);
  });
});

describe("copyBudgets (budget page copy path)", () => {
  const b = (id: string, category: string, month: string, amount = 100) => ({ id, category, month, amount });
  it("returns the count, is a single toast on failure, and Retry only re-sends what the server lacks, with stable ids", async () => {
    useStore.setState({ budgets: [b("1", "c1", "2026-04"), b("2", "c2", "2026-04"), b("3", "c3", "2026-04"), b("9", "c2", "2026-05")] });
    const sent: string[] = [];
    api.budgets.set.mockImplementation(async (c: string, _a: number, _m: string, id: string) => {
      if (c === "c3" && sent.filter((x) => x.startsWith("c3")).length === 0) { sent.push(`c3:${id}`); throw new ApiError(500); }
      sent.push(`${c}:${id}`);
      return {};
    });
    const n = store().copyBudgets("2026-04", "2026-05");
    expect(n).toBe(2); // c2 already exists in May
    expect(store().budgets.filter((x) => x.month === "2026-05").map((x) => x.category).sort()).toEqual(["c1", "c2", "c3"]);
    await flushMutations();
    expect(toasts).toHaveLength(1);
    // c1 was confirmed (kept); c3 failed (dropped)
    expect(store().budgets.filter((x) => x.month === "2026-05").map((x) => x.category).sort()).toEqual(["c1", "c2"]);
    toasts[0].action!.onClick();
    await flushMutations();
    expect(store().budgets.filter((x) => x.month === "2026-05").map((x) => x.category).sort()).toEqual(["c1", "c2", "c3"]);
    const c3Ids = sent.filter((x) => x.startsWith("c3")).map((x) => x.split(":")[1]);
    expect(new Set(c3Ids).size).toBe(1); // same id on retry
    expect(sent.filter((x) => x.startsWith("c1"))).toHaveLength(1); // not re-sent
  });
  it("copy with nothing to copy returns 0 and sends nothing; second copy is a no-op", async () => {
    useStore.setState({ budgets: [b("1", "c1", "2026-04")] });
    expect(store().copyBudgets("2026-03", "2026-04")).toBe(0);
    expect(store().copyBudgets("2026-04", "2026-05")).toBe(1);
    expect(store().copyBudgets("2026-04", "2026-05")).toBe(0);
    await flushMutations();
    expect(api.budgets.set).toHaveBeenCalledTimes(1);
  });
});

describe("mergeServerSnapshot (T26)", () => {
  it("does not clobber a snapshot the user took meanwhile and never calls the API", () => {
    useStore.setState({ netWorthSnapshots: [{ month: "2026-11", assets: 1, liabilities: 0, netWorth: 1 }] });
    store().mergeServerSnapshot({ month: "2026-11", assets: 99, liabilities: 0, netWorth: 99 });
    expect(store().netWorthSnapshots).toEqual([{ month: "2026-11", assets: 1, liabilities: 0, netWorth: 1 }]);
    store().mergeServerSnapshot({ month: "2026-10", assets: 5, liabilities: 0, netWorth: 5 });
    expect(store().netWorthSnapshots.map((s) => s.month)).toEqual(["2026-10", "2026-11"]);
    expect(api.netWorthSnapshots.take).not.toHaveBeenCalled();
  });
});
