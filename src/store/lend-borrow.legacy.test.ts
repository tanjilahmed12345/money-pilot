/**
 * T22 round 2: legacy pair ambiguity (identical entries) and reconciling the local legacy guess
 * with the `pairedTransactionId` the server reports. Real store and mutate engine, mocked `api`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const f = () => vi.fn();
  return {
    api: {
      fetchAll: f(),
      transactions: { create: f(), update: f(), delete: f() },
      lendBorrow: { create: f(), update: f(), delete: f() },
    },
  };
});
vi.mock("@/lib/api", () => ({ api: m.api }));

import { useStore } from "@/store";
import { flushMutations, resetMutationState } from "@/store/mutate";
import { resetToastBus } from "@/lib/toast-bus";
import { DEFAULT_CATEGORIES, DEFAULT_SETTINGS } from "@/lib/constants";
import { pairedTransactionId } from "@/lib/lend-borrow-pair";
import type { LendBorrowTransaction, Transaction } from "@/types";

const { api } = m;
const store = () => useStore.getState();

const A = "3b241101-e2bb-4255-8caf-4136c566a962";
const lbRow = (over: Partial<LendBorrowTransaction> = {}): LendBorrowTransaction => ({
  id: A, person: "Rahim", amount: 500, type: "lent", method: "bKash", date: "2026-03-10", note: "", ...over,
});
const pairTx = (id: string, over: Partial<Transaction> = {}): Transaction => ({
  id, title: "Lent to Rahim", amount: 500, type: "expense", category: "cat-others", date: "2026-03-10",
  notes: "bKash (Lend & Borrow)", ...over,
});
const other = (id: string): Transaction => pairTx(id, { title: "Lunch", notes: "", category: "cat-food", amount: 20 });

beforeEach(() => {
  for (const fn of [api.fetchAll, api.transactions.create, api.transactions.update, api.transactions.delete,
    api.lendBorrow.create, api.lendBorrow.update, api.lendBorrow.delete]) fn.mockReset().mockResolvedValue({});
  resetMutationState();
  resetToastBus();
  vi.spyOn(console, "error").mockImplementation(() => {});
  useStore.setState({ transactions: [], categories: DEFAULT_CATEGORIES, lendBorrowTransactions: [], settings: DEFAULT_SETTINGS });
});
afterEach(() => vi.restoreAllMocks());

describe("identical look-alike entries (A/B)", () => {
  // A and B are identical. B is legacy (its pair TB has a random id); A's deterministic pair is missing.
  beforeEach(() => {
    useStore.setState({
      lendBorrowTransactions: [lbRow(), lbRow({ id: "entry-b" })],
      transactions: [pairTx("TB"), other("t-other")],
    });
  });

  it("editing A does not touch B's legacy pair", async () => {
    store().updateLendBorrow(A, { amount: 750 });
    expect(store().transactions.find((t) => t.id === "TB")?.amount).toBe(500);
    await flushMutations();
  });

  it("deleting A does not remove B's legacy pair", async () => {
    store().deleteLendBorrow(A);
    expect(store().transactions.map((t) => t.id)).toEqual(["TB", "t-other"]);
    await flushMutations();
  });

  it("when B has its own deterministic pair, the legacy transaction can be A's", () => {
    useStore.setState({ transactions: [pairTx("TA"), pairTx(pairedTransactionId("entry-b")), other("t-other")] });
    store().updateLendBorrow(A, { amount: 750 });
    expect(store().transactions.find((t) => t.id === "TA")?.amount).toBe(750);
    expect(store().transactions.find((t) => t.id === pairedTransactionId("entry-b"))?.amount).toBe(500);
  });
});

describe("reconciling the local legacy guess with the server's answer", () => {
  // "guess" is the only local match; "real" is what the server may report instead.
  beforeEach(() => {
    useStore.setState({
      lendBorrowTransactions: [lbRow()],
      transactions: [pairTx("guess"), pairTx("real", { amount: 501 }), other("t-other")],
    });
  });

  it("update: server patched a different transaction -> guess restored, server's one patched", async () => {
    api.lendBorrow.update.mockResolvedValueOnce({ pairedTransactionId: "real" });
    store().updateLendBorrow(A, { amount: 750 });
    expect(store().transactions.find((t) => t.id === "guess")?.amount).toBe(750); // optimistic guess
    await flushMutations();
    expect(store().transactions.find((t) => t.id === "guess")?.amount).toBe(500);
    expect(store().transactions.find((t) => t.id === "real")?.amount).toBe(750);
  });

  it("update: server touched nothing -> the guess is restored", async () => {
    api.lendBorrow.update.mockResolvedValueOnce({ pairedTransactionId: null });
    store().updateLendBorrow(A, { amount: 750, person: "Karim" });
    await flushMutations();
    expect(store().transactions.find((t) => t.id === "guess")).toEqual(pairTx("guess"));
    expect(store().transactions.find((t) => t.id === "real")?.amount).toBe(501);
  });

  it("update: server confirms the same pair, or reports none (old server) -> nothing changes", async () => {
    api.lendBorrow.update.mockResolvedValueOnce({ pairedTransactionId: "guess" });
    store().updateLendBorrow(A, { amount: 750 });
    await flushMutations();
    expect(store().transactions.find((t) => t.id === "guess")?.amount).toBe(750);
    api.lendBorrow.update.mockResolvedValueOnce({});
    store().updateLendBorrow(A, { amount: 800 });
    await flushMutations();
    expect(store().transactions.find((t) => t.id === "guess")?.amount).toBe(800);
  });

  it("update: a newer local edit of the guessed row is never clobbered by the restore", async () => {
    api.lendBorrow.update.mockResolvedValueOnce({ pairedTransactionId: "real" });
    store().updateLendBorrow(A, { amount: 750 });
    // the user (or something else) changed the amount again before the reply
    useStore.setState({ transactions: store().transactions.map((t) => (t.id === "guess" ? { ...t, amount: 999 } : t)) });
    await flushMutations();
    expect(store().transactions.find((t) => t.id === "guess")?.amount).toBe(999);
  });

  it("delete: server removed a different transaction -> guess back at its place, server's one gone", async () => {
    api.lendBorrow.delete.mockResolvedValueOnce({ success: true, pairedTransactionId: "real" });
    store().deleteLendBorrow(A);
    expect(store().transactions.map((t) => t.id)).toEqual(["real", "t-other"]);
    await flushMutations();
    expect(store().transactions.map((t) => t.id)).toEqual(["guess", "t-other"]);
  });

  it("delete: server removed nothing -> the guess comes back", async () => {
    api.lendBorrow.delete.mockResolvedValueOnce({ success: true, pairedTransactionId: null });
    store().deleteLendBorrow(A);
    await flushMutations();
    expect(store().transactions.map((t) => t.id)).toEqual(["guess", "real", "t-other"]);
  });

  it("delete: server confirms the guessed pair -> it stays removed", async () => {
    api.lendBorrow.delete.mockResolvedValueOnce({ success: true, pairedTransactionId: "guess" });
    store().deleteLendBorrow(A);
    await flushMutations();
    expect(store().transactions.map((t) => t.id)).toEqual(["real", "t-other"]);
  });
});
