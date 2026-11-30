/**
 * T25 QA: adversarial CSV import checks. The invariant under test everywhere: whatever the file
 * holds, every object that csvRowsToTransactions hands to the store passes the server's
 * transactionImportSchema and carries no userId / id / row-state fields.
 */
import { describe, expect, it, vi } from "vitest";

// Papa.parse(File) needs FileReader, which Node lacks (same shim as csv-import.test.ts).
vi.mock("papaparse", async () => {
  const actual = (await vi.importActual("papaparse")) as { default: typeof import("papaparse") };
  const real = actual.default;
  return {
    default: {
      ...real,
      parse: (input: File, config: Record<string, unknown>) => {
        input.text().then((text) => real.parse(text, config as never));
      },
    },
  };
});

import {
  parseCsv,
  csvRowsToTransactions,
  updateCsvRow,
  detectDateOrder,
  parseDateStrict,
  parseAmount,
  type CsvRow,
} from "./csv-import";
import { transactionImportSchema, transactionCreateSchema } from "./validation";
import { LIMITS } from "./validation-rules";
import { transactionsToCSV } from "@/utils";
import type { Category, Transaction } from "@/types";

const categories: Category[] = [
  { id: "cat-food", name: "Food", color: "#000", icon: "x" } as Category,
  { id: "cat-salary", name: "Salary", color: "#000", icon: "x" } as Category,
  { id: "cat-others", name: "Others", color: "#000", icon: "x" } as Category,
];

const file = (text: string) => new File([text], "t.csv", { type: "text/csv" });
const parse = (text: string, existing: Transaction[] = []) => parseCsv(file(text), categories, existing);

const ALLOWED_KEYS = ["amount", "category", "date", "notes", "title", "type"];

/** The payload the page would send: the store adds a fresh id per row (see handleImport). */
function payloadOf(rows: CsvRow[]) {
  const txs = csvRowsToTransactions(rows);
  for (const t of txs) {
    expect(Object.keys(t).sort()).toEqual(ALLOWED_KEYS); // no userId, id, errors, selected ...
  }
  return txs.map((t) => ({ ...t, id: crypto.randomUUID() }));
}

function assertServerAccepts(rows: CsvRow[]) {
  const payload = payloadOf(rows);
  const res = transactionImportSchema.safeParse(payload);
  expect(res.success, res.success ? "" : JSON.stringify(res.error.issues.slice(0, 3))).toBe(true);
  return payload;
}

