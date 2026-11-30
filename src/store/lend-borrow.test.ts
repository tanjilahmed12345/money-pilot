/**
 * T22: lend/borrow entries and their paired transaction change together in the store.
 * Real Zustand store and mutate engine against a mocked `api`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const f = () => vi.fn();
  return {
    api: {
      fetchAll: f(),
      transactions: { create: f(), update: f(), delete: f(), clear: f(), import: f() },
      lendBorrow: { create: f(), update: f(), delete: f() },
    },
  };
});
vi.mock("@/lib/api", () => ({ api: m.api }));

import { useStore } from "@/store";
import { flushMutations, resetMutationState } from "@/store/mutate";
import { ApiError } from "@/lib/api-error";
import { resetToastBus, subscribeToasts, type ToastEvent } from "@/lib/toast-bus";
import { DEFAULT_CATEGORIES, DEFAULT_SETTINGS } from "@/lib/constants";
import { pairedTransactionId } from "@/lib/lend-borrow-pair";
import type { LendBorrowTransaction, Transaction } from "@/types";

const { api } = m;
const store = () => useStore.getState();

let toasts: ToastEvent[] = [];
let unsubscribe: () => void;

const entry = (over: Partial<LendBorrowTransaction> = {}): Omit<LendBorrowTransaction, "id"> => ({
  person: "Rahim",
  amount: 500,
  type: "lent",
  method: "bKash",
  date: "2026-03-10",
  note: "",
  ...over,
});

const LB_ID = "3b241101-e2bb-4255-8caf-4136c566a962";
const lbRow = (over: Partial<LendBorrowTransaction> = {}): LendBorrowTransaction => ({ id: LB_ID, ...entry(), ...over });
const pairTx = (id: string, over: Partial<Transaction> = {}): Transaction => ({
  id,
  title: "Lent to Rahim",
  amount: 500,
  type: "expense",
  category: "cat-others",
  date: "2026-03-10",
  notes: "bKash (Lend & Borrow)",
  ...over,
});
const other = (id: string): Transaction => pairTx(id, { title: "Lunch", notes: "", category: "cat-food", amount: 20 });

beforeEach(() => {
  for (const fn of [
    api.fetchAll, api.transactions.create, api.transactions.update, api.transactions.delete,
    api.transactions.clear, api.transactions.import, api.lendBorrow.create, api.lendBorrow.update,
    api.lendBorrow.delete,
  ]) fn.mockReset().mockResolvedValue({});
  resetMutationState();
  resetToastBus();
  toasts = [];
  unsubscribe = subscribeToasts((e) => toasts.push(e));
  vi.spyOn(console, "error").mockImplementation(() => {});
  useStore.setState({
    transactions: [other("t-other")],
    categories: DEFAULT_CATEGORIES,
    lendBorrowTransactions: [],
    settings: DEFAULT_SETTINGS,
  });
});

afterEach(() => {
  unsubscribe();
  vi.restoreAllMocks();
});

describe("addLendBorrow", () => {
  it("inserts the entry and the paired transaction optimistically with the deterministic id, in one request", async () => {
    store().addLendBorrow(entry());
    const [lb] = store().lendBorrowTransactions;
    const paired = store().transactions.find((t) => t.id === pairedTransactionId(lb.id));
    expect(paired).toMatchObject({
      title: "Lent to Rahim",
      type: "expense",
      amount: 500,
      date: "2026-03-10",
      category: "cat-others",
      notes: "bKash (Lend & Borrow)",
    });
    await flushMutations();
    expect(api.lendBorrow.create).toHaveBeenCalledTimes(1);
    expect(api.lendBorrow.create).toHaveBeenCalledWith({ ...lb, category: "cat-others" });
    // The page no longer creates the paired transaction itself.
    expect(api.transactions.create).not.toHaveBeenCalled();
  });

  it("borrowed maps to income; an explicit category is used for both the row and the request", async () => {
    store().addLendBorrow(entry({ type: "borrowed", note: "rent" }), "cat-food");
    const [lb] = store().lendBorrowTransactions;
    expect(store().transactions.find((t) => t.id === pairedTransactionId(lb.id))).toMatchObject({
      title: "Borrowed from Rahim",
      type: "income",
      category: "cat-food",
      notes: "bKash · rent (Lend & Borrow)",
    });
    await flushMutations();
    expect(api.lendBorrow.create).toHaveBeenCalledWith(expect.objectContaining({ category: "cat-food" }));
  });

  it("defaults to the user's own Others category when it has another id", () => {
    useStore.setState({ categories: [{ id: "my-others", name: "OTHERS", color: "#000000", icon: "x" }] });
    store().addLendBorrow(entry());
    expect(store().transactions[0].category).toBe("my-others");
  });

  it("falls back to cat-others when there is no Others category", () => {
    useStore.setState({ categories: [] });
    store().addLendBorrow(entry());
    expect(store().transactions[0].category).toBe("cat-others");
  });

  it("a failed create rolls BOTH rows back and keeps other rows", async () => {
    api.lendBorrow.create.mockRejectedValueOnce(new ApiError(500));
    store().addLendBorrow(entry());
    expect(store().lendBorrowTransactions).toHaveLength(1);
    expect(store().transactions).toHaveLength(2);
    await flushMutations();
    expect(store().lendBorrowTransactions).toHaveLength(0);
    expect(store().transactions.map((t) => t.id)).toEqual(["t-other"]);
    expect(toasts).toHaveLength(1);
    expect(toasts[0].message).toMatch(/add lend\/borrow entry/);
  });

  it("a Retry after a network failure re-adds both rows with the same ids", async () => {
    api.lendBorrow.create.mockRejectedValueOnce(new ApiError(500));
    store().addLendBorrow(entry());
    const id = store().lendBorrowTransactions[0].id;
    await flushMutations();
    toasts[0].action!.onClick();
    expect(store().lendBorrowTransactions.map((r) => r.id)).toEqual([id]);
    expect(store().transactions.some((t) => t.id === pairedTransactionId(id))).toBe(true);
    await flushMutations();
    expect(api.lendBorrow.create).toHaveBeenCalledTimes(2);
  });
});

describe("updateLendBorrow", () => {
  beforeEach(() => {
    useStore.setState({
      lendBorrowTransactions: [lbRow()],
      transactions: [pairTx(pairedTransactionId(LB_ID)), other("t-other")],
    });
  });

  it("updates amount, date, title, type and notes of the pair; the request carries the entry fields", async () => {
    store().updateLendBorrow(LB_ID, { person: "Karim", amount: 750, type: "borrowed", date: "2026-03-12", note: "back" });
    expect(store().lendBorrowTransactions[0]).toMatchObject({ person: "Karim", amount: 750, type: "borrowed" });
    expect(store().transactions.find((t) => t.id === pairedTransactionId(LB_ID))).toMatchObject({
      title: "Borrowed from Karim",
      amount: 750,
      type: "income",
      date: "2026-03-12",
      notes: "bKash · back (Lend & Borrow)",
      category: "cat-others", // untouched
    });
    await flushMutations();
    expect(api.lendBorrow.update).toHaveBeenCalledWith(LB_ID, {
      person: "Karim", amount: 750, type: "borrowed", date: "2026-03-12", note: "back",
    });
  });

  it("recategorises the pair only when a category is passed", async () => {
    store().updateLendBorrow(LB_ID, { amount: 600 }, "cat-food");
    expect(store().transactions.find((t) => t.id === pairedTransactionId(LB_ID))?.category).toBe("cat-food");
    await flushMutations();
    expect(api.lendBorrow.update).toHaveBeenCalledWith(LB_ID, { amount: 600, category: "cat-food" });
  });

  it("does not touch unrelated transactions", () => {
    store().updateLendBorrow(LB_ID, { amount: 1 });
    expect(store().transactions.find((t) => t.id === "t-other")).toEqual(other("t-other"));
  });

  it("a failed update restores BOTH rows", async () => {
    api.lendBorrow.update.mockRejectedValueOnce(new ApiError(500));
    store().updateLendBorrow(LB_ID, { person: "Karim", amount: 750, type: "borrowed" }, "cat-food");
    await flushMutations();
    expect(store().lendBorrowTransactions[0]).toEqual(lbRow());
    expect(store().transactions.find((t) => t.id === pairedTransactionId(LB_ID))).toEqual(pairTx(pairedTransactionId(LB_ID)));
    expect(toasts).toHaveLength(1);
  });

  it("updates a legacy pair (random id) when exactly one transaction matches", async () => {
    useStore.setState({ transactions: [pairTx("legacy-1"), other("t-other")] });
    store().updateLendBorrow(LB_ID, { amount: 750 });
    expect(store().transactions.find((t) => t.id === "legacy-1")?.amount).toBe(750);
    await flushMutations();
  });

  it("leaves ambiguous legacy look-alikes alone", () => {
    useStore.setState({ transactions: [pairTx("legacy-1"), pairTx("legacy-2")] });
    store().updateLendBorrow(LB_ID, { amount: 750 });
    expect(store().transactions.map((t) => t.amount)).toEqual([500, 500]);
  });
});

describe("deleteLendBorrow", () => {
  beforeEach(() => {
    useStore.setState({
      lendBorrowTransactions: [lbRow(), lbRow({ id: "other-lb", person: "Sumon" })],
      transactions: [pairTx("t-first", { title: "x", notes: "" }), pairTx(pairedTransactionId(LB_ID)), other("t-other")],
    });
  });

  it("removes the entry and its pair in one request", async () => {
    store().deleteLendBorrow(LB_ID);
    expect(store().lendBorrowTransactions.map((r) => r.id)).toEqual(["other-lb"]);
    expect(store().transactions.map((t) => t.id)).toEqual(["t-first", "t-other"]);
    await flushMutations();
    expect(api.lendBorrow.delete).toHaveBeenCalledWith(LB_ID);
    expect(api.transactions.delete).not.toHaveBeenCalled();
  });

  it("a failed delete puts BOTH rows back where they were", async () => {
    api.lendBorrow.delete.mockRejectedValueOnce(new ApiError(500));
    const beforeLb = store().lendBorrowTransactions;
    const beforeTx = store().transactions;
    store().deleteLendBorrow(LB_ID);
    await flushMutations();
    expect(store().lendBorrowTransactions).toEqual(beforeLb);
    expect(store().transactions).toEqual(beforeTx);
    expect(toasts).toHaveLength(1);
  });

  it("a 404 (already deleted) counts as success and keeps both rows removed", async () => {
    api.lendBorrow.delete.mockRejectedValueOnce(new ApiError(404));
    store().deleteLendBorrow(LB_ID);
    await flushMutations();
    expect(store().lendBorrowTransactions.map((r) => r.id)).toEqual(["other-lb"]);
    expect(store().transactions.some((t) => t.id === pairedTransactionId(LB_ID))).toBe(false);
    expect(toasts).toHaveLength(0);
  });

  it("removes a legacy pair that matches exactly one transaction", () => {
    useStore.setState({ transactions: [pairTx("legacy-1"), other("t-other")] });
    store().deleteLendBorrow(LB_ID);
    expect(store().transactions.map((t) => t.id)).toEqual(["t-other"]);
  });

  it("does not remove the pair that belongs to a look-alike entry", () => {
    // Two identical entries, each with its own deterministic pair: deleting one removes only its pair.
    const twin = lbRow({ id: "twin" });
    useStore.setState({
      lendBorrowTransactions: [lbRow(), twin],
      transactions: [pairTx(pairedTransactionId(LB_ID)), pairTx(pairedTransactionId("twin"))],
    });
    store().deleteLendBorrow(LB_ID);
    expect(store().transactions.map((t) => t.id)).toEqual([pairedTransactionId("twin")]);
  });
});
