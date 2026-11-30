import Papa from "papaparse";
import { Transaction, TransactionType, Category } from "@/types";
import { matchCategory } from "./auto-categorize";
import { todayLocal, toLocalDateString } from "@/utils/dates";
import { LIMITS, isRealDate } from "./validation-rules";

export interface CsvRow {
  id: string;
  date: string;
  description: string;
  /** Amount as written in the file. */
  rawAmount: string;
  /** Absolute value of rawAmount; NaN when rawAmount holds no number. */
  amount: number;
  type: TransactionType;
  categoryId: string;
  /** Present only when the file has a Notes column (our own export does). */
  notes?: string;
  isDuplicate: boolean;
  selected: boolean;
  /** Reasons the server would reject this row. Rows with errors are never imported. */
  errors: string[];
  /**
   * True when the row had errors as parsed. Set once and never cleared by edits: the preview
   * keeps the edit inputs mounted for these rows, so fixing a field does not unmount the input
   * (losing focus and truncating what the user is typing, e.g. "1" of "1200").
   */
  needsFix: boolean;
}

const DEFAULT_NOTES = "Imported from CSV";
const TRANSACTION_TYPES: readonly TransactionType[] = ["expense", "income", "transfer"];

function autoCategorize(description: string, categories: Category[], merchantMap: Record<string, string>): string {
  return matchCategory(description, merchantMap, categories) || "cat-others";
}

// ─── Export guard ──────────────────────────────────────────

/**
 * The CSV export prefixes a single quote to text starting with = + - @ tab or CR so spreadsheets
 * do not run it as a formula (see csvTextCell in utils). Undo that on import: a leading quote
 * followed by one of those characters. A quote before anything else is real text and is kept.
 */
export function stripExportGuard(value: string): string {
  return /^'[=+\-@\t\r]/.test(value) ? value.slice(1) : value;
}

// ─── Dates ─────────────────────────────────────────────────

/**
 * Order of the day and month in numeric dates such as 05/03/2025.
 * "dmy" = day first (DD/MM/YYYY), "mdy" = month first (MM/DD/YYYY).
 */
export type DateOrder = "dmy" | "mdy";

/** Bangladesh users write DD/MM/YYYY, so a file with no evidence either way is read day-first. */
export const DEFAULT_DATE_ORDER: DateOrder = "dmy";

const NUMERIC_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;
const YEAR_FIRST_DATE = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/;
const ISO_PREFIX = /^\d{4}-\d{2}-\d{2}/;

/**
 * Decide DD/MM vs MM/DD for a whole file from its date column.
 *
 * - A date whose first part is above 12 can only be day-first; one whose second part is above 12
 *   can only be month-first. These are the evidence.
 * - All evidence agrees: use that order for the ambiguous dates too (a file is consistent).
 * - No evidence (every date is ambiguous, e.g. 03/04/2025): DEFAULT_DATE_ORDER (day-first).
 * - Mixed evidence (the file is not consistent): the more common order wins; a tie is day-first.
 *   Dates that are unambiguous are always read as written, whatever the winner is.
 */
export function detectDateOrder(rawDates: string[]): DateOrder {
  let dmy = 0;
  let mdy = 0;
  for (const raw of rawDates) {
    const m = raw.trim().match(NUMERIC_DATE);
    if (!m) continue;
    const first = Number(m[1]);
    const second = Number(m[2]);
    if (first > 12 && second <= 12) dmy++;
    else if (second > 12 && first <= 12) mdy++;
  }
  if (dmy === 0 && mdy === 0) return DEFAULT_DATE_ORDER;
  return mdy > dmy ? "mdy" : "dmy";
}

