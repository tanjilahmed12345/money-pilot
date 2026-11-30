import { afterEach, describe, expect, it, vi } from "vitest";

// Papa.parse(File) needs FileReader, which Node lacks. Shim: read the File text,
// then run the real Papa parser on the string with the caller's config.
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
  parseDate,
  parseDateStrict,
  detectDateOrder,
  stripExportGuard,
  validateCsvRow,
  updateCsvRow,
  parseAmount,
  parseSignedAmount,
  buildExistingKeys,
  duplicateKey,
} from "./csv-import";
import { transactionCreateSchema } from "./validation";
import { transactionsToCSV } from "@/utils";
import type { Category, Transaction } from "@/types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const csv =
  "Date,Description,Amount\n" +
  "2025-03-01,Coffee shop,-4.50\n" +
  "2025-03-02,Groceries,-20\n" +
  "2025-03-03,Bookstore,-15\n";

function file(text: string): File {
  return new File([text], "t.csv", { type: "text/csv" });
}

describe("parseCsv row ids (crypto.randomUUID)", () => {
  it("assigns each parsed row a unique v4-UUID string id", async () => {
    const rows = await parseCsv(file(csv), [] as Category[], []);
    expect(rows).toHaveLength(3);
    const ids = rows.map((r) => r.id);
    for (const id of ids) {
      expect(typeof id).toBe("string");
      expect(id).toMatch(UUID_RE);
    }
    expect(new Set(ids).size).toBe(3);
  });

  it("does not leak the row id into the transactions sent to the store", async () => {
    const rows = await parseCsv(file(csv), [] as Category[], []);
    const txs = csvRowsToTransactions(rows);
    expect(txs).toHaveLength(3);
    for (const t of txs) expect(t).not.toHaveProperty("id");
  });

  it("flags duplicates of existing transactions and deselects them", async () => {
    const rows = await parseCsv(file(csv), [] as Category[], [
      { id: "e1", title: "Groceries", amount: 20, type: "expense", category: "x", date: "2025-03-02", notes: "" },
    ]);
    const dup = rows.find((r) => r.description === "Groceries");
    expect(dup?.isDuplicate).toBe(true);
    expect(dup?.selected).toBe(false);
    expect(rows.filter((r) => r.isDuplicate)).toHaveLength(1);
  });
});

describe("crypto.randomUUID availability", () => {
  it("is a global function in the test runtime and yields unique v4 ids", () => {
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    expect(a).toMatch(UUID_RE);
    expect(a).not.toBe(b);
  });
});

describe("parseDate local-time fallback", () => {
  const originalTZ = process.env.TZ;
  afterEach(() => {
    vi.useRealTimers();
    if (originalTZ === undefined) delete process.env.TZ;
    else process.env.TZ = originalTZ;
  });

  it.each(["Asia/Dhaka", "UTC", "America/Los_Angeles", "Pacific/Kiritimati"])(
    "native-parsed dates keep the written day in %s",
    (tz) => {
      process.env.TZ = tz;
      expect(parseDate("Mar 5, 2025")).toBe("2025-03-05");
      expect(parseDate("January 1, 2025")).toBe("2025-01-01");
      expect(parseDate("Dec 31, 2025")).toBe("2025-12-31");
    },
  );

  it("handles explicit formats without the native parser", () => {
    expect(parseDate("2025-03-05")).toBe("2025-03-05");
    expect(parseDate("2025-03-05T23:30:00Z")).toBe("2025-03-05");
    expect(parseDate("2025/03/05")).toBe("2025-03-05");
    // Ambiguous numeric dates are day-first by default (Bangladesh), month-first on request.
    expect(parseDate("3/5/2025")).toBe("2025-05-03");
    expect(parseDate("5-3-2025")).toBe("2025-03-05");
    expect(parseDate("3/5/2025", "mdy")).toBe("2025-03-05");
  });

  it("falls back to the local today when the date is unparseable", () => {
    process.env.TZ = "Asia/Dhaka";
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-03-09T19:30:00Z")); // 10 Mar 01:30 in Dhaka
    expect(parseDate("not a date")).toBe("2025-03-10");
    expect(parseDate("")).toBe("2025-03-10");
  });
});


