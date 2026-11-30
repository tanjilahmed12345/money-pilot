import { LIMITS } from "@/lib/validation-rules";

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

const INVALID_NUMBER = "Enter a valid number, like 250 or 250.50";

/**
 * Clean raw typed or pasted text into a canonical draft: currency symbols and spaces are
 * dropped, grouping commas ("1,23,456.50") are removed, and a lone decimal comma ("12,50",
 * as some keyboards type) becomes a dot. Returns null when the text cannot be an amount
 * (letters, two separators, a minus sign), so the caller can ignore the keystroke.
 */
export function sanitizeAmountInput(raw: string): string | null {
  let s = raw.replace(/[\s৳$€ ]/g, "");
  if (GROUPED.test(s)) s = s.replace(/,/g, "");
  else s = s.replace(",", ".");
  return DRAFT.test(s) ? s : null;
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
  const clean = sanitizeAmountInput(text);
  if (clean === null || !/\d/.test(clean)) return { ok: false, error: INVALID_NUMBER };
  const decimals = clean.split(".")[1] ?? "";
  if (decimals.length > MAX_AMOUNT_DECIMALS) {
    return { ok: false, error: "Use at most 2 decimal places" };
  }
  const value = Number(clean);
  if (!Number.isFinite(value)) return { ok: false, error: INVALID_NUMBER };
  if (value <= 0) return { ok: false, error: "Amount must be greater than zero" };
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

/** Move keyboard focus to the first invalid field after a failed submit. */
export function focusFirstInvalid(
  errors: Record<string, string | undefined>,
  fieldIds: Record<string, string>
): void {
  const id = firstInvalidFieldId(errors, fieldIds);
  if (id && typeof document !== "undefined") document.getElementById(id)?.focus();
}
