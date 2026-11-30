import type { Currency } from "@/types";

export interface FormatCurrencyOptions {
  /**
   * Hide ".00" on whole amounts (stat cards, charts, lists). Amounts with cents keep both
   * decimals so a column never mixes "৳5.5" and "৳5.25". Default false: two decimals, for
   * forms and report tables where precision matters.
   */
  compact?: boolean;
}

/** Bangladeshi/Indian lakh-crore grouping for ৳; western grouping for $ and €. */
function localeFor(currency: Currency): string {
  return currency === "৳" ? "en-IN" : "en-US";
}

const formatterCache = new Map<string, Intl.NumberFormat>();

function numberFormat(locale: string, fractionDigits: 0 | 2): Intl.NumberFormat {
  const key = `${locale}:${fractionDigits}`;
  let fmt = formatterCache.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    });
    formatterCache.set(key, fmt);
  }
  return fmt;
}

/**
 * Format money as `<sign><symbol><grouped number>`. The minus sign goes before the symbol
 * (`-৳5`, never `৳-5`). Non-finite input renders as zero.
 */
export function formatCurrency(
  amount: number,
  currency: Currency,
  options: FormatCurrencyOptions = {}
): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  // Round to cents first so -0.004 renders as "৳0.00", not "-৳0.00".
  const cents = Math.round(Math.abs(safe) * 100);
  const negative = safe < 0 && cents > 0;
  const abs = cents / 100;
  const whole = cents % 100 === 0;
  const digits = options.compact && whole ? 0 : 2;
  const body = numberFormat(localeFor(currency), digits).format(abs);
  return `${negative ? "-" : ""}${currency}${body}`;
}

interface ShortUnit {
  size: number;
  suffix: string;
}

// Smallest first; the first entry is the plain whole-number range. BDT counts in thousands,
// lakh (1e5) and crore (1e7); the others in thousands, millions, billions and trillions.
const BDT_UNITS: ShortUnit[] = [
  { size: 1, suffix: "" },
  { size: 1e3, suffix: "K" },
  { size: 1e5, suffix: "L" },
  { size: 1e7, suffix: "Cr" },
];
const INTL_UNITS: ShortUnit[] = [
  { size: 1, suffix: "" },
  { size: 1e3, suffix: "K" },
  { size: 1e6, suffix: "M" },
  { size: 1e9, suffix: "B" },
  { size: 1e12, suffix: "T" },
];

const round1 = (n: number) => Math.round(n * 10) / 10;

const shortFormatCache = new Map<string, Intl.NumberFormat>();

/** Grouped number with at most one decimal, so the top unit reads `1,00,000Cr` / `1,000T`. */
function shortNumber(locale: string, n: number): string {
  let fmt = shortFormatCache.get(locale);
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
    shortFormatCache.set(locale, fmt);
  }
  return fmt.format(n);
}

/**
 * Short money for chart axes and tight cells: ৳1.2L, ৳3.4Cr, ৳12K for BDT; $1.2K, $3.4M for
 * the others. Values under 1,000 are shown as whole numbers (৳950). One decimal at most,
 * trailing ".0" dropped. A value that rounds up to the next unit is promoted: 999.5 is "৳1K",
 * 99,999 is "৳1L". The largest unit (Cr for BDT, T for the others) is grouped when it passes
 * 1,000 of them: ৳1,00,000Cr for 1e12 BDT.
 */
export function formatCurrencyShort(amount: number, currency: Currency): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const abs = Math.abs(safe);
  const bdt = currency === "৳";
  const units = bdt ? BDT_UNITS : INTL_UNITS;
  const locale = localeFor(currency);

  const rounded = (level: number) =>
    level === 0 ? Math.round(abs) : round1(abs / units[level].size) * units[level].size;

  let level = 0;
  for (let i = units.length - 1; i > 0; i--) {
    if (abs >= units[i].size) {
      level = i;
      break;
    }
  }
  // Rounding can reach the next unit (99,999 -> "100K"); promote so it reads "1L".
  while (level < units.length - 1 && rounded(level) >= units[level + 1].size) level += 1;

  const body =
    level === 0
      ? String(Math.round(abs))
      : `${shortNumber(locale, round1(abs / units[level].size))}${units[level].suffix}`;
  const negative = safe < 0 && body !== "0";
  return `${negative ? "-" : ""}${currency}${body}`;
}