describe("parseDate DD/MM vs MM/DD", () => {
  it("reads a first part above 12 as DD/MM (25/12/2025 is not 2025-25-12)", () => {
    expect(parseDate("25/12/2025")).toBe("2025-12-25");
    expect(parseDate("25/12/2025", "mdy")).toBe("2025-12-25");
  });

  it("reads a second part above 12 as MM/DD", () => {
    expect(parseDate("12/25/2025")).toBe("2025-12-25");
    expect(parseDate("12/25/2025", "dmy")).toBe("2025-12-25");
  });

  it("supports - and . separators and single-digit parts", () => {
    expect(parseDate("25.12.2025")).toBe("2025-12-25");
    expect(parseDate("7-8-2025")).toBe("2025-08-07");
    expect(parseDateStrict("31-1-2025")).toBe("2025-01-31");
  });

  it("returns null for unrecognised text and does not let the native parser invent dates", () => {
    expect(parseDateStrict("")).toBeNull();
    expect(parseDateStrict("not a date")).toBeNull();
    expect(parseDateStrict("12")).toBeNull();
    expect(parseDateStrict("13/45")).toBeNull();
  });

  it("does not validate the calendar (validateCsvRow does)", () => {
    expect(parseDateStrict("2025-02-30")).toBe("2025-02-30");
    expect(parseDateStrict("31/02/2025")).toBe("2025-02-31");
  });

  describe("detectDateOrder", () => {
    it("is day-first when the whole file is ambiguous", () => {
      expect(detectDateOrder(["03/04/2025", "05/06/2025", "01/02/2025"])).toBe("dmy");
      expect(detectDateOrder([])).toBe("dmy");
      expect(detectDateOrder(["2025-03-04"])).toBe("dmy");
    });
    it("follows the unambiguous rows for the ambiguous ones", () => {
      expect(detectDateOrder(["03/04/2025", "25/04/2025"])).toBe("dmy");
      expect(detectDateOrder(["03/04/2025", "04/25/2025"])).toBe("mdy");
    });
    it("uses the more common order for an inconsistent file; a tie is day-first", () => {
      expect(detectDateOrder(["25/04/2025", "04/25/2025", "04/26/2025"])).toBe("mdy");
      expect(detectDateOrder(["25/04/2025", "04/25/2025"])).toBe("dmy");
    });
  });
});

describe("parseCsv dates across a file", () => {
  const cats = [] as Category[];
  it("reads 25/12/2025 as 25 December and the ambiguous rows day-first with it", async () => {
    const rows = await parseCsv(
      file("Date,Description,Amount\n25/12/2025,Gift,-10\n03/04/2025,Tea,-5\n"),
      cats,
      [],
    );
    expect(rows.map((r) => r.date)).toEqual(["2025-12-25", "2025-04-03"]);
    expect(rows.every((r) => r.errors.length === 0)).toBe(true);
  });

  it("reads the ambiguous rows month-first when the file proves it is MM/DD", async () => {
    const rows = await parseCsv(
      file("Date,Description,Amount\n12/25/2025,Gift,-10\n03/04/2025,Tea,-5\n"),
      cats,
      [],
    );
    expect(rows.map((r) => r.date)).toEqual(["2025-12-25", "2025-03-04"]);
  });

  it("defaults to DD/MM when every date is ambiguous", async () => {
    const rows = await parseCsv(
      file("Date,Description,Amount\n03/04/2025,Tea,-5\n05/06/2025,Rice,-8\n"),
      cats,
      [],
    );
    expect(rows.map((r) => r.date)).toEqual(["2025-04-03", "2025-06-05"]);
  });
});

describe("validateCsvRow mirrors the server rules", () => {
  const ok = { date: "2025-03-01", description: "Tea", amount: 5, categoryId: "cat-food", notes: undefined };

  it("accepts a valid row", () => {
    expect(validateCsvRow(ok)).toEqual([]);
  });

  it.each([
    ["2025-02-30", /real date/],
    ["2025-13-01", /real date/],
    ["1899-12-31", /real date/],
    ["2101-01-01", /real date/],
    ["25/12/2025", /real date/],
    ["", /missing/],
  ])("rejects date %j", (date, msg) => {
    const errors = validateCsvRow({ ...ok, date });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(msg);
  });

  it.each([[NaN], [Infinity], [0], [-1], [1e12 + 1]])("rejects amount %s", (amount) => {
    expect(validateCsvRow({ ...ok, amount })).toHaveLength(1);
  });

  it("accepts the 1e12 amount limit and rejects a blank or 201-character description", () => {
    expect(validateCsvRow({ ...ok, amount: 1e12 })).toEqual([]);
    expect(validateCsvRow({ ...ok, description: "   " })).toEqual(["Description is required"]);
    expect(validateCsvRow({ ...ok, description: "x".repeat(200) })).toEqual([]);
    expect(validateCsvRow({ ...ok, description: "x".repeat(201) })[0]).toMatch(/longer than 200/);
  });

  it("agrees with the server schema on the same inputs", () => {
    const cases = [
      { date: "2025-02-30", description: "a", amount: 1 },
      { date: "2025-02-28", description: "a".repeat(201), amount: 1 },
      { date: "2025-02-28", description: "a", amount: 0 },
      { date: "2025-02-28", description: "a", amount: 1e12 + 1 },
      { date: "2025-02-28", description: "a", amount: 1 },
    ];
    for (const c of cases) {
      const server = transactionCreateSchema.safeParse({
        title: c.description,
        amount: c.amount,
        type: "expense",
        category: "cat-food",
        date: c.date,
      });
      expect(validateCsvRow({ ...ok, ...c }).length === 0).toBe(server.success);
    }
  });
});

