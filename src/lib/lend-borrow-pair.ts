/**
 * Lend/borrow entry <-> paired main Transaction (T22).
 *
 * Every lend/borrow entry has one paired Transaction so the money shows up in the ledger
 * (lent = expense, borrowed = income). There is no foreign key; the link is DETERMINISTIC:
 *
 *   paired Transaction id = pairedTransactionId(lendBorrowId)
 *
 * Both sides can compute it (this module is pure and runs in the browser and on the server),
 * so the client inserts the pair optimistically with the same ids the server will use, and the
 * server edits or deletes the pair by id, scoped to the user. Lend/borrow ids are random UUIDs,
 * so hashing the id alone is collision-safe across users; the namespace prefix keeps the
 * derived ids out of other deterministic-id spaces (recurring occurrences).
 *
 * A Transaction alone cannot tell which lend/borrow entry is its partner (the hash is one
 * way), so the notes marker (`LEND_BORROW_NOTE_MARKER`) stays the primary way to recognise a
 * paired transaction. `isLendBorrowTransaction` additionally accepts a set of known paired ids.
 *
 * Legacy pairs (created before T22) have a random id. See `selectLegacyPair` for the rule used
 * to find them.
 */
import { sha256Utf8 } from "@/lib/sha256";

/** Suffix of the notes of every paired transaction (kept for display and for legacy pairs). */
export const LEND_BORROW_NOTE_MARKER = "(Lend & Borrow)";

/** Category used when the user has no "Others" category and none was chosen. */
export const FALLBACK_CATEGORY_ID = "cat-others";

export type LendBorrowKind = "lent" | "borrowed";
export type PairedTransactionType = "income" | "expense";

export interface LendBorrowFields {
  person: string;
  amount: number;
  type: LendBorrowKind;
  method: string;
  date: string;
  note: string;
}

export interface PairedTransactionFields {
  title: string;
  amount: number;
  type: PairedTransactionType;
  category: string;
  date: string;
  notes: string;
}

/** Deterministic UUID (version 5 layout, sha256 based) of the transaction paired with `lendBorrowId`. */
export function pairedTransactionId(lendBorrowId: string): string {
  const bytes = sha256Utf8("lend-borrow-pair:" + lendBorrowId).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Lent money leaves the wallet (expense); borrowed money arrives (income). */
export const pairedType = (type: LendBorrowKind): PairedTransactionType =>
  type === "lent" ? "expense" : "income";

export const pairedTitle = (type: LendBorrowKind, person: string): string =>
  `${type === "lent" ? "Lent to" : "Borrowed from"} ${person}`;

export const pairedNotes = (method: string, note: string): string =>
  `${method}${note ? " · " + note : ""} ${LEND_BORROW_NOTE_MARKER}`;

/** The full paired transaction for a lend/borrow entry (same mapping the page used before T22). */
export function pairedTransactionFields(lb: LendBorrowFields, category: string): PairedTransactionFields {
  return {
    title: pairedTitle(lb.type, lb.person),
    amount: lb.amount,
    type: pairedType(lb.type),
    category,
    date: lb.date,
    notes: pairedNotes(lb.method, lb.note),
  };
}

/**
 * The fields of the paired transaction that an edit changes. Only fields whose source changed
 * are included, so an edit never rewrites something the user did not touch (a category picked
 * on the transaction itself, say). `category` is included only when given.
 */
export function pairedTransactionPatch(
  before: LendBorrowFields,
  updates: Partial<LendBorrowFields> & { category?: string }
): Partial<PairedTransactionFields> {
  const after: LendBorrowFields = { ...before, ...stripUndefined(updates) };
  const patch: Partial<PairedTransactionFields> = {};
  if (updates.person !== undefined || updates.type !== undefined) patch.title = pairedTitle(after.type, after.person);
  if (updates.type !== undefined) patch.type = pairedType(after.type);
  if (updates.amount !== undefined) patch.amount = after.amount;
  if (updates.date !== undefined) patch.date = after.date;
  if (updates.method !== undefined || updates.note !== undefined) patch.notes = pairedNotes(after.method, after.note);
  if (updates.category !== undefined) patch.category = updates.category;
  return patch;
}

function stripUndefined<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

/** True when `tx` looks like the legacy (random id) pair of lend/borrow entry `lb`. */
export function matchesLegacyPair(
  tx: { title: string; amount: number; type: string; date: string; notes: string },
  lb: Pick<LendBorrowFields, "person" | "amount" | "type" | "date">
): boolean {
  return (
    tx.notes.includes(LEND_BORROW_NOTE_MARKER) &&
    tx.title === pairedTitle(lb.type, lb.person) &&
    tx.type === pairedType(lb.type) &&
    tx.amount === lb.amount &&
    tx.date === lb.date
  );
}

/**
 * Legacy pair rule. Entries created before T22 have a paired transaction with a random id and
 * no stored link. It is identified by ALL of: the notes marker, the title the page generated
 * ("Lent to <person>" / "Borrowed from <person>"), the mapped type, the amount and the date,
 * all taken from the lend/borrow entry as it was BEFORE the edit or delete. Transactions whose
 * id is the deterministic pair of another lend/borrow entry are excluded (they belong to that
 * entry). Only when exactly one candidate remains is it returned; zero (the entry was edited
 * before, or the transaction was deleted or changed by hand) or several (identical look-alike
 * entries) return null and nothing is touched.
 */
export function selectLegacyPair<T extends { id: string; title: string; amount: number; type: string; date: string; notes: string }>(
  candidates: readonly T[],
  lb: Pick<LendBorrowFields, "person" | "amount" | "type" | "date"> & { id: string },
  otherLendBorrowIds: Iterable<string>
): T | null {
  const claimed = new Set<string>([pairedTransactionId(lb.id)]);
  for (const id of otherLendBorrowIds) claimed.add(pairedTransactionId(id));
  const matches = candidates.filter((c) => !claimed.has(c.id) && matchesLegacyPair(c, lb));
  return matches.length === 1 ? matches[0] : null;
}

/** Set of the paired-transaction ids of the given lend/borrow entries. */
export function pairedIdSet(lendBorrowRows: Iterable<{ id: string }>): Set<string> {
  const set = new Set<string>();
  for (const r of lendBorrowRows) set.add(pairedTransactionId(r.id));
  return set;
}
