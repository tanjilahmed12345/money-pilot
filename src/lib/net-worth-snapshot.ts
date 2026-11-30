import { isMonthKey } from "@/utils/dates";

/** Month index (year * 12 + month0) of a "YYYY-MM" key. */
function monthIndex(key: string): number {
  return Number(key.slice(0, 4)) * 12 + (Number(key.slice(5, 7)) - 1);
}

/**
 * Whether a client-supplied month is plausible as "the current month" for some
 * timezone. Server time is UTC and clients range from UTC-12 to UTC+14, so a
 * client's local month can be at most one month away from the UTC month.
 * Anything outside that window is rejected so a client cannot plant snapshots
 * for arbitrary months through the ensure endpoint.
 */
export function isPlausibleClientMonth(month: string, now: Date = new Date()): boolean {
  if (!isMonthKey(month)) return false;
  const utcIndex = now.getUTCFullYear() * 12 + now.getUTCMonth();
  return Math.abs(monthIndex(month) - utcIndex) <= 1;
}

/** Round to 2 decimals so summed floats do not store as 0.30000000000000004. */
export function roundMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface SnapshotLike {
  month: string;
  assets: number;
  liabilities: number;
  netWorth: number;
}

/**
 * Add `incoming` to a snapshot list sorted by month, unless that month is
 * already present (a local snapshot is never overwritten by ensure).
 * Returns the same array when nothing changes. Only the four snapshot fields are kept.
 */
export function mergeSnapshot<T extends SnapshotLike>(list: T[], incoming: SnapshotLike): SnapshotLike[] {
  if (list.some((s) => s.month === incoming.month)) return list;
  const { month, assets, liabilities, netWorth } = incoming;
  return [...list, { month, assets, liabilities, netWorth }].sort((a, b) => a.month.localeCompare(b.month));
}