describe("parseCsv per-row errors", () => {
  const bad =
    "Date,Description,Amount\n" +
    "2025-03-01,Good one,-4.50\n" +
    "2025-02-30,Bad date,-3\n" +
    "2025-03-03,Bad amount,abc\n" +
    "2025-03-04,Zero,0\n" +
    `2025-03-05,${"x".repeat(201)},-1\n` +
    "not a date,Unparseable,-2\n" +
    "2025-03-06,,-2\n" +
    "2025-03-07,Another good,-6\n";

  it("keeps every row, flags the invalid ones and leaves them unselected", async () => {
    const rows = await parseCsv(file(bad), [] as Category[], []);
    expect(rows).toHaveLength(8);
    const invalid = rows.filter((r) => r.errors.length > 0);
    expect(invalid.map((r) => r.description.slice(0, 12))).toEqual([
      "Bad date",
      "Bad amount",
      "Zero",
      "x".repeat(12),
      "Unparseable",
      "",
    ]);
    expect(invalid.every((r) => !r.selected)).toBe(true);
    expect(rows.filter((r) => r.selected).map((r) => r.description)).toEqual(["Good one", "Another good"]);
  });

  it("csvRowsToTransactions imports only the valid rows, even if an invalid one is forced selected", async () => {
    const rows = await parseCsv(file(bad), [] as Category[], []);
    const forced = rows.map((r) => ({ ...r, selected: true }));
    const txs = csvRowsToTransactions(forced);
    expect(txs.map((t) => t.title)).toEqual(["Good one", "Another good"]);
    // Everything sent to the server passes the server schema.
    for (const t of txs) {
      expect(transactionCreateSchema.safeParse({ ...t }).success).toBe(true);
    }
  });

  it("skips fully blank rows without an error row", async () => {
    const rows = await parseCsv(file("Date,Description,Amount\n,,\n2025-03-01,Tea,-5\n"), [] as Category[], []);
    expect(rows).toHaveLength(1);
  });

  it("updateCsvRow revalidates: fixing a row selects it, breaking a row deselects it", async () => {
    const rows = await parseCsv(file(bad), [] as Category[], []);
    const badDate = rows.find((r) => r.description === "Bad date")!;
    expect(badDate.selected).toBe(false);

    const stillBad = updateCsvRow(badDate, { date: "2025-02-31" });
    expect(stillBad.errors).toHaveLength(1);
    expect(stillBad.selected).toBe(false);

    const fixed = updateCsvRow(badDate, { date: "2025-02-28" });
    expect(fixed.errors).toEqual([]);
    expect(fixed.selected).toBe(true);

    const badAmount = rows.find((r) => r.description === "Bad amount")!;
    const fixedAmount = updateCsvRow(badAmount, { rawAmount: "12.5" });
    expect(fixedAmount.amount).toBe(12.5);
    expect(fixedAmount.errors).toEqual([]);

    const broken = updateCsvRow(rows[0], { description: "" });
    expect(broken.errors).toEqual(["Description is required"]);
    expect(broken.selected).toBe(false);
  });

  it("does not auto-select a fixed row that is a duplicate", () => {
    const row = {
      id: "r", date: "2025-02-30", description: "Dup", rawAmount: "5", amount: 5, type: "expense" as const,
      categoryId: "c", isDuplicate: true, selected: false, errors: ["x"], needsFix: true,
    };
    expect(updateCsvRow(row, { date: "2025-02-28" }).selected).toBe(false);
  });
});

describe("export guard apostrophe", () => {
  it.each(["=", "+", "-", "@", "\t", "\r"])("strips a leading quote before %j", (ch) => {
    expect(stripExportGuard(`'${ch}x`)).toBe(`${ch}x`);
  });

  it("keeps quotes that are real text", () => {
    expect(stripExportGuard("'quoted'")).toBe("'quoted'");
    expect(stripExportGuard("it's")).toBe("it's");
    expect(stripExportGuard("''=x")).toBe("''=x");
    expect(stripExportGuard("=x")).toBe("=x");
    expect(stripExportGuard("")).toBe("");
  });

  it("is removed from imported descriptions and notes", async () => {
    const rows = await parseCsv(
      file("Date,Description,Amount,Notes\n2025-03-01,'=SUM(A1),-5,'@home\n2025-03-02,'quoted',-6,ok\n"),
      [] as Category[],
      [],
    );
    expect(rows[0].description).toBe("=SUM(A1)");
    expect(rows[0].notes).toBe("@home");
    expect(rows[1].description).toBe("'quoted'");
  });
});

describe("type column", () => {
  const cats: Category[] = [{ id: "cat-food", name: "Food", color: "#000", icon: "x" } as Category];

  it("uses the Type column instead of the sign of the amount", async () => {
    const rows = await parseCsv(
      file(
        "ID,Title,Amount,Type,Category,Date,Notes\n" +
          '"1","Pay day",1000,"income","cat-food","2025-03-01",""\n' +
          '"2","Move",50,"transfer","cat-food","2025-03-02",""\n' +
          '"3","Lunch",20,"expense","cat-food","2025-03-03",""\n' +
          '"4","Refund",-9,"income","cat-food","2025-03-04",""\n',
      ),
      cats,
      [],
    );
    expect(rows.map((r) => r.type)).toEqual(["income", "transfer", "expense", "income"]);
  });

  it("is case-insensitive and falls back to inference for unknown values or no column", async () => {
    const rows = await parseCsv(
      file("Date,Description,Amount,Type\n2025-03-01,Misc,5,INCOME\n2025-03-02,Salary,5,weird\n2025-03-03,Shop,5,\n"),
      cats,
      [],
    );
    expect(rows.map((r) => r.type)).toEqual(["income", "income", "expense"]);
    const noCol = await parseCsv(file("Date,Description,Amount\n2025-03-02,Salary March,5000\n"), cats, []);
    expect(noCol[0].type).toBe("income");
  });
});

