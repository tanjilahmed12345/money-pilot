import { LIMITS, roundMoney } from "@/lib/validation-rules";

/** Highest amount the API accepts (same limit as validation.ts). */
export const MAX_AMOUNT = LIMITS.maxAmount;
export const MAX_AMOUNT_DECIMALS = 2;

/**
 * HTML `pattern` for the amount field: digits with at most one decimal separator. Used with
 * `inputMode="decimal"` instead of `type="number"`, which misbehaves on some Android keyboards.
 */
export const AMOUNT_INPUT_PATTERN = "[0-9]*[.,]?[0-9]*";

/** Western (1,234,567) or Indian (12,34,567) thousands grouping, optional fraction. */
const GROUPED = /^(\d{1,3}(,\d{3})+|\d{1,2}(,\d{2})*,\d{3})(\.\d*)?$/;
/** What a field may hold while the user is still typing. */
const DRAFT = /^\d*\.?\d*$/;

const NOT_POSITIVE = "Amount must be greater than zero";
const INVALID_NUMBER = "Enter a valid number, like 250 or 250.50";

const BENGALI_DIGITS = /[\u09E6-\u09EF]/g;
/** A currency symbol or word at the start of pasted text: ৳ $ € Tk Tk. BDT. */
const LEADING_CURRENCY = /^\s*(?:tk\.?|bdt|[৳$€])\s*/i;

/** Bengali digits (০-৯) to Latin (0-9). */
function latinDigits(text: string): string {
  return text.replace(BENGALI_DIGITS, (d) => String(d.charCodeAt(0) - 0x09e6));
}

/**
 * Clean raw typed or pasted text into a canonical draft: Bengali digits become Latin, a leading
 * currency symbol or word (৳, $, €, Tk, BDT) is dropped, so are remaining symbols and spaces,
 * grouping commas ("1,23,456.50") are removed, and a lone decimal comma ("12,50", as some
 * keyboards type) becomes a dot. Returns null when the text cannot be an amount (letters, two
 * separators, a minus sign), so the caller can ignore the keystroke or flag the paste.
 *
 * This is the strict form parser: it takes no sign and no trailing currency words. The CSV
 * importer uses the lenient parseSignedAmount in lib/csv-import.ts, which accepts signs,
 * parentheses, currency words on either side and European separators, because bank files carry
 * them and a form field does not (the transaction type is a separate control).
 */
export function sanitizeAmountInput(raw: string): string | null {
  let s = latinDigits(raw);
  for (let prev = ""; prev !== s; ) {
    prev = s;
    s = s.replace(LEADING_CURRENCY, "");
  }
  s = s.replace(/[\s৳$€ ]/g, "");
  if (GROUPED.test(s)) s = s.replace(/,/g, "");
  else s = s.replace(",", ".");
  return DRAFT.test(s) ? s : null;
}

/** Longest text kept in the field when a paste is not a usable amount. */
const MAX_RAW_LENGTH = 64;

export type AmountEditKind = "type" | "paste" | "delete";

/**
 * The text a money field should hold after an edit, or null to ignore the edit.
 *
 * A usable result is the sanitised draft. Unusable text is dropped for a typed keystroke (the
 * key just does nothing), but kept as the raw text for a paste so the user sees what happened
 * and blur validation explains it, and for a deletion or any edit while the field already holds
 * unusable text, so the user can always edit their way out of it.
 */
export function nextAmountText(prev: string, raw: string, kind: AmountEditKind): string | null {
  const clean = sanitizeAmountInput(raw);
  if (clean !== null) return clean;
  if (kind === "type" && sanitizeAmountInput(prev) !== null) return null;
  return raw.slice(0, MAX_RAW_LENGTH);
}

/**
 * Amount as text for an edit form: rounded to 2 decimals so a stored 12.345 (or 0.1 + 0.2)
 * loads as "12.35" and saving does not fail the 2-decimal rule.
 */
export function amountToInput(amount: number): string {
  return String(roundMoney(amount));
}

export type AmountResult =
  | { ok: true; value: number }
  | { ok: false; error: string };

/**
 * Parse and validate a money amount typed by the user: finite, greater than zero, at most
 * 1e12 and at most two decimals. A client-side convenience only; the API enforces the same
 * rules with zod.
 */
export function validateAmount(raw: string): AmountResult {
  const text = raw.trim();
  if (text === "") return { ok: false, error: "Enter an amount" };
  const negative = /^[-\u2212]/.test(text);
  const clean = sanitizeAmountInput(negative ? text.replace(/^[-\u2212]\s*/, "") : text);
  if (clean === null || !/\d/.test(clean)) return { ok: false, error: INVALID_NUMBER };
  if (negative) return { ok: false, error: NOT_POSITIVE };
  const decimals = clean.split(".")[1] ?? "";
  if (decimals.length > MAX_AMOUNT_DECIMALS) {
    return { ok: false, error: "Use at most 2 decimal places" };
  }
  const value = Number(clean);
  if (!Number.isFinite(value)) return { ok: false, error: INVALID_NUMBER };
  if (value <= 0) return { ok: false, error: NOT_POSITIVE };
  if (value > MAX_AMOUNT) return { ok: false, error: "Amount is too large" };
  return { ok: true, value };
}

/** The parsed number when the text is a valid amount, otherwise null. */
export function parseAmount(raw: string): number | null {
  const result = validateAmount(raw);
  return result.ok ? result.value : null;
}

/**
 * Id of the first field with an error, in the key order of `fieldIds` (the visual order of
 * the form), or null. Callers focus that element after a failed submit.
 */
export function firstInvalidFieldId(
  errors: Record<string, string | undefined>,
  fieldIds: Record<string, string>
): string | null {
  for (const key of Object.keys(fieldIds)) {
    if (errors[key]) return fieldIds[key];
  }
  return null;
}

/**
 * Move keyboard focus to the first invalid field after a failed submit. A field that is not in
 * the DOM right now (a control swapped out for an inline editor) is skipped, so focus goes to
 * the next invalid field instead of nowhere.
 */
export function focusFirstInvalid(
  errors: Record<string, string | undefined>,
  fieldIds: Record<string, string>
): void {
  if (typeof document === "undefined") return;
  for (const key of Object.keys(fieldIds)) {
    if (!errors[key]) continue;
    const el = document.getElementById(fieldIds[key]);
    if (el) {
      el.focus();
      return;
    }
  }
}