describe("date order detection, adversarial", () => {
  it("one unambiguous DD/MM row decides all the ambiguous rows (day-first)", async () => {
    const lines = ["Date,Description,Amount", "25/03/2025,Anchor,-1"];
    for (let i = 1; i <= 30; i++) lines.push(`0${(i % 9) + 1}/0${((i + 2) % 9) + 1}/2025,Row ${i},-${i}`);
    const rows = await parse(lines.join("\n"));
    expect(rows[0].date).toBe("2025-03-25");
    expect(rows[1].date).toBe("2025-04-02"); // 02/04 -> day 2, month 4 (day-first)
    for (const r of rows) expect(r.errors).toEqual([]);
    assertServerAccepts(rows);
  });

  it("one unambiguous MM/DD row decides all the ambiguous rows (month-first)", async () => {
    const rows = await parse("Date,Description,Amount\n03/25/2025,Anchor,-1\n02/03/2025,Amb,-2\n");
    expect(rows[0].date).toBe("2025-03-25");
    expect(rows[1].date).toBe("2025-02-03");
  });

  it("conflicting evidence (both >12 patterns): majority wins for ambiguous rows, unambiguous rows read as written", async () => {
    const text = [
      "Date,Description,Amount",
      "25/03/2025,dmy-1,-1",
      "26/03/2025,dmy-2,-1",
      "27/03/2025,dmy-3,-1",
      "03/25/2025,mdy-1,-1",
      "04/26/2025,mdy-2,-1",
      "05/04/2025,ambiguous,-1",
    ].join("\n");
    const rows = await parse(text);
    expect(rows.map((r) => r.date)).toEqual([
      "2025-03-25", "2025-03-26", "2025-03-27", "2025-03-25", "2025-04-26",
      "2025-04-05", // 3 dmy vs 2 mdy: day-first
    ]);
    expect(rows.every((r) => r.errors.length === 0)).toBe(true);
  });

  it("a tie in conflicting evidence falls back to day-first", () => {
    expect(detectDateOrder(["25/03/2025", "03/25/2025"])).toBe("dmy");
    expect(parseDateStrict("05/04/2025", detectDateOrder(["25/03/2025", "03/25/2025"]))).toBe("2025-04-05");
  });

  it("a date with both parts above 12 can never become a payload row", async () => {
    const rows = await parse("Date,Description,Amount\n13/13/2025,Bad,-5\n31/04/2025,Apr31,-5\n29/02/2025,NotLeap,-5\n29/02/2024,Leap,-5\n");
    expect(rows.map((r) => r.errors.length > 0)).toEqual([true, true, true, false]);
    expect(assertServerAccepts(rows)).toHaveLength(1);
  });

  it("2-digit years are never silently mis-parsed: numeric forms become error rows, not wrong dates", async () => {
    const rows = await parse("Date,Description,Amount\n05/03/25,A,-5\n5-3-25,B,-5\n25/12/99,C,-5\n");
    for (const r of rows) {
      expect(r.errors.length).toBeGreaterThan(0);
      expect(r.selected).toBe(false);
    }
    expect(csvRowsToTransactions(rows)).toEqual([]);
  });

  it("2-digit year with a month name yields either an error row or a valid date within 1900-2100", async () => {
    const rows = await parse('Date,Description,Amount\n5-Mar-25,A,-5\n"Mar 5, 25",B,-5\n');
    for (const r of rows) {
      if (r.errors.length === 0) expect(r.date).toMatch(/^(19|20)\d\d-\d\d-\d\d$/);
    }
    assertServerAccepts(rows);
  });

  it("ISO date with a time and mixed separators (YYYY/MM/DD, DD.MM.YYYY, DD-MM-YYYY) in one file", async () => {
    const rows = await parse(
      "Date,Description,Amount\n2025-03-01T10:00:00Z,iso,-1\n2025/03/02,slash,-1\n20.03.2025,dot,-1\n21-03-2025,dash,-1\n"
    );
    expect(rows.map((r) => r.date)).toEqual(["2025-03-01", "2025-03-02", "2025-03-20", "2025-03-21"]);
    expect(rows.every((r) => r.errors.length === 0)).toBe(true);
  });

  it("mixed separators decide the order together (21-03-2025 proves day-first for 04/05/2025)", async () => {
    const rows = await parse("Date,Description,Amount\n21-03-2025,a,-1\n04/05/2025,b,-1\n04.05.2025,c,-1\n");
    expect(rows.map((r) => r.date)).toEqual(["2025-03-21", "2025-05-04", "2025-05-04"]);
  });
});