describe("round trip: transactionsToCSV -> parseCsv -> csvRowsToTransactions", () => {
  const categories: Category[] = [
    { id: "cat-food", name: "Food", color: "#000", icon: "x" } as Category,
    { id: "cat-salary", name: "Salary", color: "#000", icon: "x" } as Category,
  ];
  const exported: Transaction[] = [
    { id: "a1", title: "Lunch, with team", amount: 12.5, type: "expense", category: "cat-food", date: "2025-03-10", notes: "" },
    { id: "a2", title: 'The "best" cafe', amount: 7, type: "expense", category: "cat-food", date: "2025-03-11", notes: "line1\nline2" },
    { id: "a3", title: '=HYPERLINK("http://evil.example","x")', amount: 3, type: "expense", category: "cat-food", date: "2025-03-12", notes: "+note" },
    { id: "a4", title: "+1 deal", amount: 4, type: "expense", category: "cat-food", date: "2025-03-13", notes: "" },
    { id: "a5", title: "-2 refund", amount: 9.25, type: "expense", category: "cat-food", date: "2025-03-14", notes: "@x" },
    { id: "a6", title: "@SUM(A1:A2)", amount: 1.5, type: "expense", category: "cat-food", date: "2025-03-15", notes: "" },
    { id: "a7", title: "Consulting", amount: 5000, type: "income", category: "cat-salary", date: "2025-03-16", notes: "invoice 7" },
    { id: "a8", title: "Bank to bKash", amount: 300, type: "transfer", category: "cat-food", date: "2025-03-17", notes: "" },
    { id: "a9", title: "Tab\tinside", amount: 2, type: "expense", category: "cat-food", date: "2025-03-18", notes: "'quoted'" },
    { id: "a10", title: "It's fine", amount: 2.75, type: "expense", category: "cat-food", date: "2025-03-19", notes: "plain" },
  ];

  it("gives back the same transactions (everything but the id); income stays income", async () => {
    const rows = await parseCsv(file(transactionsToCSV(exported)), categories, []);
    expect(rows.every((r) => r.errors.length === 0)).toBe(true);
    const back = csvRowsToTransactions(rows);
    const expected = exported.map((t) => ({
      title: t.title,
      amount: t.amount,
      type: t.type,
      category: t.category,
      date: t.date,
      notes: t.notes,
    }));
    expect(back).toEqual(expected);
    expect(back.find((t) => t.title === "Consulting")?.type).toBe("income");
    expect(back.find((t) => t.title === "Bank to bKash")?.type).toBe("transfer");
  });

  it("re-importing the same export over the existing data flags every row as a duplicate", async () => {
    const rows = await parseCsv(file(transactionsToCSV(exported)), categories, exported);
    expect(rows.every((r) => r.isDuplicate && !r.selected)).toBe(true);
  });

  it("the re-imported rows pass the server's schema", async () => {
    const rows = await parseCsv(file(transactionsToCSV(exported)), categories, []);
    for (const t of csvRowsToTransactions(rows)) {
      expect(transactionCreateSchema.safeParse({ ...t, id: crypto.randomUUID() }).success).toBe(true);
    }
  });
});

describe("needsFix keeps the edit inputs mounted while the user types", () => {
  const bad = "Date,Description,Amount\n2025-03-01,Tea,abc\n2025-03-02,Rice,-5\n";

  it("is set at parse time only for rows that arrived with errors", async () => {
    const rows = await parseCsv(file(bad), [] as Category[], []);
    expect(rows.map((r) => r.needsFix)).toEqual([true, false]);
  });

  it("is never cleared by edits: typing 1200 one key at a time never unmounts the input", async () => {
    const rows = await parseCsv(file(bad), [] as Category[], []);
    let row = rows[0];
    const seen: { raw: string; valid: boolean; needsFix: boolean }[] = [];
    for (const raw of ["1", "12", "120", "1200"]) {
      row = updateCsvRow(row, { rawAmount: raw });
      seen.push({ raw: row.rawAmount, valid: row.errors.length === 0, needsFix: row.needsFix });
    }
    // Valid from the first keystroke, yet the inputs stay (needsFix) and the text is what was typed.
    expect(seen.every((s) => s.valid && s.needsFix)).toBe(true);
    expect(row.rawAmount).toBe("1200");
    expect(row.amount).toBe(1200);
    // Deleting back to an invalid value keeps it too, and deselects the row.
    row = updateCsvRow(row, { rawAmount: "" });
    expect(row.needsFix).toBe(true);
    expect(row.errors.length).toBeGreaterThan(0);
    expect(row.selected).toBe(false);
  });

  it("is false for a row that was valid, so valid rows keep their read-only display", async () => {
    const rows = await parseCsv(file(bad), [] as Category[], []);
    const edited = updateCsvRow(rows[1], { type: "income", categoryId: "x" });
    expect(edited.needsFix).toBe(false);
  });
});