function ymd(y: string, m: string, d: string): string {
  return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

/**
 * Parse a date to YYYY-MM-DD, or null when it cannot be recognised. The result is NOT checked
 * to be a real calendar date (30 Feb comes back as written); validateCsvRow does that.
 * `order` only matters for ambiguous numeric dates (both parts 12 or below).
 */
export function parseDateStrict(raw: string, order: DateOrder = DEFAULT_DATE_ORDER): string | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;

  // ISO format, optionally followed by a time
  if (ISO_PREFIX.test(cleaned)) return cleaned.substring(0, 10);

  // YYYY/MM/DD or YYYY.MM.DD
  const yearFirst = cleaned.match(YEAR_FIRST_DATE);
  if (yearFirst) return ymd(yearFirst[1], yearFirst[2], yearFirst[3]);

  // DD/MM/YYYY or MM/DD/YYYY (also with - or . as separator)
  const numeric = cleaned.match(NUMERIC_DATE);
  if (numeric) {
    const [, a, b, year] = numeric;
    if (Number(a) > 12) return ymd(year, b, a); // only day-first can have a first part above 12
    if (Number(b) > 12) return ymd(year, a, b); // only month-first can have a second part above 12
    return order === "mdy" ? ymd(year, a, b) : ymd(year, b, a);
  }

  // Month names ("Mar 5, 2025"): native parser. Restricted to text with letters because the
  // native parser invents dates from stray numbers ("12" becomes a date in 2001).
  if (/[A-Za-z]/.test(cleaned)) {
    const d = new Date(cleaned);
    if (!isNaN(d.getTime())) return toLocalDateString(d);
  }

  return null;
}

/** Lenient variant: an unrecognised date becomes today. The importer uses parseDateStrict. */
export function parseDate(raw: string, order: DateOrder = DEFAULT_DATE_ORDER): string {
  return parseDateStrict(raw, order) ?? todayLocal();
}

// ─── Row validation (same rules as transactionCreateSchema on the server) ──

const SCIENTIFIC = /\d\s*e\s*[+-]?\s*\d/i;
const US_GROUPED = /^-?\d{1,3}(,\d{3})*(\.\d+)?$/; // 1,234.50  1,234,567  1234.5
const EU_GROUPED = /^-?\d{1,3}(\.\d{3})*,\d{1,2}$/; // 1.234,50  12,5
const EU_THOUSANDS_ONLY = /^-?\d{1,3}(\.\d{3}){2,}$/; // 1.234.567
const PLAIN = /^-?(\d+\.?\d*|\.\d+)$/; // 1234  1234.5  12.  .5
const PLAIN_COMMA_DECIMAL = /^-?\d+,\d{1,2}$/; // 1234,50

/**
 * Amount text to a signed number, or NaN when it is not clearly a number. Never guesses:
 * - Currency symbols, letters, spaces and parentheses are ignored (so "৳1,200" and "(500.00)" work).
 * - Scientific notation ("1e3") is rejected; stripping the "e" would turn it into 13.
 * - "1,234.50", "1,234,567" (comma thousands) and "1.234,50", "12,50", "1.234.567" (dot thousands,
 *   decimal comma with 1-2 digits) are understood. Any other mix, such as "1,50.00", is NaN.
 */
export function parseSignedAmount(raw: string): number {
  if (SCIENTIFIC.test(raw)) return NaN;
  const s = raw.replace(/[^0-9.,\-]/g, "");
  if (US_GROUPED.test(s)) return parseFloat(s.replace(/,/g, ""));
  if (EU_GROUPED.test(s)) return parseFloat(s.replace(/\./g, "").replace(",", "."));
  if (EU_THOUSANDS_ONLY.test(s)) return parseFloat(s.replace(/\./g, ""));
  if (PLAIN_COMMA_DECIMAL.test(s)) return parseFloat(s.replace(",", "."));
  if (PLAIN.test(s)) return parseFloat(s);
  return NaN;
}

/** Amount text to its absolute value. NaN when it is not clearly a number. */
export function parseAmount(raw: string): number {
  return Math.abs(parseSignedAmount(raw));
}