describe("file-level quirks", () => {
  it("strips a BOM at the start of the file so the Date column is still found", async () => {
    const rows = await parse("﻿Date,Description,Amount\n2025-03-01,Coffee,-4.5\n");
    expect(rows).toHaveLength(1);
    expect(rows[0].date).toBe("2025-03-01");
    expect(rows[0].errors).toEqual([]);
  });

  it("BOM + our own export header (ID,Title,...) round-trips", async () => {
    const tx: Transaction[] = [
      { id: "a", title: "Tea", amount: 20, type: "income", category: "cat-salary", date: "2025-03-01", notes: "n" },
    ];
    const rows = await parse("﻿" + transactionsToCSV(tx));
    expect(csvRowsToTransactions(rows)).toEqual([
      { title: "Tea", amount: 20, type: "income", category: "cat-salary", date: "2025-03-01", notes: "n" },
    ]);
  });

  it("Bangla text in titles and notes survives, and the Bangla taka sign in amounts is tolerated", async () => {
    const rows = await parse("Date,Description,Amount,Notes\n2025-03-01,চা ও বিস্কুট,৳ 1,50.00,\n".replace("৳ 1,50.00", '"৳1,250.00"'));
    expect(rows[0].description).toBe("চা ও বিস্কুট");
    expect(rows[0].amount).toBe(1250);
    expect(rows[0].errors).toEqual([]);
    expect(assertServerAccepts(rows)[0].title).toBe("চা ও বিস্কুট");
  });

  it("Bangla digits in the amount give an error row (not NaN, not 0) and are never imported", async () => {
    const rows = await parse("Date,Description,Amount\n2025-03-01,চা,১২৩\n");
    expect(rows[0].errors.length).toBeGreaterThan(0);
    expect(csvRowsToTransactions(rows)).toEqual([]);
  });

  it("a 200-character Bangla title is accepted, 201 is an error row (length in UTF-16 units like zod)", async () => {
    const ok = "অ".repeat(200);
    const bad = "অ".repeat(201);
    const rows = await parse(`Date,Description,Amount\n2025-03-01,${ok},-1\n2025-03-01,${bad},-1\n`);
    expect(rows[0].errors).toEqual([]);
    expect(rows[1].errors.length).toBeGreaterThan(0);
    assertServerAccepts(rows);
  });

  it("quoted commas and quotes inside fields stay in one cell", async () => {
    const rows = await parse('Date,Description,Amount\n2025-03-01,"Lunch, with ""team""","-1,234.50"\n');
    expect(rows[0].description).toBe('Lunch, with "team"');
    expect(rows[0].amount).toBe(1234.5);
    expect(rows[0].errors).toEqual([]);
  });

  it("empty trailing lines and whitespace-only lines add no rows", async () => {
    const rows = await parse("Date,Description,Amount\n2025-03-01,A,-1\n\n\n   \n,,\n\n");
    expect(rows).toHaveLength(1);
  });

  it("header-only file rejects, empty file rejects", async () => {
    await expect(parse("Date,Description,Amount\n")).rejects.toThrow();
    await expect(parse("")).rejects.toThrow();
  });

  it("CRLF line endings and a missing final newline", async () => {
    const rows = await parse("Date,Description,Amount\r\n2025-03-01,A,-1\r\n2025-03-02,B,-2");
    expect(rows.map((r) => r.description)).toEqual(["A", "B"]);
    expect(rows.every((r) => r.errors.length === 0)).toBe(true);
  });

  it("short rows (missing cells) become error rows, never throw", async () => {
    const rows = await parse("Date,Description,Amount\n2025-03-01,OnlyDesc\n2025-03-02\n");
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.errors.length).toBeGreaterThan(0);
    expect(csvRowsToTransactions(rows)).toEqual([]);
  });
});

describe("amounts", () => {
  it("thousands separators: 1,234.50 and 1,234,567", () => {
    expect(parseAmount("1,234.50")).toBe(1234.5);
    expect(parseAmount("1,234,567")).toBe(1234567);
    expect(parseAmount("৳1,200")).toBe(1200);
    expect(parseAmount("$ 12.00")).toBe(12);
  });

  it("negative amount with parentheses (500.00) is read as 500 (sign dropped, row valid, type expense)", async () => {
    const rows = await parse('Date,Description,Amount\n2025-03-01,Fee,(500.00)\n2025-03-02,Fee2,"(1,500.00)"\n');
    expect(rows.map((r) => r.amount)).toEqual([500, 1500]);
    expect(rows.every((r) => r.errors.length === 0)).toBe(true);
    expect(rows.every((r) => r.type === "expense")).toBe(true);
  });

  it("non-numeric, empty, zero and oversize amounts are error rows", async () => {
    const rows = await parse(
      "Date,Description,Amount\n2025-03-01,a,abc\n2025-03-01,b,\n2025-03-01,c,0\n2025-03-01,d,-0.00\n2025-03-01,e,1000000000001\n2025-03-01,f,-\n2025-03-01,g,Infinity\n2025-03-01,h,NaN\n"
    );
    expect(rows.map((r) => r.errors.length > 0)).toEqual(rows.map(() => true));
    expect(csvRowsToTransactions(rows)).toEqual([]);
  });

  it("amount at the 1e12 limit is accepted, a hair above is rejected", async () => {
    const rows = await parse("Date,Description,Amount\n2025-03-01,a,1000000000000\n2025-03-01,b,1000000000000.01\n");
    expect(rows[0].errors).toEqual([]);
    expect(rows[1].errors.length).toBeGreaterThan(0);
    assertServerAccepts(rows);
  });

  it("tiny positive amounts pass the same way the server decides", async () => {
    const rows = await parse("Date,Description,Amount\n2025-03-01,a,0.0000001\n");
    const server = transactionCreateSchema.safeParse({
      title: "a", amount: rows[0].amount, type: rows[0].type, category: rows[0].categoryId, date: rows[0].date,
    }).success;
    expect(rows[0].errors.length === 0).toBe(server);
  });
});