describe("parseAmount", () => {
  it("rejects scientific notation instead of stripping the e (1e3 was 13)", () => {
    for (const v of ["1e3", "1E3", "2.5e2", "1e-3", "1e+3", "5 e 2", "$1e3"]) {
      expect(parseAmount(v), v).toBeNaN();
    }
  });

  it("does not confuse words that contain an e with scientific notation", () => {
    expect(parseAmount("Tk 1,200 (est)")).toBe(1200);
    expect(parseAmount("1200 BDT")).toBe(1200);
  });

  it("reads European amounts: dot thousands, trailing comma with 1-2 digits", () => {
    expect(parseAmount("1.234,50")).toBe(1234.5);
    expect(parseAmount("12.345.678,9")).toBe(12345678.9);
    expect(parseAmount("12,50")).toBe(12.5);
    expect(parseAmount("0,5")).toBe(0.5);
    expect(parseAmount("1234,50")).toBe(1234.5);
    expect(parseAmount("-1.234,50")).toBe(1234.5);
    expect(parseSignedAmount("-1.234,50")).toBe(-1234.5);
    expect(parseAmount("1.234.567")).toBe(1234567);
    expect(parseAmount("€ 1.234,50")).toBe(1234.5);
  });

  it("keeps US and plain amounts as before", () => {
    expect(parseAmount("1,234.50")).toBe(1234.5);
    expect(parseAmount("1,234")).toBe(1234);
    expect(parseAmount("1,234,567")).toBe(1234567);
    expect(parseAmount("1234.5")).toBe(1234.5);
    expect(parseAmount("1234")).toBe(1234);
    expect(parseAmount(".5")).toBe(0.5);
    expect(parseAmount("(500.00)")).toBe(500);
    expect(parseAmount("৳1,200")).toBe(1200);
    expect(parseSignedAmount("-4.50")).toBe(-4.5);
  });

  it("makes everything ambiguous or malformed an error, never a wrong number", () => {
    for (const v of ["1,50.00", "1.2,3.4", "1,2345", "12,345,67", "1,234,5", "1.234,567", "--5", "5-", "1-2", "1..2", "1.2.3", ",5", "1,", "abc", "", "-", "."]) {
      expect(parseAmount(v), v).toBeNaN();
    }
  });
});

describe("amount column selection", () => {
  it("never picks a header containing 'date' (Value Date)", async () => {
    const rows = await parseCsv(
      file("Value Date,Date,Description,Amount\n2025-03-02,2025-03-01,Tea,-5\n"),
      [] as Category[],
      [],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].amount).toBe(5);
    expect(rows[0].date).toBe("2025-03-01");
  });

  it("prefers the explicit Amount column even when a Value column comes first", async () => {
    const rows = await parseCsv(file("Value,Date,Description,Amount\n999,2025-03-01,Tea,-5\n"), [] as Category[], []);
    expect(rows[0].amount).toBe(5);
  });

  it("a header containing 'date' is not an amount even when it is the only candidate", async () => {
    const rows = await parseCsv(file("Date,Description,Value Date\n2025-03-01,Tea,2025-03-02\n"), [] as Category[], []);
    expect(rows[0].errors.length).toBeGreaterThan(0);
    expect(csvRowsToTransactions(rows)).toEqual([]);
  });

  it("with Value Date and Date, the plain Date column is the transaction date", async () => {
    const rows = await parseCsv(
      file("Value Date,Narration,Debit,Date\n2025-03-09,Tea,5,2025-03-01\n"),
      [] as Category[],
      [],
    );
    expect(rows[0].date).toBe("2025-03-01");
  });

  it("an 'Amount (BDT)' style header still matches", async () => {
    const rows = await parseCsv(file("Date,Description,Amount (BDT)\n2025-03-01,Tea,-5\n"), [] as Category[], []);
    expect(rows[0].amount).toBe(5);
  });

  it("scientific notation and ambiguous amounts in a file become error rows", async () => {
    const rows = await parseCsv(
      file('Date,Description,Amount\n2025-03-01,a,1e3\n2025-03-01,b,"1,50.00"\n2025-03-01,c,"1.234,50"\n'),
      [] as Category[],
      [],
    );
    expect(rows.map((r) => r.errors.length > 0)).toEqual([true, true, false]);
    expect(rows[2].amount).toBe(1234.5);
  });
});

