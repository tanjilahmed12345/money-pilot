/**
 * Derived account balances (T40b). Pure and browser-safe; the single definition used by the
 * dashboard, the accounts page and tests. Balances are never stored.
 *
 *   balance(a) = opening(a) + income to a - expense from a - transfers out of a + transfers into a
 *
 * Every term is converted to integer paisa before summing and divided by 100 at the end, so
 * float drift (0.1 + 0.2) cannot accumulate. Integer paisa stays exact up to 2^53 (about 9e13
 * taka); the API caps one amount at 1e12.
 */
import type { Account, Transaction } from "@/types";
import { resolveAccountId } from "./account-rules";
import { roundMoney } from "./validation-rules";

/** Money to integer paisa. Non-finite input counts as 0 so one bad row cannot poison a balance. */
export function toPaisa(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  const p = Math.round(roundMoney(amount) * 100);
  return p === 0 ? 0 : p; // never return -0
}

export const fromPaisa = (paisa: number): number => (paisa === 0 ? 0 : paisa / 100);

type BalanceAccount = Pick<Account, "id" | "openingBalance" | "archived" | "sortOrder" | "createdAt">;
type BalanceTransaction = Pick<Transaction, "amount" | "type" | "accountId" | "toAccountId">;

/**
 * Balance of every account (archived ones included, keyed by account id).
 *
 * - income adds to, expense subtracts from the row's account; a null or unknown `accountId`
 *   resolves to the default account (first non-archived by sortOrder, createdAt). With no
 *   default (all archived or none) such a row counts nowhere.
 * - transfer: `accountId` loses, `toAccountId` gains. No effect at all when it has no
 *   destination (legacy rows), when the destination is unknown, or when source and destination
 *   resolve to the same account.
 */
export function computeAccountBalances(
  accounts: readonly BalanceAccount[],
  transactions: readonly BalanceTransaction[]
): Record<string, number> {
  const paisa = new Map<string, number>();
  for (const a of accounts) paisa.set(a.id, toPaisa(a.openingBalance));

  const add = (id: string | null, delta: number) => {
    if (id === null) return;
    const cur = paisa.get(id);
    if (cur !== undefined) paisa.set(id, cur + delta);
  };

  for (const t of transactions) {
    const p = toPaisa(t.amount);
    if (t.type === "transfer") {
      if (t.toAccountId == null || !paisa.has(t.toAccountId)) continue;
      const from = resolveAccountId(t.accountId, accounts);
      if (from === null || from === t.toAccountId) continue;
      add(from, -p);
      add(t.toAccountId, p);
    } else if (t.type === "income") {
      add(resolveAccountId(t.accountId, accounts), p);
    } else if (t.type === "expense") {
      add(resolveAccountId(t.accountId, accounts), -p);
    }
  }

  // Null prototype: an account id such as "__proto__" must not hit Object.prototype.
  const out: Record<string, number> = Object.create(null);
  for (const [id, v] of paisa) out[id] = fromPaisa(v);
  return out;
}

/**
 * Total balance: the sum of NON-archived accounts' balances (an archived account's money
 * leaves the total). Returns null when there is no active account, so the caller can fall
 * back to the legacy `income - expense`.
 */
export function totalBalance(
  accounts: readonly BalanceAccount[],
  balances: Record<string, number>
): number | null {
  let sum = 0;
  let any = false;
  for (const a of accounts) {
    if (a.archived) continue;
    any = true;
    sum += toPaisa(balances[a.id] ?? 0);
  }
  return any ? fromPaisa(sum) : null;
}