describe("Type column and guard apostrophe", () => {
  it("odd casing, padding and quoting of Type", async () => {
    const rows = await parse(
      'ID,Title,Amount,Type,Category,Date,Notes\n1,a,5,INCOME,cat-food,2025-03-01,\n2,b,5,  Transfer ,cat-food,2025-03-01,\n3,c,5,"Expense",cat-food,2025-03-01,\n4,d,5,iNcOmE,cat-food,2025-03-01,\n5,e,5,refund,cat-food,2025-03-01,\n6,f,5,,cat-food,2025-03-01,\n'
    );
    expect(rows.map((r) => r.type)).toEqual(["income", "transfer", "expense", "income", "expense", "expense"]);
    assertServerAccepts(rows);
  });

  it("Type column also wins over a negative sign; an unknown category id falls back to a real category", async () => {
    const rows = await parse("ID,Title,Amount,Type,Category,Date,Notes\n1,a,-5,income,does-not-exist,2025-03-01,\n");
    expect(rows[0].type).toBe("income");
    expect(categories.map((c) => c.id)).toContain(rows[0].categoryId);
  });

  it("'=SUM re-import: the guard is stripped once, the formula text is data (never executed), payload valid", async () => {
    const tx: Transaction[] = [
      { id: "a", title: "=SUM(1+1)", amount: 5, type: "expense", category: "cat-food", date: "2025-03-01", notes: "@cmd|' /C calc'!A0" },
    ];
    const csvText = transactionsToCSV(tx);
    expect(csvText).toContain("'=SUM(1+1)");
    const rows = await parse(csvText);
    const [back] = assertServerAccepts(rows);
    expect(back.title).toBe("=SUM(1+1)");
    expect(back.notes).toBe("@cmd|' /C calc'!A0");
    // and a second export re-guards it (idempotent through repeated cycles)
    const again = await parse(transactionsToCSV([{ ...tx[0], title: back.title, notes: back.notes! }]));
    expect(csvRowsToTransactions(again)[0].title).toBe("=SUM(1+1)");
  });

  it("a hand-written file starting a title with '=SUM is stripped; a quote before a quote or a letter is real text", async () => {
    const rows = await parse("Date,Description,Amount\n2025-03-01,'=SUM(A1),-1\n2025-03-01,''=X,-1\n2025-03-01,'plain,-1\n");
    expect(rows.map((r) => r.description)).toEqual(["=SUM(A1)", "''=X", "'plain"]);
  });
});

describe("row-count limits", () => {
  const big = (n: number) =>
    ["Date,Description,Amount", ...Array.from({ length: n }, (_, i) => `2025-03-01,Row ${i},-${i + 1}`)].join("\n");

  it("a 5001-row file parses; the server schema rejects the full payload, so the page's > importRows guard is required", async () => {
    const rows = await parse(big(LIMITS.importRows + 1));
    expect(rows).toHaveLength(5001);
    const payload = payloadOf(rows);
    expect(payload).toHaveLength(5001);
    expect(transactionImportSchema.safeParse(payload).success).toBe(false);
    // what the page does after deselecting one row
    const trimmed = rows.map((r, i) => (i === 0 ? { ...r, selected: false } : r));
    expect(assertServerAccepts(trimmed)).toHaveLength(5000);
  });

  it("exactly 5000 rows are accepted", async () => {
    const rows = await parse(big(5000));
    expect(assertServerAccepts(rows)).toHaveLength(5000);
  });
});

