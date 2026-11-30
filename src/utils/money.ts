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

// Largest first. BDT counts in thousands, lakh (1e5) and crore (1e7).
const BDT_UNITS: ShortUnit[] = [
  { size: 1e7, suffix: "Cr" },
  { size: 1e5, suffix: "L" },
  { size: 1e3, suffix: "K" },
];
const INTL_UNITS: ShortUnit[] = [
  { size: 1e12, suffix: "T" },
  { size: 1e9, suffix: "B" },
  { size: 1e6, suffix: "M" },
  { size: 1e3, suffix: "K" },
];

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Short money for chart axes and tight cells: ৳1.2L, ৳3.4Cr, ৳12K for BDT; $1.2K, $3.4M for
 * the others. Values under 1,000 are shown as whole numbers (৳950). One decimal at most,
 * trailing ".0" dropped.
 */
export function formatCurrencyShort(amount: number, currency: Currency): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const abs = Math.abs(safe);
  const units = currency === "৳" ? BDT_UNITS : INTL_UNITS;

  let idx = units.findIndex((u) => abs >= u.size);
  let body: string;
  if (idx === -1) {
    body = String(Math.round(abs));
  } else {
    // 99,999 would round to "100K"; promote to the next unit so it reads "1L".
    while (idx > 0 && round1(abs / units[idx].size) * units[idx].size >= units[idx - 1].size) {
      idx -= 1;
    }
    const unit = units[idx];
    body = `${round1(abs / unit.size)}${unit.suffix}`;
  }
  const negative = safe < 0 && body !== "0";
  return `${negative ? "-" : ""}${currency}${body}`;
}
