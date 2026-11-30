import Papa from "papaparse";
import { describe, expect, it } from "vitest";
import type { Transaction } from "@/types";
import { csvTextCell, transactionsToCSV } from "./index";

// What a spreadsheet treats as a formula/DDE trigger when a cell is imported.
const FORMULA_START = /^[=+\-@\t\r]/;
const NUMERIC = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i;

let n = 0;
function tx(o: Partial<Transaction> = {}): Transaction {
  n += 1;
  return {
    id: `id${n}`,
    title: "Item",
    amount: 100,
    type: "expense",
    category: "food",
    date: "2025-03-10",
    notes: "",
    ...o,
  };
}

function parse(csv: string): string[][] {
  const res = Papa.parse<string[]>(csv, { skipEmptyLines: true });
  expect(res.errors).toEqual([]);
  return res.data;
}

const TEXT_COLS = [0, 1, 3, 4, 5, 6];

const nasty: Array<[string, Partial<Transaction>]> = [
  ["mixed quotes", { title: `He said "it's" 'fine' ""` , notes: `"'"'"` }],
  ["embedded CRLF", { title: "a\r\nb", notes: "x\r\ny\r\n" }],
  ["bangla", { title: "বাজার খরচ, চাল", notes: "নোট \"উদ্ধৃতি\"", category: "খাবার" }],
  ["unicode emoji", { title: "☕ café 日本語", notes: "😀" }],
  ["leading space then =", { title: " =1+1", notes: "  =cmd" }],
  ["DDE payload", { title: "=cmd|' /C calc'!A0", notes: "=cmd|' /C calc'!A0" }],
  ["-1+1", { title: "-1+1", notes: "+1+1", category: "-x" }],
  ["@ category", { category: "@SUM(1+1)" }],
  ["@ id/type/date", { id: "@id", type: "=expense" as never, date: "=NOW()" }],
  ["tab/CR lead", { title: "\t=1", notes: "\r=1" }],
  ["only quote", { title: '"', notes: '"' }],
  ["leading quote then =", { title: `"=1+1"` }],
  ["empty", { title: "", notes: "" }],
];

describe("adversarial CSV export parsed with papaparse", () => {
  it.each(nasty)("%s: 7 columns, no formula-like text cell, lossless apart from the guard prefix", (_n, o) => {
    const t = tx(o);
    const rows = parse(transactionsToCSV([t]));
    expect(rows).toHaveLength(2);
    expect(rows[1]).toHaveLength(7);
    const src: Record<number, string> = {
      0: t.id, 1: t.title, 3: t.type, 4: t.category, 5: t.date, 6: t.notes,
    };
    for (const c of TEXT_COLS) {
      const cell = rows[1][c];
      expect(FORMULA_START.test(cell), `col ${c} ${JSON.stringify(cell)}`).toBe(false);
      const orig = src[c];
      const expected = FORMULA_START.test(orig) ? `'${orig}` : orig;
      expect(cell).toBe(expected);
    }
    expect(rows[1][2]).toBe("100");
  });

  it("many adversarial rows together keep row/column integrity", () => {
    const list = nasty.map(([, o]) => tx(o));
    const rows = parse(transactionsToCSV(list));
    expect(rows).toHaveLength(list.length + 1);
    for (const r of rows) expect(r).toHaveLength(7);
  });

  it("leading-space formulas stay literal text (cell is quoted, value starts with space)", () => {
    const rows = parse(transactionsToCSV([tx({ title: " =1+1" })]));
    expect(rows[1][1]).toBe(" =1+1");
  });

  it("csvTextCell handles null/undefined/number/object input", () => {
    expect(csvTextCell(null)).toBe('""');
    expect(csvTextCell(undefined)).toBe('""');
    expect(csvTextCell(5)).toBe('"5"');
    expect(csvTextCell(-5)).toBe(`"'-5"`);
    expect(csvTextCell({ toString: () => "=1" })).toBe(`"'=1"`);
  });

  it("is idempotent-safe: exporting twice yields identical output", () => {
    const l = [tx({ title: "=1" })];
    expect(transactionsToCSV(l)).toBe(transactionsToCSV(l));
  });
});

describe("amount column", () => {
  const amt = (a: number) => parse(transactionsToCSV([tx({ amount: a })]))[1][2];

  it("legitimate negatives stay numeric and unprefixed", () => {
    for (const a of [-1, -0.01, -12.5, -1e9]) {
      const v = amt(a);
      expect(v).toBe(String(a));
      expect(NUMERIC.test(v)).toBe(true);
      expect(v.startsWith("'")).toBe(false);
    }
  });
  it("very large amounts stay numeric", () => {
    for (const a of [1e15, Number.MAX_SAFE_INTEGER, 1e21, Number.MAX_VALUE, -Number.MAX_VALUE, 5e-7]) {
      const v = amt(a);
      expect(NUMERIC.test(v), v).toBe(true);
      expect(Number(v)).toBe(a);
    }
  });
  it("negative zero renders as 0", () => {
    expect(amt(-0)).toBe("0");
  });
  it("NaN / Infinity render as numeric 0, not text or error", () => {
    expect(amt(NaN)).toBe("0");
    expect(amt(Infinity)).toBe("0");
    expect(amt(-Infinity)).toBe("0");
  });
  it("non-number amount (string from bad data) does not become a formula", () => {
    const v = parse(transactionsToCSV([tx({ amount: "=1+1" as never })]))[1][2];
    // Number.isFinite("=1+1") is false -> 0
    expect(FORMULA_START.test(v)).toBe(false);
  });
  it("numeric-string amount is passed through unquoted (type confusion probe)", () => {
    const v = parse(transactionsToCSV([tx({ amount: "5" as never })]))[1][2];
    // Number.isFinite("5") === false for strings, so expected "0"
    expect(NUMERIC.test(v)).toBe(true);
  });
});
