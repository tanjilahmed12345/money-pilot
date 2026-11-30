import { describe, expect, it } from "vitest";
import type { Account, Transaction } from "@/types";
import { computeAccountBalances, fromPaisa, toPaisa, totalBalance } from "./account-balance";

const CASH = "11111111-1111-4111-8111-111111111111";
const BKASH = "22222222-2222-4222-8222-222222222222";
const BANK = "33333333-3333-4333-8333-333333333333";
const GONE = "99999999-9999-4999-8999-999999999999";

function acct(over: Partial<Account> & { id: string }): Account {
  return {
    name: over.id,
    type: "cash",
    openingBalance: 0,
    archived: false,
    sortOrder: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

type Tx = Pick<Transaction, "amount" | "type" | "accountId" | "toAccountId">;
const tx = (type: Tx["type"], amount: number, accountId?: string | null, toAccountId?: string | null): Tx => ({
  type,
  amount,
  accountId,
  toAccountId,
});

describe("toPaisa / fromPaisa", () => {
  it("converts to integer paisa, including float-noisy values", () => {
    expect(toPaisa(0.1)).toBe(10);
    expect(toPaisa(0.2)).toBe(20);
    expect(toPaisa(0.1 + 0.2)).toBe(30);
    expect(toPaisa(1.005)).toBe(101);
    expect(toPaisa(19.99)).toBe(1999);
    expect(toPaisa(1e12)).toBe(1e14);
    expect(toPaisa(-5.5)).toBe(-550);
  });

  it("treats non-finite as 0 and never returns -0", () => {
    expect(toPaisa(NaN)).toBe(0);
    expect(toPaisa(Infinity)).toBe(0);
    expect(Object.is(toPaisa(-0), 0)).toBe(true);
    expect(Object.is(toPaisa(-0.001), 0)).toBe(true);
    expect(Object.is(fromPaisa(-0), 0)).toBe(true);
  });
});

describe("computeAccountBalances", () => {
  it("returns the opening balance for an account with no transactions", () => {
    const b = computeAccountBalances([acct({ id: CASH, openingBalance: 500 }), acct({ id: BKASH })], []);
    expect(b[CASH]).toBe(500);
    expect(b[BKASH]).toBe(0);
  });

  it("adds income and subtracts expense on the row's account", () => {
    const accounts = [acct({ id: CASH, openingBalance: 100 }), acct({ id: BKASH })];
    const b = computeAccountBalances(accounts, [
      tx("income", 1000, CASH),
      tx("expense", 250.5, CASH),
      tx("income", 40, BKASH),
      tx("expense", 15, BKASH),
    ]);
    expect(b[CASH]).toBe(849.5);
    expect(b[BKASH]).toBe(25);
  });

  it("allows a negative balance and a negative opening balance (card debt)", () => {
    const accounts = [acct({ id: CASH }), acct({ id: BANK, type: "card", openingBalance: -300 })];
    const b = computeAccountBalances(accounts, [tx("expense", 50, BANK), tx("expense", 10, CASH)]);
    expect(b[BANK]).toBe(-350);
    expect(b[CASH]).toBe(-10);
  });

  describe("transfers", () => {
    const accounts = [acct({ id: CASH, sortOrder: 0 }), acct({ id: BKASH, sortOrder: 1 })];

    it("lowers the source and raises the destination by the same amount", () => {
      const b = computeAccountBalances(accounts, [
        tx("income", 1000, BKASH),
        tx("transfer", 300, BKASH, CASH),
      ]);
      expect(b[BKASH]).toBe(700);
      expect(b[CASH]).toBe(300);
      expect(totalBalance(accounts, b)).toBe(1000); // money moved, total unchanged
    });

    it("supports both directions and round trips", () => {
      const b = computeAccountBalances(accounts, [
        tx("transfer", 100.1, CASH, BKASH),
        tx("transfer", 100.1, BKASH, CASH),
        tx("transfer", 0.2, CASH, BKASH),
      ]);
      expect(b[CASH]).toBe(-0.2);
      expect(b[BKASH]).toBe(0.2);
    });

    it("ignores a legacy transfer without destination (null and undefined)", () => {
      const b = computeAccountBalances(accounts, [
        tx("transfer", 500, CASH, null),
        tx("transfer", 500, CASH, undefined),
        tx("transfer", 500, null, null),
        tx("transfer", 500),
      ]);
      expect(b[CASH]).toBe(0);
      expect(b[BKASH]).toBe(0);
    });

    it("ignores a transfer whose destination is unknown (no half-applied move)", () => {
      const b = computeAccountBalances(accounts, [tx("transfer", 500, CASH, GONE)]);
      expect(b[CASH]).toBe(0);
      expect(b[BKASH]).toBe(0);
    });

    it("ignores a self-transfer, including one that only resolves to itself via the default", () => {
      const b = computeAccountBalances(accounts, [
        tx("transfer", 500, CASH, CASH),
        tx("transfer", 70, null, CASH), // null source resolves to default (CASH)
        tx("transfer", 80, GONE, CASH), // unknown source resolves to default (CASH)
      ]);
      expect(b[CASH]).toBe(0);
      expect(b[BKASH]).toBe(0);
    });

    it("resolves a missing or unknown source to the default account", () => {
      const b = computeAccountBalances(accounts, [tx("transfer", 50, null, BKASH), tx("transfer", 25, GONE, BKASH)]);
      expect(b[CASH]).toBe(-75);
      expect(b[BKASH]).toBe(75);
    });

    it("never changes the combined balance of the accounts it moves between", () => {
      const three = [...accounts, acct({ id: BANK, sortOrder: 2 })];
      const b = computeAccountBalances(three, [
        tx("income", 1234.56, CASH),
        tx("transfer", 0.1, CASH, BKASH),
        tx("transfer", 0.2, BKASH, BANK),
        tx("transfer", 333.33, CASH, BANK),
      ]);
      expect(totalBalance(three, b)).toBe(1234.56);
    });
  });

  describe("archived accounts", () => {
    const accounts = [
      acct({ id: CASH, sortOrder: 0 }),
      acct({ id: BKASH, sortOrder: 1, archived: true, openingBalance: 40 }),
    ];

    it("still computes their own balance (history is kept)", () => {
      const b = computeAccountBalances(accounts, [tx("income", 10, BKASH)]);
      expect(b[BKASH]).toBe(50);
    });

    it("a transfer to an archived account lowers the active one and the total", () => {
      const b = computeAccountBalances(accounts, [tx("income", 500, CASH), tx("transfer", 200, CASH, BKASH)]);
      expect(b[CASH]).toBe(300);
      expect(b[BKASH]).toBe(240);
      expect(totalBalance(accounts, b)).toBe(300);
    });

    it("a transfer from an archived account raises the active one and the total", () => {
      const b = computeAccountBalances(accounts, [tx("transfer", 30, BKASH, CASH)]);
      expect(b[BKASH]).toBe(10);
      expect(b[CASH]).toBe(30);
      expect(totalBalance(accounts, b)).toBe(30);
    });

    it("is excluded from the total", () => {
      const b = computeAccountBalances(accounts, [tx("income", 100, CASH)]);
      expect(totalBalance(accounts, b)).toBe(100);
    });

    it("an archived default candidate is skipped when resolving rows with no account", () => {
      const first = [acct({ id: BKASH, sortOrder: 0, archived: true }), acct({ id: CASH, sortOrder: 1 })];
      const b = computeAccountBalances(first, [tx("income", 100, null), tx("expense", 30, GONE)]);
      expect(b[CASH]).toBe(70);
      expect(b[BKASH]).toBe(0);
    });

    it("rows with no account count nowhere when there is no active account", () => {
      const all = [acct({ id: CASH, archived: true })];
      const b = computeAccountBalances(all, [tx("income", 100, null), tx("income", 5, CASH)]);
      expect(b[CASH]).toBe(5); // only the row that names the archived account
    });
  });

  describe("missing or unknown account resolves to the default", () => {
    const accounts = [acct({ id: CASH, sortOrder: 0 }), acct({ id: BKASH, sortOrder: 1 })];

    it("null, undefined and unknown ids land on the default account", () => {
      const b = computeAccountBalances(accounts, [
        tx("income", 100, null),
        tx("income", 10, undefined),
        tx("expense", 4, GONE),
        tx("income", 1, BKASH),
      ]);
      expect(b[CASH]).toBe(106);
      expect(b[BKASH]).toBe(1);
    });

    it("legacy data (no account anywhere) equals the old income minus expense in the single account", () => {
      const rows = [tx("income", 1000), tx("expense", 123.45), tx("expense", 0.55), tx("transfer", 999)];
      const b = computeAccountBalances([acct({ id: CASH })], rows);
      expect(b[CASH]).toBe(876);
      expect(totalBalance([acct({ id: CASH })], b)).toBe(876);
    });

    it("an empty account list yields an empty result and does not throw", () => {
      expect(Object.keys(computeAccountBalances([], [tx("income", 5, CASH)]))).toEqual([]);
    });
  });

  describe("exact money", () => {
    it("0.1 + 0.2 is exactly 0.3", () => {
      const b = computeAccountBalances([acct({ id: CASH })], [tx("income", 0.1, CASH), tx("income", 0.2, CASH)]);
      expect(b[CASH]).toBe(0.3);
      expect(0.1 + 0.2).not.toBe(0.3); // the problem being avoided
    });

    it("10,000 additions of 0.1 sum to exactly 1000", () => {
      const rows = Array.from({ length: 10_000 }, () => tx("income", 0.1, CASH));
      expect(computeAccountBalances([acct({ id: CASH })], rows)[CASH]).toBe(1000);
    });

    it("income then matching expense nets to exactly 0, not 1e-16 noise", () => {
      const rows = [tx("income", 0.3, CASH), tx("expense", 0.1, CASH), tx("expense", 0.2, CASH)];
      const v = computeAccountBalances([acct({ id: CASH })], rows)[CASH];
      expect(v).toBe(0);
      expect(Object.is(v, 0)).toBe(true);
    });

    it("handles the 1e12 amount cap", () => {
      const rows = [tx("income", 1e12, CASH), tx("expense", 1e12, CASH), tx("income", 0.01, CASH)];
      expect(computeAccountBalances([acct({ id: CASH })], rows)[CASH]).toBe(0.01);
      expect(computeAccountBalances([acct({ id: CASH, openingBalance: 1e12 })], [tx("income", 1e12, CASH)])[CASH]).toBe(
        2e12
      );
    });

    it("rounds a stored 3-decimal amount to paisa instead of drifting", () => {
      const b = computeAccountBalances([acct({ id: CASH })], [tx("income", 12.345, CASH)]);
      expect(b[CASH]).toBe(12.35);
    });

    it("rounds a float-noisy opening balance", () => {
      expect(computeAccountBalances([acct({ id: CASH, openingBalance: 0.1 + 0.2 })], [])[CASH]).toBe(0.3);
    });

    it("skips rows with non-finite amounts instead of poisoning the balance", () => {
      const rows = [tx("income", NaN, CASH), tx("income", Infinity, CASH), tx("income", 5, CASH)];
      expect(computeAccountBalances([acct({ id: CASH })], rows)[CASH]).toBe(5);
    });
  });

  it("is order independent", () => {
    const accounts = [acct({ id: CASH }), acct({ id: BKASH, sortOrder: 1 })];
    const rows = [
      tx("income", 100.3, CASH),
      tx("transfer", 20.1, CASH, BKASH),
      tx("expense", 0.7, BKASH),
      tx("income", 0.1, null),
    ];
    const forward = computeAccountBalances(accounts, rows);
    const backward = computeAccountBalances(accounts, [...rows].reverse());
    expect({ ...forward }).toEqual({ ...backward });
  });

  it("does not mutate its inputs", () => {
    const accounts = [acct({ id: CASH, openingBalance: 1 })];
    const rows = [tx("income", 2, CASH)];
    const a = structuredClone(accounts);
    const r = structuredClone(rows);
    computeAccountBalances(accounts, rows);
    expect(accounts).toEqual(a);
    expect(rows).toEqual(r);
  });

  it("an account id of __proto__ cannot pollute Object.prototype", () => {
    const b = computeAccountBalances([acct({ id: "__proto__", openingBalance: 5 })], []);
    expect(b["__proto__"]).toBe(5);
    expect(({} as Record<string, unknown>).openingBalance).toBeUndefined();
    expect(Object.getPrototypeOf(b)).toBeNull();
  });
});

describe("totalBalance", () => {
  it("sums only non-archived accounts, in exact paisa", () => {
    const accounts = [
      acct({ id: CASH }),
      acct({ id: BKASH }),
      acct({ id: BANK, archived: true }),
    ];
    expect(totalBalance(accounts, { [CASH]: 0.1, [BKASH]: 0.2, [BANK]: 999 })).toBe(0.3);
  });

  it("returns null when there is no active account (caller falls back to income - expense)", () => {
    expect(totalBalance([], {})).toBeNull();
    expect(totalBalance([acct({ id: CASH, archived: true })], { [CASH]: 5 })).toBeNull();
  });

  it("treats a missing balance entry as 0 and a zero total as 0, not null", () => {
    expect(totalBalance([acct({ id: CASH })], {})).toBe(0);
  });

  it("includes opening balances in the total", () => {
    const accounts = [acct({ id: CASH, openingBalance: 100 }), acct({ id: BKASH, openingBalance: -30 })];
    expect(totalBalance(accounts, computeAccountBalances(accounts, []))).toBe(70);
  });
});
