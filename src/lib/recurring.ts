import { RecurringTransaction } from "@/types";
import {
  addDays,
  addMonthsClamped,
  addYearsClamped,
  daysBetween,
  isDateOnly,
  parseLocalDate,
  todayLocal,
} from "@/utils/dates";

type Frequency = RecurringTransaction["frequency"];

// Date after `n` periods from `base`. Monthly/yearly are computed from the
// original day-of-month so short months clamp (Jan 31 -> Feb 28/29) without
// drifting later (Mar 31, not Mar 28; Feb 29 returns in leap years).
function stepFrom(frequency: Frequency, base: string, n: number): string {
  switch (frequency) {
    case "daily": return addDays(base, n);
    case "weekly": return addDays(base, 7 * n);
    case "monthly": return addMonthsClamped(base, n);
    case "yearly": return addYearsClamped(base, n);
  }
}

// Upper bound on roll-forward iterations (belt and braces against runaway loops).
const MAX_STEPS = 10_000;

// A step count whose date is still before `today` (or 1), so rolling forward
// from it cannot skip the right answer.
function startStep(frequency: Frequency, base: string, today: string): number {
  const days = daysBetween(base, today);
  const [by, bm] = base.split("-").map(Number);
  const [ty, tm] = today.split("-").map(Number);
  let lower: number;
  switch (frequency) {
    case "daily": lower = days - 1; break;
    case "weekly": lower = Math.ceil(days / 7) - 1; break;
    case "monthly": lower = (ty - by) * 12 + (tm - bm) - 1; break;
    case "yearly": lower = ty - by - 1; break;
  }
  return Math.max(1, lower);
}

/**
 * First due date on or after today, rolling forward from `fromDate`.
 * A missing or malformed `fromDate` ("2025-02-30", "05/01/2025") yields today.
 * `today` defaults to the local date; the server passes the client's date instead.
 */
export function calcNextDueDate(frequency: Frequency, fromDate?: string, today: string = todayLocal()): string {
  const base = fromDate && isDateOnly(fromDate) ? fromDate : today;

  // If the base date is today or in the future, return it
  if (base >= today) return base;

  // Roll forward from base until we reach today or future
  let n = startStep(frequency, base, today);
  let next = stepFrom(frequency, base, n);
  let iterations = 0;
  while (next < today) {
    if (++iterations > MAX_STEPS) return today;
    n += 1;
    next = stepFrom(frequency, base, n);
  }
  return next;
}

/** The fields `resolveDueDate` reads; satisfied by the client item (undefined) and the DB row (null). */
export interface DueDateSource {
  frequency: Frequency;
  startDate?: string | null;
  nextDueDate?: string | null;
}

/**
 * The due date a recurring item is waiting on. A stored `nextDueDate` wins; a missing or malformed
 * one is recomputed from `startDate` as the first occurrence on or after `today` (so an item with no
 * history never back-fills old periods). Shared by the dashboard, the /recurring page and the
 * server-side apply.
 */
export function resolveDueDate(item: DueDateSource, today: string): string {
  if (item.nextDueDate && isDateOnly(item.nextDueDate)) return item.nextDueDate;
  return calcNextDueDate(item.frequency, item.startDate ?? undefined, today);
}

/**
 * Next due date after `currentDue`; returns `currentDue` unchanged when it is
 * not a valid date-only string. Pass `anchorDate` (the series start date)
 * so a 31st-of-month series recovers its day after a short month.
 */
export function advanceDueDate(frequency: Frequency, currentDue: string, anchorDate?: string): string {
  const anchorDay = anchorDate && isDateOnly(anchorDate) ? parseLocalDate(anchorDate).getDate() : undefined;
  switch (frequency) {
    case "daily": return addDays(currentDue, 1);
    case "weekly": return addDays(currentDue, 7);
    case "monthly": return addMonthsClamped(currentDue, 1, anchorDay);
    case "yearly": return addYearsClamped(currentDue, 1, anchorDay);
  }
}

export function isDueToday(nextDue?: string): boolean {
  if (!nextDue) return false;
  return nextDue === todayLocal();
}

export function isOverdue(nextDue?: string): boolean {
  if (!nextDue) return false;
  return nextDue < todayLocal();
}

export function daysUntilDue(nextDue?: string): number | null {
  if (!nextDue || !isDateOnly(nextDue)) return null;
  return daysBetween(todayLocal(), nextDue);
}

export const TAG_COLORS: Record<string, string> = {
  subscription: "#8b5cf6",
  bill: "#f59e0b",
  income: "#22c55e",
  other: "#6b7280",
};

export const TAG_LABELS: Record<string, string> = {
  subscription: "Subscription",
  bill: "Bill",
  income: "Income",
  other: "Other",
};
