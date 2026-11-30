// Selection logic for the dashboard "Due this week" card (pure, no React, no clock reads:
// callers pass `today` as a local "YYYY-MM-DD").

import type { LendBorrowTransaction, RecurringTransaction, TransactionType } from "@/types";
import { calcNextDueDate } from "@/lib/recurring";
import { daysBetween, isDateOnly } from "@/utils/dates";

/** Recurring items due from today through today + 7 days (inclusive) are shown. */
export const DUE_WINDOW_DAYS = 7;

export interface DueRecurringItem {
  id: string;
  title: string;
  amount: number;
  type: TransactionType;
  dueDate: string;
  /** Whole days from today to `dueDate`; negative when overdue. */
  daysUntil: number;
  overdue: boolean;
}

/**
 * Next due date of a recurring item, resolved like the /recurring page does: a valid stored
 * `nextDueDate` wins, otherwise it is rolled forward from the start date.
 */
function resolveDueDate(r: RecurringTransaction, today: string): string {
  if (r.nextDueDate && isDateOnly(r.nextDueDate)) return r.nextDueDate;
  return calcNextDueDate(r.frequency, r.startDate, today);
}

/**
 * Active (not paused) recurring items that are overdue or due within the next
 * `windowDays` days, soonest first (overdue items lead, ties by title).
 * Overdue items are kept because they have not been applied yet and still need attention.
 */
export function selectDueRecurring(
  items: readonly RecurringTransaction[],
  today: string,
  windowDays: number = DUE_WINDOW_DAYS
): DueRecurringItem[] {
  if (!isDateOnly(today)) return [];
  const out: DueRecurringItem[] = [];
  for (const r of items) {
    if (r.paused) continue;
    const dueDate = resolveDueDate(r, today);
    const daysUntil = daysBetween(today, dueDate);
    if (!Number.isFinite(daysUntil) || daysUntil > windowDays) continue;
    out.push({
      id: r.id,
      title: r.title,
      amount: r.amount,
      type: r.type,
      dueDate,
      daysUntil,
      overdue: daysUntil < 0,
    });
  }
  return out.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.title.localeCompare(b.title));
}

export interface PersonBalance {
  name: string;
  /** Positive: they owe you. Negative: you owe them. Never zero in the result. */
  net: number;
}

/**
 * Unsettled lend/borrow balance per person (people are matched case-insensitively and trimmed,
 * like the Lend & Borrow page). Fully settled people are dropped. Largest balance first.
 */
export function selectUnsettledBalances(txs: readonly LendBorrowTransaction[]): PersonBalance[] {
  const byPerson = new Map<string, { name: string; cents: number }>();
  for (const t of txs) {
    const key = t.person.toLowerCase().trim();
    const entry = byPerson.get(key) ?? { name: t.person, cents: 0 };
    entry.name = t.person; // keep the latest casing
    const cents = Math.round(t.amount * 100);
    entry.cents += t.type === "lent" ? cents : -cents;
    byPerson.set(key, entry);
  }
  return [...byPerson.values()]
    .filter((p) => p.cents !== 0)
    .map((p) => ({ name: p.name, net: p.cents / 100 }))
    .sort((a, b) => Math.abs(b.net) - Math.abs(a.net) || a.name.localeCompare(b.name));
}

/** "Today", "Tomorrow", "In 3 days", "1 day overdue", "5 days overdue". */
export function dueLabel(daysUntil: number): string {
  if (daysUntil === 0) return "Today";
  if (daysUntil === 1) return "Tomorrow";
  if (daysUntil > 1) return `In ${daysUntil} days`;
  const late = -daysUntil;
  return `${late} day${late === 1 ? "" : "s"} overdue`;
}
