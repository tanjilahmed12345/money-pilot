/**
 * Validation rules shared by the API (zod schemas in validation.ts) and the browser (CSV import
 * preview). No server or Prisma imports: this file must stay safe to bundle for the client.
 */

export const LIMITS = {
  title: 200,
  name: 200,
  person: 200,
  method: 100,
  notes: 2000,
  icon: 32,
  merchant: 200, // must match title: TransactionForm saves title as the merchant
  categoryRef: 64,
  aiText: 5000,
  maxAmount: 1e12,
  maxAggregate: 1e13,
  importRows: 5000,
  aiCategories: 100,
  aiSpendingRows: 100,
  /** Max budget ids / goal ids named in one POST /api/demo-data/remove. */
  demoRemoveIds: 20,
} as const;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** True when `value` is a real calendar date in YYYY-MM-DD form (year 1900-2100). */
export function isRealDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  if (y < 1900 || y > 2100) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
  );
}

/**
 * Round a money amount to 2 decimal places (cents/paisa). The epsilon makes 1.005 round to
 * 1.01 instead of 1 (1.005 is stored as 1.00499999999999989...). Non-finite input is returned
 * unchanged so callers can still reject it.
 */
export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return value;
  const sign = value < 0 ? -1 : 1;
  const rounded = Math.round((Math.abs(value) + Number.EPSILON) * 100) / 100;
  return rounded === 0 ? 0 : sign * rounded;
}
