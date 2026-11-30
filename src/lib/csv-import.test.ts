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

import { parseCsv, csvRowsToTransactions, parseDate } from "./csv-import";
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
    expect(parseDate("3/5/2025")).toBe("2025-03-05");
    expect(parseDate("5-3-2025")).toBe("2025-03-05");
  });

  it("falls back to the local today when the date is unparseable", () => {
    process.env.TZ = "Asia/Dhaka";
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-03-09T19:30:00Z")); // 10 Mar 01:30 in Dhaka
    expect(parseDate("not a date")).toBe("2025-03-10");
    expect(parseDate("")).toBe("2025-03-10");
  });
});

describe("round trip: transactionsToCSV -> parseCsv", () => {
  const exported: Transaction[] = [
    { id: "a1", title: "Lunch, with team", amount: 12.5, type: "expense", category: "food", date: "2025-03-10", notes: "" },
    { id: "a2", title: 'The "best" cafe', amount: 7, type: "expense", category: "food", date: "2025-03-11", notes: "line1\nline2" },
    { id: "a3", title: "=HYPERLINK(\"http://evil.example\",\"x\")", amount: 3, type: "expense", category: "food", date: "2025-03-12", notes: "" },
    { id: "a4", title: "+1 deal", amount: 4, type: "expense", category: "food", date: "2025-03-13", notes: "" },
    { id: "a5", title: "-2 refund", amount: -9.25, type: "expense", category: "food", date: "2025-03-14", notes: "" },
    { id: "a6", title: "@SUM(A1:A2)", amount: 1.5, type: "expense", category: "food", date: "2025-03-15", notes: "" },
  ];

  it("re-imports every exported row with title, amount and date intact (apostrophe prefix aside)", async () => {
    const rows = await parseCsv(file(transactionsToCSV(exported)), [] as Category[], []);
    expect(rows).toHaveLength(exported.length);
    rows.forEach((row, i) => {
      const src = exported[i];
      // Only text that starts with a formula character gains a leading apostrophe.
      const expectedTitle = /^[=+\-@\t\r]/.test(src.title) ? `'${src.title}` : src.title;
      expect(row.description).toBe(expectedTitle);
      expect(row.description.replace(/^'/, "")).toBe(src.title);
      // The importer stores absolute amounts.
      expect(row.amount).toBe(Math.abs(src.amount));
      expect(row.date).toBe(src.date);
    });
  });
});