describe("Debit / Credit statements", () => {
  const statement =
    "Date,Narration,Debit,Credit,Balance\n" +
    "01/03/2025,Grocery,1500.00,,8500.00\n" +
    "02/03/2025,Salary March,,50000,58500\n" +
    '03/03/2025,Rent,"12,000.00",0.00,46500\n' +
    "04/03/2025,Refund,0,250.50,46750.50\n" +
    "05/03/2025,Odd,100,200,46850\n" +
    "06/03/2025,Nothing,,,46850\n";

  it("reads whichever of Debit and Credit is filled: debit is an expense, credit is income", async () => {
    const rows = await parseCsv(file(statement), [] as Category[], []);
    expect(rows).toHaveLength(6);
    expect(rows.slice(0, 4).map((r) => [r.description, r.amount, r.type])).toEqual([
      ["Grocery", 1500, "expense"],
      ["Salary March", 50000, "income"],
      ["Rent", 12000, "expense"],
      ["Refund", 250.5, "income"],
    ]);
    expect(rows.slice(0, 4).every((r) => r.errors.length === 0)).toBe(true);
    expect(rows.slice(0, 4).map((r) => r.date)).toEqual(["2025-03-01", "2025-03-02", "2025-03-03", "2025-03-04"]);
  });

  it("a row with both filled, or neither, is an error row and is not imported", async () => {
    const rows = await parseCsv(file(statement), [] as Category[], []);
    expect(rows[4].errors.some((e) => /Both Debit and Credit/.test(e))).toBe(true);
    expect(rows[5].errors.length).toBeGreaterThan(0);
    expect(csvRowsToTransactions(rows).map((t) => t.title)).toEqual(["Grocery", "Salary March", "Rent", "Refund"]);
  });

  it("an error row can be fixed by typing the amount (type stays unset by the file, so it can be changed)", async () => {
    const rows = await parseCsv(file(statement), [] as Category[], []);
    const fixed = updateCsvRow(rows[4], { rawAmount: "100", type: "expense" });
    expect(fixed.errors).toEqual([]);
    expect(fixed.selected).toBe(true);
  });

  it("works with Withdrawal / Deposit headers and other column orders", async () => {
    const rows = await parseCsv(
      file("Deposit,Withdrawal,Description,Date\n,40,Fuel,2025-03-01\n900,,Gift,2025-03-02\n"),
      [] as Category[],
      [],
    );
    expect(rows.map((r) => [r.amount, r.type])).toEqual([[40, "expense"], [900, "income"]]);
  });

  it("an explicit Type column still wins over Debit/Credit", async () => {
    const rows = await parseCsv(
      file("Date,Description,Debit,Credit,Type\n2025-03-01,Move,50,,transfer\n"),
      [] as Category[],
      [],
    );
    expect(rows[0].type).toBe("transfer");
  });

  it("a single Debit column or an Amount column next to Debit/Credit is not split", async () => {
    const single = await parseCsv(file("Date,Description,Debit\n2025-03-01,Tea,5\n"), [] as Category[], []);
    expect(single[0].amount).toBe(5);
    const withAmount = await parseCsv(
      file("Date,Description,Amount,Debit,Credit\n2025-03-01,Tea,7,99,\n"),
      [] as Category[],
      [],
    );
    expect(withAmount[0].amount).toBe(7);
  });

  it("'Debit Amount' / 'Credit Amount' headers are treated as split columns", async () => {
    const rows = await parseCsv(
      file("Date,Description,Debit Amount,Credit Amount\n2025-03-01,Tea,5,\n2025-03-02,Pay,,70\n"),
      [] as Category[],
      [],
    );
    expect(rows.map((r) => [r.amount, r.type])).toEqual([[5, "expense"], [70, "income"]]);
  });

  it("every imported statement row passes the server schema", async () => {
    const rows = await parseCsv(file(statement), [] as Category[], []);
    for (const t of csvRowsToTransactions(rows)) {
      expect(transactionCreateSchema.safeParse({ ...t, id: crypto.randomUUID() }).success).toBe(true);
    }
  });
});