describe("edit path: an invalid row fixed, then valid", () => {
  const select = (rows: CsvRow[]) => rows;

  it("fixes each kind of error through updateCsvRow and only then reaches the payload", async () => {
    const rows = select(
      await parse("Date,Description,Amount\n05/03/25,,abc\n2025-03-01,Ok,-5\n")
    );
    let bad = rows[0];
    expect(bad.errors.length).toBe(3);
    expect(bad.selected).toBe(false);
    expect(payloadOf([bad, rows[1]])).toHaveLength(1);

    bad = updateCsvRow(bad, { date: "2025-03-05" });
    expect(bad.errors.length).toBe(2);
    expect(bad.selected).toBe(false);
    bad = updateCsvRow(bad, { description: "Fixed" });
    expect(bad.selected).toBe(false);
    expect(payloadOf([bad, rows[1]])).toHaveLength(1);
    bad = updateCsvRow(bad, { rawAmount: "(1,200.50)" });
    expect(bad.errors).toEqual([]);
    expect(bad.selected).toBe(true);
    expect(bad.amount).toBe(1200.5);
    const payload = assertServerAccepts([bad, rows[1]]);
    expect(payload).toHaveLength(2);
    expect(payload[0]).toMatchObject({ title: "Fixed", date: "2025-03-05", amount: 1200.5 });
  });

  it("breaking a valid row again deselects it; forcing selected=true on an invalid row cannot leak it", async () => {
    const [good] = await parse("Date,Description,Amount\n2025-03-01,Ok,-5\n");
    expect(good.selected).toBe(true);
    const broken = updateCsvRow(good, { rawAmount: "x" });
    expect(broken.selected).toBe(false);
    // patch.selected = true on an invalid row is ignored by updateCsvRow
    expect(updateCsvRow(broken, { selected: true }).selected).toBe(false);
    // and even a hand-forced flag is filtered by csvRowsToTransactions
    expect(csvRowsToTransactions([{ ...broken, selected: true }])).toEqual([]);
  });

  it("user-deselected valid rows stay deselected after a type/category edit; fixed duplicates stay unselected", async () => {
    const existing: Transaction[] = [
      { id: "e", title: "Dup", amount: 5, type: "expense", category: "cat-food", date: "2025-03-01", notes: "" },
    ];
    const rows = await parse("Date,Description,Amount\n2025-03-01,Keep,-5\n2025-03-01,Dup,-5\n", existing);
    const keep = updateCsvRow({ ...rows[0], selected: false }, { type: "income" });
    expect(keep.selected).toBe(false);
    const dup = updateCsvRow(rows[1], { categoryId: "cat-salary" });
    expect(dup.selected).toBe(false);
    expect(csvRowsToTransactions([keep, dup])).toEqual([]);
  });

  it("an edit can produce a date the user typed in a non-ISO form: stays an error (no hidden coercion)", async () => {
    const [row] = await parse("Date,Description,Amount\nbad,Ok,-5\n");
    const typed = updateCsvRow(row, { date: "05/03/2025" });
    expect(typed.errors.length).toBeGreaterThan(0);
    expect(typed.selected).toBe(false);
    const fixed = updateCsvRow(typed, { date: "2025-03-05" });
    expect(fixed.selected).toBe(true);
  });

  it("whitespace-only description typed in the edit box stays an error", async () => {
    const [row] = await parse("Date,Description,Amount\n2025-03-01,,-5\n");
    expect(updateCsvRow(row, { description: "   " }).errors).toContain("Description is required");
  });

  it("the payload never contains userId even if a file has a userId column", async () => {
    const rows = await parse("userId,Date,Description,Amount,id\nevil,2025-03-01,A,-1,not-a-uuid\n");
    const payload = assertServerAccepts(rows);
    expect(payload[0]).not.toHaveProperty("userId");
    expect(payload[0].id).not.toBe("not-a-uuid");
  });
});

describe("mass fuzz: nothing invalid can reach the payload", () => {
  it("random garbage cells never yield a payload the server schema rejects", async () => {
    const dates = ["", "x", "2025-02-30", "2025-03-01", "05/03/2025", "13/13/2025", "05/03/25", "Mar 5, 2025", "0000-00-00", "2101-01-01", "1899-12-31", "12", "２０２５-０３-０１"];
    const descs = ["", "  ", "ok", "=1+1", "'=1+1", "x".repeat(201), "চা", "a,b"];
    const amounts = ["", "abc", "0", "-0", "(5)", "1,234.50", "1e3", "99999999999999999999", "-7", "5-3", "--5", "৳12"];
    let seed = 42;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
    const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const lines = ["Date,Description,Amount"];
    for (let i = 0; i < 2000; i++) lines.push([q(dates[rnd(dates.length)]), q(descs[rnd(descs.length)]), q(amounts[rnd(amounts.length)])].join(","));
    const rows = await parse(lines.join("\n"));
    assertServerAccepts(rows);
    // every row that errors is unselected
    expect(rows.filter((r) => r.errors.length > 0).every((r) => !r.selected)).toBe(true);
  });
});