/** Why the server would reject this row, or an empty list. Mirrors transactionCreateSchema. */
export function validateCsvRow(
  row: Pick<CsvRow, "date" | "description" | "amount" | "categoryId" | "notes">
): string[] {
  const errors: string[] = [];
  if (!isRealDate(row.date)) {
    errors.push(
      row.date
        ? `Date "${row.date}" is not a real date (use YYYY-MM-DD)`
        : "Date is missing or not recognised"
    );
  }
  const title = row.description.trim();
  if (title.length === 0) errors.push("Description is required");
  else if (title.length > LIMITS.title) errors.push(`Description is longer than ${LIMITS.title} characters`);
  if (!Number.isFinite(row.amount)) errors.push("Amount is not a number");
  else if (row.amount <= 0) errors.push("Amount must be greater than 0");
  else if (row.amount > LIMITS.maxAmount) errors.push("Amount is too large");
  if (!row.categoryId || row.categoryId.length > LIMITS.categoryRef) errors.push("Category is invalid");
  if (row.notes !== undefined && row.notes.trim().length > LIMITS.notes) {
    errors.push(`Notes are longer than ${LIMITS.notes} characters`);
  }
  return errors;
}

type RowPatch = Partial<
  Pick<CsvRow, "date" | "description" | "rawAmount" | "categoryId" | "type" | "selected">
>;

/**
 * Apply an edit to a row and recompute its errors. A row that becomes valid is selected (unless
 * it is a duplicate); a row with errors is never selected.
 */
export function updateCsvRow(row: CsvRow, patch: RowPatch): CsvRow {
  const next: CsvRow = { ...row, ...patch };
  if (patch.rawAmount !== undefined) next.amount = parseAmount(patch.rawAmount);
  next.errors = validateCsvRow(next);
  if (next.errors.length > 0) next.selected = false;
  else if (row.errors.length > 0 && !row.isDuplicate && patch.selected === undefined) next.selected = true;
  return next;
}

// ─── Parsing ───────────────────────────────────────────────

function inferType(amount: number, description: string): TransactionType {
  if (amount > 0) {
    const lower = description.toLowerCase();
    if (lower.includes("salary") || lower.includes("deposit") || lower.includes("payment received") || lower.includes("freelance")) {
      return "income";
    }
    // Positive amounts could be income or expense depending on bank format
    return "expense";
  }
  return "expense";
}