describe("parseAmount currency prefixes and spaces", () => {
  it("drops a currency prefix including the dot of an abbreviation", () => {
    expect(parseAmount("Tk. 500")).toBe(500);
    expect(parseAmount("Tk.500")).toBe(500);
    expect(parseAmount("Tk 500")).toBe(500);
    expect(parseAmount("Rs. 1,200")).toBe(1200);
    expect(parseAmount("Rs.1,200")).toBe(1200);
    expect(parseAmount("৳ 1,200.50")).toBe(1200.5);
    expect(parseAmount("৳1,200.50")).toBe(1200.5);
    expect(parseAmount("BDT 500")).toBe(500);
    expect(parseAmount("BDT500")).toBe(500);
    expect(parseAmount("$ 12.00")).toBe(12);
    expect(parseAmount("Tk. 0.5")).toBe(0.5);
  });

  it("keeps a dot that belongs to the number", () => {
    expect(parseAmount("৳.5")).toBe(0.5);
    expect(parseAmount(".5")).toBe(0.5);
    expect(parseAmount("Tk. .5")).toBe(0.5);
  });

  it("handles a sign before or after the currency, and a currency suffix", () => {
    expect(parseSignedAmount("-Tk. 500")).toBe(-500);
    expect(parseSignedAmount("Tk. -500")).toBe(-500);
    expect(parseSignedAmount("-৳500")).toBe(-500);
    expect(parseSignedAmount("+500")).toBe(500);
    expect(parseAmount("500 Tk.")).toBe(500);
    expect(parseAmount("500 BDT")).toBe(500);
    expect(parseAmount("1,200 (est)")).toBe(1200);
    expect(parseAmount("-Tk.-5")).toBeNaN();
    expect(parseAmount("--5")).toBeNaN();
  });

  it("allows whitespace between digits only as a 3-digit group", () => {
    expect(parseAmount("1 234,50")).toBe(1234.5);
    expect(parseAmount("1 234 567")).toBe(1234567);
    expect(parseAmount("1 234.50")).toBe(1234.5);
    for (const v of ["12 34", "1 23", "1 2345", "12 345 6", "1 234 5", "1 2,50"]) {
      expect(parseAmount(v), v).toBeNaN();
    }
  });

  it("a currency prefix cannot hide garbage", () => {
    for (const v of ["Tk.", "Tk. abc", "Tk. 5x5", "BDT", "12abc34"]) {
      expect(parseAmount(v), v).toBeNaN();
    }
  });

  it("documented separator policy: one dot decimal; comma+3 digits thousands; comma+1-2 digits decimal", () => {
    expect(parseAmount("1.5")).toBe(1.5);
    expect(parseAmount("1.234")).toBe(1.234);
    expect(parseAmount("1,234")).toBe(1234);
    expect(parseAmount("12,50")).toBe(12.5);
    expect(parseAmount("1,2")).toBe(1.2);
    expect(parseAmount("1,2345")).toBeNaN();
  });
});

describe("dates with a time, month names and ISO anchoring", () => {
  it("reads a numeric date followed by a time through the file's date order", () => {
    expect(parseDateStrict("05/03/2025 10:30 AM")).toBe("2025-03-05");
    expect(parseDateStrict("05/03/2025 10:30")).toBe("2025-03-05");
    expect(parseDateStrict("05/03/2025 10:30:15")).toBe("2025-03-05");
    expect(parseDateStrict("05/03/2025T10:30")).toBe("2025-03-05");
    expect(parseDateStrict("05/03/2025 9:05pm")).toBe("2025-03-05");
    expect(parseDateStrict("05/03/2025 10:30 AM", "mdy")).toBe("2025-05-03");
    expect(parseDateStrict("25/12/2025 23:59")).toBe("2025-12-25");
    expect(parseDateStrict("2025/03/05 10:30")).toBe("2025-03-05");
  });

  it("detectDateOrder sees dates that carry a time", () => {
    expect(detectDateOrder(["03/04/2025 10:00", "04/25/2025 11:15 PM"])).toBe("mdy");
    expect(detectDateOrder(["03/04/2025 10:00", "25/04/2025 11:15"])).toBe("dmy");
  });

  it("rejects junk after a numeric date or a time with no date", () => {
    expect(parseDateStrict("05/03/2025 soon")).toBeNull();
    expect(parseDateStrict("05/03/2025 10")).toBeNull();
    expect(parseDateStrict("10:30")).toBeNull();
  });

  it("native month-name dates need a month name, a day and a 4-digit year", () => {
    expect(parseDateStrict("Mar 5, 2025")).toBe("2025-03-05");
    expect(parseDateStrict("5 March 2025")).toBe("2025-03-05");
    expect(parseDateStrict("March 5th, 2025")).toBe("2025-03-05");
    expect(parseDateStrict("Mar 5")).toBeNull();
    expect(parseDateStrict("March 2025")).toBeNull();
    expect(parseDateStrict("5 Mar 25")).toBeNull();
    expect(parseDateStrict("Mar")).toBeNull();
    expect(parseDateStrict("Monday 2025")).toBeNull();
    expect(parseDateStrict("5 2025")).toBeNull();
  });

  it("an incomplete month-name date becomes an error row", async () => {
    const rows = await parseCsv(
      file("Date,Description,Amount\nMar 5,A,-1\nMarch 2025,B,-1\nMar 5 2025,C,-1\n"),
      [] as Category[],
      [],
    );
    expect(rows.map((r) => r.errors.length > 0)).toEqual([true, true, false]);
    expect(csvRowsToTransactions(rows).map((t) => t.title)).toEqual(["C"]);
  });

  it("ISO dates must be exactly a date, optionally followed by a time", () => {
    expect(parseDateStrict("2025-03-05")).toBe("2025-03-05");
    expect(parseDateStrict("2025-03-05T23:30:00Z")).toBe("2025-03-05");
    expect(parseDateStrict("2025-03-05 23:30")).toBe("2025-03-05");
    expect(parseDateStrict("2025-03-05abc")).toBeNull();
    expect(parseDateStrict("2025-03-051")).toBeNull();
    expect(parseDateStrict("2025-03-05-")).toBeNull();
  });

  it("a file of day-first dates with times imports in order", async () => {
    const rows = await parseCsv(
      file("Date,Description,Amount\n25/12/2025 10:30 AM,Gift,-10\n03/04/2025 08:00 PM,Tea,-5\n"),
      [] as Category[],
      [],
    );
    expect(rows.map((r) => r.date)).toEqual(["2025-12-25", "2025-04-03"]);
    expect(rows.every((r) => r.errors.length === 0)).toBe(true);
  });
});

