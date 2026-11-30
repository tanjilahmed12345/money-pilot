import Papa from "papaparse";
import { Transaction, TransactionType, Category } from "@/types";
import { matchCategory } from "./auto-categorize";
import { todayLocal, toLocalDateString } from "@/utils/dates";
import { LIMITS, isRealDate, roundMoney } from "./validation-rules";

export interface CsvRow {
  id: string;
  date: string;
  description: string;
  /** Amount as written in the file. */
  rawAmount: string;
  /** Absolute value of rawAmount rounded to 2 decimals; NaN when rawAmount holds no number. */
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

// An optional time ("10:30", "10:30:15", "10:30 AM") may follow a numeric date and is ignored.
const TIME_SUFFIX = String.raw`(?:[ T]\d{1,2}:\d{2}(?::\d{2})?\s*(?:[AaPp][Mm])?)?`;
const NUMERIC_DATE = new RegExp(String.raw`^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})${TIME_SUFFIX}$`);
const YEAR_FIRST_DATE = new RegExp(String.raw`^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})${TIME_SUFFIX}$`);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ].*)?$/;
const MONTH_NAME = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i;
const FOUR_DIGIT_YEAR = /(?:^|\D)\d{4}(?!\d)/;
const DAY_NUMBER = /(?:^|\D)\d{1,2}(?:st|nd|rd|th)?(?!\d)/i;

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
  if (ISO_DATE.test(cleaned)) return cleaned.substring(0, 10);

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

  // Month names ("Mar 5, 2025", "5 March 2025"): native parser, but only for text that holds a
  // month name, a day and a 4-digit year. The native parser invents the missing parts otherwise
  // ("12" becomes a date in 2001, "Mar 5" gets the current year).
  if (MONTH_NAME.test(cleaned) && DAY_NUMBER.test(cleaned.replace(FOUR_DIGIT_YEAR, " ")) && FOUR_DIGIT_YEAR.test(cleaned)) {
    const d = new Date(cleaned.replace(/(\d)(?:st|nd|rd|th)\b/gi, "$1")); // "5th" is not valid for Date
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
const US_GROUPED = /^\d{1,3}(,\d{3})*(\.\d+)?$/; // 1,234.50  1,234,567  1.234  12
const IN_GROUPED = /^\d{1,2}(,\d{2})*,\d{3}(\.\d+)?$/; // 1,23,456.50  12,34,567 (en-IN lakh/crore)
const EU_GROUPED = /^\d{1,3}(\.\d{3})*,\d{1,2}$/; // 1.234,50  12,5
const EU_THOUSANDS_ONLY = /^\d{1,3}(\.\d{3}){2,}$/; // 1.234.567
const PLAIN = /^(\d+\.?\d*|\.\d+)$/; // 1234  1234.5  12.  .5
const PLAIN_COMMA_DECIMAL = /^\d+,\d{1,2}$/; // 1234,50
const SPACE_GROUPED = /^\d{1,3}(\s\d{3})+([.,]\d+)?$/; // 1 234  1 234,50
const CURRENCY_PREFIX = /^(?:[A-Za-z]+\.?|[৳$€£₹])\s*/; // Tk. 500  Rs.500  BDT 500  ৳ 500
const CURRENCY_SUFFIX = /\s*[A-Za-z৳$€£₹][A-Za-z৳$€£₹.\s]*$/; // 500 BDT  500 Tk.  1,200 (est)

/**
 * Amount text to a signed number, or NaN when it is not a number we can read with confidence.
 *
 * This is the lenient CSV parser. It differs from the form parser, sanitizeAmountInput in
 * utils/amount-input.ts: the form field takes no sign and no currency words (a typed or pasted
 * "-5" is rejected there, and only a leading symbol or Tk/BDT is stripped), because a form amount
 * is always positive and the type is chosen separately. A bank file carries signs, parentheses,
 * currency words and European separators, so this parser accepts them and the caller takes the
 * absolute value (parseAmount) or the sign (parseSignedAmount).
 *
 * Policy, in order:
 * - Parentheses and a leading or trailing currency word or symbol are dropped, including the dot
 *   of an abbreviation: "Tk. 500", "Rs.1,200", "৳1,200", "500 BDT" and "(500.00)" all work.
 * - One sign, "-" or "+", is allowed in front of the digits.
 * - Scientific notation ("1e3") is NaN; dropping the "e" would turn it into 13.
 * - Whitespace between digits is allowed only as a 3-digit group ("1 234,50"); "12 34" is NaN.
 * - Separators: a single dot is a decimal point ("1.5", "1.234" is 1.234). Commas followed by
 *   exactly 3 digits are thousands ("1,234", "1,234,567", "1,234.50"). A trailing comma followed
 *   by 1-2 digits is a decimal comma ("12,50"), with dots as thousands ("1.234,50", "1.234.567").
 * - Indian (en-IN) grouping is accepted when it matches the pattern exactly: a first group of 1-3
 *   digits, then 2-digit groups, then a final 3-digit group ("1,23,456.50", "12,34,567",
 *   "৳1,23,456.50"). "12,34,56" and "1,234,56" are NaN.
 * - Everything else is NaN, for example "1,50.00", "1,2345", "12,345,67", "1.234,567", "1.2.3".
 *   These are guesses we refuse to make; the row becomes an error the user can fix.
 */
export function parseSignedAmount(raw: string): number {
  if (SCIENTIFIC.test(raw)) return NaN;
  let s = raw.replace(/[()]/g, "").trim();
  let sign = 1;
  let signSeen = false;
  const takeSign = () => {
    if (signSeen) return; // a second sign ("--5", "-৳-5") is left in place and fails below
    const m = s.match(/^([-+])\s*/);
    if (!m) return;
    signSeen = true;
    if (m[1] === "-") sign = -1;
    s = s.slice(m[0].length);
  };
  takeSign();
  for (let prev = ""; prev !== s; ) {
    prev = s;
    s = s.replace(CURRENCY_PREFIX, "");
  }
  takeSign(); // a sign may also follow the currency: "৳-500"
  s = s.replace(CURRENCY_SUFFIX, "").trim();

  if (/\s/.test(s)) {
    if (!SPACE_GROUPED.test(s)) return NaN;
    s = s.replace(/\s/g, "");
  }
  let value: number;
  if (US_GROUPED.test(s) || IN_GROUPED.test(s)) value = parseFloat(s.replace(/,/g, ""));
  else if (EU_GROUPED.test(s)) value = parseFloat(s.replace(/\./g, "").replace(",", "."));
  else if (EU_THOUSANDS_ONLY.test(s)) value = parseFloat(s.replace(/\./g, ""));
  else if (PLAIN_COMMA_DECIMAL.test(s)) value = parseFloat(s.replace(",", "."));
  else if (PLAIN.test(s)) value = parseFloat(s);
  else return NaN;
  return sign * value;
}

/** Amount text to its absolute value. NaN when it is not clearly a number. */
export function parseAmount(raw: string): number {
  return Math.abs(parseSignedAmount(raw));
}

/**
 * Why the server would reject this row, or an empty list. Mirrors transactionCreateSchema. The
 * amount is checked after rounding to 2 decimals (the server rounds too), so "12.345" is fine
 * and "0.004" is "must be greater than 0".
 */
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
  const amount = roundMoney(row.amount);
  if (!Number.isFinite(amount)) errors.push("Amount is not a number");
  else if (amount <= 0) errors.push("Amount must be greater than 0");
  else if (amount > LIMITS.maxAmount) errors.push("Amount is too large");
  if (!row.categoryId || row.categoryId.length > LIMITS.categoryRef) errors.push("Category is invalid");
  if (row.notes !== undefined && row.notes.trim().length > LIMITS.notes) {
    errors.push(`Notes are longer than ${LIMITS.notes} characters`);
  }
  return errors;
}

