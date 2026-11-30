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
      categoryId: "c", isDuplicate: true, selected: false, errors: ["x"],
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
