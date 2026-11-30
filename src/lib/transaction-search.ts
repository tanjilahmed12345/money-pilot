// Transaction matcher for the header Ctrl+K search (pure).

import type { Transaction } from "@/types";

/** Most transaction results shown in the Ctrl+K list. */
export const MAX_TRANSACTION_RESULTS = 8;

/** Lower-case and strip diacritics: "Café" and "cafe" compare equal. */
export function normalizeSearchText(s: string): string {
  return s.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
}

/**
 * Transactions whose title or notes contain `query` (case- and diacritic-insensitive
 * substring). Title matches rank above notes-only matches, then newest first; at most `limit`.
 * A blank query matches nothing.
 */
export function searchTransactions(
  transactions: readonly Transaction[],
  query: string,
  limit: number = MAX_TRANSACTION_RESULTS
): Transaction[] {
  const q = normalizeSearchText(query.trim());
  if (!q) return [];
  const hits: { t: Transaction; inTitle: boolean }[] = [];
  for (const t of transactions) {
    const inTitle = normalizeSearchText(t.title ?? "").includes(q);
    if (inTitle || normalizeSearchText(t.notes ?? "").includes(q)) hits.push({ t, inTitle });
  }
  hits.sort(
    (a, b) =>
      Number(b.inTitle) - Number(a.inTitle) ||
      (b.t.date ?? "").localeCompare(a.t.date ?? "")
  );
  return hits.slice(0, limit).map((h) => h.t);
}

/**
 * /transactions URL that filters the list with `search=` (the existing URL filter param) so the
 * picked transaction shows up. The title is encoded, so "#" or "&" in it cannot break the URL.
 */
export function transactionSearchHref(tx: Pick<Transaction, "title">): string {
  const params = new URLSearchParams({ search: tx.title });
  return `/transactions?${params.toString()}`;
}