describe("duplicates are re-checked after an edit", () => {
  const existing: Transaction[] = [
    { id: "e1", title: "Groceries", amount: 20, type: "expense", category: "x", date: "2025-03-02", notes: "" },
  ];
  const csvText = "Date,Description,Amount\n2025-02-30,Groceries,-20\n2025-03-05,Fuel,abc\n2025-03-06,Other,-1\n";

  it("a fixed row that matches an existing transaction is flagged and not auto-selected", async () => {
    const rows = await parseCsv(file(csvText), [] as Category[], existing);
    const keys = buildExistingKeys(existing);
    expect(rows[0].isDuplicate).toBe(false); // bad date at parse time, so no key match yet
    const fixed = updateCsvRow(rows[0], { date: "2025-03-02" }, keys);
    expect(fixed.errors).toEqual([]);
    expect(fixed.isDuplicate).toBe(true);
    expect(fixed.selected).toBe(false);
    expect(csvRowsToTransactions([fixed])).toEqual([]);
  });

  it("a fixed row that does not match is selected; one edited into a duplicate is deselected", async () => {
    const rows = await parseCsv(file(csvText), [] as Category[], existing);
    const keys = buildExistingKeys(existing);
    const unique = updateCsvRow(rows[1], { rawAmount: "7" }, keys);
    expect(unique.isDuplicate).toBe(false);
    expect(unique.selected).toBe(true);

    // A valid, selected row edited so that it now equals an existing transaction.
    const dup = updateCsvRow(rows[2], { date: "2025-03-02", description: "  groceries ", rawAmount: "20" }, keys);
    expect(dup.isDuplicate).toBe(true);
    expect(dup.selected).toBe(false);
  });

  it("a duplicate edited into something unique is flagged clear and selected again", async () => {
    const rows = await parseCsv(
      file("Date,Description,Amount\n2025-03-02,Groceries,-20\n"),
      [] as Category[],
      existing,
    );
    expect(rows[0].isDuplicate).toBe(true);
    const edited = updateCsvRow(rows[0], { description: "Groceries again" }, buildExistingKeys(existing));
    expect(edited.isDuplicate).toBe(false);
    expect(edited.selected).toBe(true);
  });

  it("without keys the parsed flag is kept, and the key matches the parser's", async () => {
    const rows = await parseCsv(file("Date,Description,Amount\n2025-03-02,Groceries,-20\n"), [] as Category[], existing);
    expect(updateCsvRow(rows[0], { type: "income" }).isDuplicate).toBe(true);
    expect(buildExistingKeys(existing).has(duplicateKey("2025-03-02", 20, " GROCERIES "))).toBe(true);
  });
});

describe("header matching uses whole headers", () => {
  it("'Credit Card No' is not a Credit column and 'Card Type' is not the Type column", async () => {
    const rows = await parseCsv(
      file(
        "Date,Description,Amount,Credit Card No,Card Type\n" +
          '2025-03-01,Salary March,5000,"4111 1111 1111 1111",Visa\n' +
          '2025-03-02,Lunch,20,"4111 1111 1111 1111",Visa\n'
      ),
      [] as Category[],
      [],
    );
    expect(rows.map((r) => [r.amount, r.type, r.errors.length])).toEqual([
      [5000, "income", 0], // inferred from "salary", not from "Visa"
      [20, "expense", 0],
    ]);
  });

  it("'Credit Card No' next to a Debit column does not trigger split mode", async () => {
    const rows = await parseCsv(
      file('Date,Description,Debit,Credit Card No\n2025-03-01,Tea,5,"4111 1111 1111 1111"\n'),
      [] as Category[],
      [],
    );
    expect(rows[0].amount).toBe(5);
    expect(rows[0].errors).toEqual([]);
  });

  it("'Card Type' alone gives no Type column; 'Transaction Type' does", async () => {
    const a = await parseCsv(file("Date,Description,Amount,Card Type\n2025-03-01,Tea,5,income\n"), [] as Category[], []);
    expect(a[0].type).toBe("expense");
    const b = await parseCsv(file("Date,Description,Amount,Transaction Type\n2025-03-01,Tea,5,income\n"), [] as Category[], []);
    expect(b[0].type).toBe("income");
  });

  it("qualified Debit/Credit headers still match", async () => {
    const rows = await parseCsv(
      file("Date,Particulars,Withdrawal (BDT),Deposit (BDT)\n2025-03-01,Fuel,40,\n2025-03-02,Gift,,900\n"),
      [] as Category[],
      [],
    );
    expect(rows.map((r) => [r.amount, r.type])).toEqual([[40, "expense"], [900, "income"]]);
  });

  it("a header that merely contains debit or credit is not an amount", async () => {
    const rows = await parseCsv(
      file("Date,Description,Credit Limit\n2025-03-01,Tea,5000\n"),
      [] as Category[],
      [],
    );
    // No amount-like column: headers[2] is the fallback, as before; the point is it is not split.
    expect(rows).toHaveLength(1);
  });
});
