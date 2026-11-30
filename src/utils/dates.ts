// Local-calendar date helpers.
//
// Dates in this app are "YYYY-MM-DD" strings that mean a calendar day in the
// user's own timezone. Never derive them with `toISOString()` (that is UTC and
// gives yesterday between 00:00 and the UTC offset for users east of UTC), and
// never parse them with `new Date("YYYY-MM-DD")` (that is UTC midnight, which
// reads as the previous day through local getters for users west of UTC).
//
// Invalid-input policy (so a corrupt stored date can never freeze or crash the UI):
// - `parseLocalDate` returns an Invalid Date for anything that is not a real
//   "YYYY-MM-DD"; it never throws.
// - `toLocalDateString` of an Invalid Date throws a RangeError (as `toISOString`
//   did), so callers must check `isNaN(d.getTime())` first.
// - The arithmetic helpers (`addDays`, `addMonthsClamped`, `addYearsClamped`)
//   return their input unchanged when it is not a valid date-only string.
// - `daysBetween` returns NaN when either side is invalid.

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad(n: number, width = 2): string {
  return String(n).padStart(width, "0");
}

/**
 * Local calendar date of `d` as "YYYY-MM-DD".
 * Throws a RangeError when `d` is an Invalid Date.
 */
export function toLocalDateString(d: Date): string {
  if (Number.isNaN(d.getTime())) throw new RangeError("Invalid time value");
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Today's local calendar date as "YYYY-MM-DD". */
export function todayLocal(): string {
  return toLocalDateString(new Date());
}

/** True for a well-formed "YYYY-MM-DD" that is a real calendar date. */
export function isDateOnly(s: string): boolean {
  const m = DATE_ONLY.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const probe = new Date(y, mo - 1, d);
  return probe.getFullYear() === y && probe.getMonth() === mo - 1 && probe.getDate() === d;
}

/** Parse "YYYY-MM-DD" as local midnight. Returns an Invalid Date when malformed or not a real date. */
export function parseLocalDate(s: string): Date {
  const m = DATE_ONLY.exec(s);
  if (!m || !isDateOnly(s)) return new Date(NaN);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/**
 * Parse a date for display: date-only strings are read as local midnight,
 * anything else (full timestamps) goes through the native parser.
 */
export function parseDateForDisplay(s: string): Date {
  return DATE_ONLY.test(s) ? parseLocalDate(s) : new Date(s);
}

/** "YYYY-MM" for the local month of `d`. */
export function monthKey(d: Date): string {
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}`;
}

/** "YYYY-MM" for the current local month. */
export function currentMonthKey(): string {
  return monthKey(new Date());
}

/** Month key `n` months from `d` (n may be negative), without day-overflow issues. */
export function addMonthsToKey(d: Date, n: number): string {
  return monthKey(new Date(d.getFullYear(), d.getMonth() + n, 1));
}

const MONTH_KEY = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** True for a well-formed "YYYY-MM" month key (month 01-12). */
export function isMonthKey(s: string): boolean {
  if (!MONTH_KEY.test(s)) return false;
  // Same year range the API accepts for dates; avoids Date's 0-99 -> 19xx remapping.
  const year = Number(s.slice(0, 4));
  return year >= 1900 && year <= 2100;
}

/**
 * Month key `n` months from the "YYYY-MM" key `key` (n may be negative).
 * Returns `key` unchanged when it is not a valid month key.
 */
export function shiftMonthKey(key: string, n: number): string {
  const m = MONTH_KEY.exec(key);
  if (!m || !isMonthKey(key)) return key;
  return addMonthsToKey(new Date(Number(m[1]), Number(m[2]) - 1, 1), n);
}

/**
 * Add `n` calendar days (may be negative) to a "YYYY-MM-DD" string.
 * Returns `dateStr` unchanged when it is not a valid date-only string.
 */
export function addDays(dateStr: string, n: number): string {
  if (!isDateOnly(dateStr)) return dateStr;
  const d = parseLocalDate(dateStr);
  d.setDate(d.getDate() + n);
  return toLocalDateString(d);
}

function daysInMonth(year: number, month0: number): number {
  return new Date(year, month0 + 1, 0).getDate();
}

/**
 * Add `n` months to a "YYYY-MM-DD" string, clamping to the end of the target
 * month: Jan 31 + 1 month = Feb 28 (or 29), not Mar 3.
 * Returns `dateStr` unchanged when it is not a valid date-only string.
 *
 * `anchorDay` is the day-of-month the series was started on. The result day is
 * max(anchorDay, day of dateStr), clamped to the month length. Pass it when
 * stepping one period at a time so the day recovers after a short month
 * (anchor 31: Jan 31 -> Feb 28 -> Mar 31, not Mar 28).
 */
export function addMonthsClamped(dateStr: string, n: number, anchorDay?: number): string {
  if (!isDateOnly(dateStr)) return dateStr;
  const d = parseLocalDate(dateStr);
  const wanted = Math.max(anchorDay ?? 0, d.getDate());
  const total = d.getFullYear() * 12 + d.getMonth() + n;
  const year = Math.floor(total / 12);
  const month0 = total - year * 12;
  return toLocalDateString(new Date(year, month0, Math.min(wanted, daysInMonth(year, month0))));
}

/**
 * Add `n` years, clamping Feb 29 to Feb 28 in non-leap years.
 * Returns `dateStr` unchanged when it is not a valid date-only string.
 */
export function addYearsClamped(dateStr: string, n: number, anchorDay?: number): string {
  return addMonthsClamped(dateStr, n * 12, anchorDay);
}

/** Whole calendar days from `from` to `to` ("YYYY-MM-DD"), DST-safe. Negative when `to` is earlier. NaN when either is invalid. */
export function daysBetween(from: string, to: string): number {
  const a = parseLocalDate(from);
  const b = parseLocalDate(to);
  const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((utcB - utcA) / 86_400_000);
}