type RowPatch = Partial<
  Pick<CsvRow, "date" | "description" | "rawAmount" | "categoryId" | "type" | "selected">
>;

/** Key used to match an imported row against an existing transaction: date, amount, title. */
export function duplicateKey(date: string, amount: number, title: string): string {
  return `${date}|${amount}|${title.trim().toLowerCase()}`;
}

export function buildExistingKeys(existing: Transaction[]): Set<string> {
  return new Set(existing.map((t) => duplicateKey(t.date, t.amount, t.title)));
}

/**
 * Apply an edit to a row and recompute its errors. Pass `existingKeys` (buildExistingKeys) so a
 * date, amount or description edit re-checks the row against the existing transactions; without
 * it the row keeps its parsed isDuplicate flag.
 *
 * Selection: a row with errors or a duplicate is never auto-selected; a row that becomes valid
 * and unique after an edit is selected. An explicit `selected` in the patch is respected for
 * rows without errors.
 */
export function updateCsvRow(row: CsvRow, patch: RowPatch, existingKeys?: ReadonlySet<string>): CsvRow {
  const next: CsvRow = { ...row, ...patch };
  if (patch.rawAmount !== undefined) next.amount = roundMoney(parseAmount(patch.rawAmount));
  next.errors = validateCsvRow(next);
  if (existingKeys) next.isDuplicate = existingKeys.has(duplicateKey(next.date, next.amount, next.description));
  const auto = patch.selected === undefined;
  if (next.errors.length > 0) next.selected = false;
  else if (next.isDuplicate) {
    if (auto) next.selected = false;
  } else if (auto && (row.errors.length > 0 || row.isDuplicate)) next.selected = true;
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

/** Lowercase letters and single spaces only; "(BDT)" style qualifiers are dropped. */
function normalizeHeader(h: string): string {
  return h.replace(/\(.*?\)/g, " ").replace(/[^a-z]+/g, " ").trim();
}
const DEBIT_HEADER = /^(?:debits?|debit amount|withdrawals?|withdrawal amount|dr|money out|paid out)$/;
const CREDIT_HEADER = /^(?:credits?|credit amount|deposits?|deposit amount|cr|money in|paid in)$/;
const VALUE_HEADER = /^(?:value|transaction value)$/;
const TYPE_HEADER = /^(?:type|transaction type|txn type|tx type)$/;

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
        // Whole-header matches only, so "Credit Card No" is not a Credit column.
        const debitCol = pick((h) => DEBIT_HEADER.test(normalizeHeader(h)));
        const creditCol = pick((h) => CREDIT_HEADER.test(normalizeHeader(h)));
        const exactAmountCol = pick((h) => h === "amount");
        const splitColumns = exactAmountCol === undefined && debitCol && creditCol && debitCol !== creditCol;
        const amountCol =
          exactAmountCol ??
          pick(
            (h) => notDate(h) && h.includes("amount"),
            (h) => DEBIT_HEADER.test(normalizeHeader(h)) || CREDIT_HEADER.test(normalizeHeader(h)) || VALUE_HEADER.test(normalizeHeader(h))
          ) ??
          (notDate((headers[2] ?? "").toLowerCase()) ? headers[2] : undefined);
        // Optional columns, present in our own export (ID,Title,Amount,Type,Category,Date,Notes).
        const typeCol = find((h) => TYPE_HEADER.test(normalizeHeader(h)));
        const categoryCol = find((h) => h === "category");
        const notesCol = find((h) => h === "notes" || h === "note");

        const rowsData = results.data as Record<string, string>[];
        const cell = (raw: Record<string, string>, col: string | undefined) =>
          col === undefined ? "" : stripExportGuard(raw[col] ?? "");

        // One date order for the whole file (DD/MM vs MM/DD).
        const dateOrder = detectDateOrder(rowsData.map((r) => cell(r, dateCol)));
        const categoryIds = new Set(categories.map((c) => c.id));

        const existingKeys = buildExistingKeys(existingTransactions);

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
          const amount = roundMoney(Math.abs(signed)); // 2 decimals, like the server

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
          const isDuplicate = existingKeys.has(duplicateKey(date, amount, description));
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