export function parseCsv(
  file: File,
  categories: Category[],
  existingTransactions: Transaction[],
  merchantMap: Record<string, string> = {}
): Promise<CsvRow[]> {
  return new Promise((resolve, reject) => {
    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      complete(results) {
        if (!results.data || results.data.length === 0) {
          reject(new Error("No data found in CSV"));
          return;
        }

        const headers = results.meta.fields || [];
        const headerLower = headers.map((h) => h.trim().toLowerCase());
        const find = (match: (h: string) => boolean) => headers[headerLower.findIndex(match)];

        // First header matched by the first matcher that matches anything (most specific first).
        const pick = (...matchers: ((h: string) => boolean)[]) => {
          for (const m of matchers) {
            const col = find(m);
            if (col !== undefined) return col;
          }
          return undefined;
        };
        const notDate = (h: string) => !h.includes("date");

        // Auto-detect column mapping
        const dateCol =
          pick(
            (h) => h === "date",
            (h) => h.includes("date") && !h.includes("value"), // "Value Date" is the last resort
            (h) => h.includes("date")
          ) || headers[0];
        const descCol = find((h) =>
          h.includes("description") || h.includes("merchant") || h.includes("name") || h.includes("title") ||
          h.includes("memo") || h.includes("narration") || h.includes("particular")
        ) || headers[1];

        // Amount: an explicit Amount column wins; else separate Debit and Credit columns (bank
        // statements); else any single money-like column. A header with "date" is never an amount.
        const debitCol = pick((h) => notDate(h) && /debit|withdraw/.test(h));
        const creditCol = pick((h) => notDate(h) && /credit|deposit/.test(h));
        const exactAmountCol = pick((h) => h === "amount");
        const splitColumns = exactAmountCol === undefined && debitCol && creditCol && debitCol !== creditCol;
        const amountCol =
          exactAmountCol ??
          pick((h) => notDate(h) && h.includes("amount"), (h) => notDate(h) && /debit|credit|withdraw|deposit|value/.test(h)) ??
          (notDate((headers[2] ?? "").toLowerCase()) ? headers[2] : undefined);
        // Optional columns, present in our own export (ID,Title,Amount,Type,Category,Date,Notes).
        const typeCol = find((h) => h.includes("type"));
        const categoryCol = find((h) => h === "category");
        const notesCol = find((h) => h === "notes" || h === "note");

        const rowsData = results.data as Record<string, string>[];
        const cell = (raw: Record<string, string>, col: string | undefined) =>
          col === undefined ? "" : stripExportGuard(raw[col] ?? "");

        // One date order for the whole file (DD/MM vs MM/DD).
        const dateOrder = detectDateOrder(rowsData.map((r) => cell(r, dateCol)));
        const categoryIds = new Set(categories.map((c) => c.id));

        // Build duplicate key set from existing transactions
        const existingKeys = new Set(
          existingTransactions.map((t) => `${t.date}|${t.amount}|${t.title.toLowerCase()}`)
        );

        const rows: CsvRow[] = [];
        for (const raw of rowsData) {
          const dateRaw = cell(raw, dateCol).trim();
          const description = cell(raw, descCol).trim();
          let rawAmount = cell(raw, amountCol).trim();
          // Debit/Credit statements: whichever of the two cells holds a value (zero counts as empty).
          let splitType: TransactionType | undefined;
          const extraErrors: string[] = [];
          if (splitColumns) {
            const debitRaw = cell(raw, debitCol).trim();
            const creditRaw = cell(raw, creditCol).trim();
            const filled = (v: string) => v !== "" && parseAmount(v) !== 0;
            if (filled(debitRaw) && filled(creditRaw)) {
              rawAmount = "";
              extraErrors.push("Both Debit and Credit have a value; enter the amount");
            } else if (filled(creditRaw)) {
              rawAmount = creditRaw;
              splitType = "income";
            } else {
              rawAmount = debitRaw || creditRaw; // a lone zero stays zero and is reported
              splitType = "expense";
            }
          }

          if (!dateRaw && !description && !rawAmount && extraErrors.length === 0) continue;

          // Unrecognised dates are kept as written so the preview can show and flag them.
          const date = parseDateStrict(dateRaw, dateOrder) ?? dateRaw;
          const signed = parseSignedAmount(rawAmount);
          const amount = Math.abs(signed);

          // The export's Type column wins over the sign of the amount, which carries no type;
          // after that a Debit/Credit column decides, then keywords in the description.
          const typeText = cell(raw, typeCol).trim().toLowerCase();
          const type = (TRANSACTION_TYPES as readonly string[]).includes(typeText)
            ? (typeText as TransactionType)
            : splitType ?? inferType(signed, description);

          const exportedCategory = cell(raw, categoryCol).trim();
          const categoryId = categoryIds.has(exportedCategory)
            ? exportedCategory
            : autoCategorize(description, categories, merchantMap);

          const notes = notesCol === undefined ? undefined : cell(raw, notesCol);
          const key = `${date}|${amount}|${description.toLowerCase()}`;
          const isDuplicate = existingKeys.has(key);
          const errors = [...extraErrors, ...validateCsvRow({ date, description, amount, categoryId, notes })];

          rows.push({
            id: crypto.randomUUID(),
            date,
            description,
            rawAmount,
            amount,
            type,
            categoryId,
            notes,
            isDuplicate,
            selected: !isDuplicate && errors.length === 0,
            errors,
            needsFix: errors.length > 0,
          });
        }

        resolve(rows);
      },
      error(err) {
        reject(err);
      },
    });
  });
}

/** Selected rows that pass validation, as transactions ready for the store. */
export function csvRowsToTransactions(rows: CsvRow[]): Omit<Transaction, "id">[] {
  return rows
    .filter((r) => r.selected && r.errors.length === 0)
    .map((r) => ({
      title: r.description.trim(),
      amount: r.amount,
      type: r.type,
      category: r.categoryId,
      date: r.date,
      notes: r.notes ?? DEFAULT_NOTES,
    }));
}
